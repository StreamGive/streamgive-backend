import { scValToNative } from '@stellar/stellar-sdk';

import { prisma } from '../../db.js';
import { Prisma } from '../../generated/prisma/client.js';
import { dispatchNotification } from '../../notifications/service.js';
import { NGO_REGISTRY_TOPICS as TOPICS, reportUnhandledTopic } from '../topics.js';
import type { ContractEvent } from '../worker.js';

/** Reads the optional expiry (seconds since the epoch) from an `approved`/`renewed` payload. */
function parseVerifiedUntil(value: ContractEvent['value']): Date | null {
  try {
    const native = scValToNative(value) as unknown;
    const seconds = typeof native === 'bigint' ? Number(native) : native;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
    return new Date(seconds * 1000);
  } catch {
    return null;
  }
}

const MAX_METADATA_URI_LENGTH = 2048;
const MAX_CATEGORIES = 20;
const MAX_CATEGORY_LENGTH = 64;
const COUNTRY_CODE_PATTERN = /^[A-Za-z]{2}$/;

/** Reads a text payload (string or UTF-8 bytes) of a profile event; throws a TypeError when it is neither. */
function profileText(value: ContractEvent['value'], what: string): string {
  const native = scValToNative(value) as unknown;
  if (typeof native === 'string') return native.trim();
  if (native instanceof Uint8Array) return Buffer.from(native).toString('utf8').trim();
  throw new TypeError(`${what} must be a string`);
}

/** The `metadata` payload: the NGO's metadata URI. An empty value clears it. */
function parseMetadataUri(value: ContractEvent['value']): string | null {
  const uri = profileText(value, 'metadata uri');
  if (uri === '') return null;
  if (uri.length > MAX_METADATA_URI_LENGTH) {
    throw new RangeError('metadata uri is too long');
  }
  return uri;
}

/** The `catset` payload: a list of category names. An empty list clears it. */
function parseCategories(value: ContractEvent['value']): string[] | null {
  const native = scValToNative(value) as unknown;
  if (!Array.isArray(native)) throw new TypeError('categories must be a list');
  if (native.length > MAX_CATEGORIES) throw new RangeError('too many categories');

  const categories = native.map((item) => {
    if (typeof item !== 'string') throw new TypeError('category must be a string');
    const name = item.trim();
    if (name === '' || name.length > MAX_CATEGORY_LENGTH) {
      throw new RangeError('category name is empty or too long');
    }
    return name;
  });
  return categories.length === 0 ? null : [...new Set(categories)];
}

/** The `cntrycode` payload: a two-letter country code, stored upper-case. An empty value clears it. */
function parseCountryCode(value: ContractEvent['value']): string | null {
  const code = profileText(value, 'country code');
  if (code === '') return null;
  if (!COUNTRY_CODE_PATTERN.test(code)) throw new RangeError('country code must be two letters');
  return code.toUpperCase();
}

/** Topics this handler acts on; every other registry event is ignored. */
const HANDLED_TOPICS = new Set([
  'register',
  'unregist',
  'renamed',
  'approved',
  'renewed',
  'metadata',
  'catset',
  'cntrycode',
  'revoked',
  'ownaccpt',
  'removed',
  'rejected',
]);

/**
 * Entry point for all ngo-registry contract events.
 *
 * `renamed` updates the registered name without changing the display name override.
 *
 * `register` — emitted when an NGO signs up. Writes: upserts the `ngo` row
 * for the owner address, creating it with `verified: false` or updating its
 * `name` if it already exists. Persists a `StreamEvent` row in the same
 * transaction, then emits an `ngo_registered` notification.
 *
 * `unregist` — removes an unverified NGO when the owner withdraws its
 * registration. Retains NGOs referenced by any stream, including closed ones.
 *
 * `approved` — emitted when an admin approves a previously-registered NGO.
 * Writes: sets `verified: true` and `verifiedAt` (the ledger close time) on
 * the matching `ngo` row via `updateMany`
 * (not `update`, so a stray `approved` seen without a prior `register` —
 * e.g. the indexer started mid-history — doesn't throw). Persists a
 * `StreamEvent` row in the same transaction.
 *
 * `approved` and `renewed` carry an optional expiry (a u64 of seconds since the
 * epoch); when present it is stored as `verifiedUntil`, otherwise the
 * verification has no expiry. `renewed` re-verifies an NGO and replaces the
 * expiry the same way.
 *
 * `revoked` — emitted when an admin revokes a previously-approved NGO.
 * Writes: sets `verified: false` and clears `verifiedAt` on the matching
 * `ngo` row via `updateMany`.
 *
 * `metadata`, `catset` and `cntrycode` — emitted when an NGO's profile is
 * set in the registry. Writes: store the metadata URI, the category list and
 * the country code on the matching `ngo` row via `updateMany` (so an event
 * seen before its `register` is a no-op, like `approved`); an empty value
 * clears the field. Persists a `StreamEvent` row in the same transaction.
 * A payload of the wrong shape throws, which dead-letters the event.
 *
 * `removed` and `rejected` — emitted when an admin removes an NGO or rejects
 * its registration. Handled exactly like `revoked`: the matching `ngo` row is
 * set unverified (`verified: false`, `verifiedAt` and `verifiedUntil` cleared)
 * and a `StreamEvent` row of the same type is written. Only `removed` emits an
 * `ngo_revoked` notification, since a rejected NGO was never verified.
 *
 * All three ultimately mutate the same `ngos` row — `register` creates it
 * unverified, `approved` flips it to verified, and `revoked` flips it back to
 * unverified — so they're handled together rather than split across separate
 * handlers.
 */
export async function handleNgoRegistryEvent(event: ContractEvent): Promise<void> {
  const [topicSymbol, ownerVal] = event.topic;
  const topic = scValToNative(topicSymbol) as string;
  // Ignore unhandled topics before decoding the owner: many contract events
  // (`init`, `propadmin`, `regrpause`...) carry no owner topic value.
  if (!HANDLED_TOPICS.has(topic)) {
    reportUnhandledTopic('ngo_registry', topic);
    return;
  }
  const ownerAddress = scValToNative(ownerVal).toString();

  if (topic === TOPICS.register) {
    const name = scValToNative(event.value) as string;
    await prisma.$transaction(async (tx) => {
      await tx.ngo.upsert({
        where: { ownerAddress },
        create: { ownerAddress, name, verified: false },
        update: { name },
      });

      await tx.streamEvent.create({
        data: {
          type: TOPICS.register,
          streamId: null,
          ledger: event.ledger,
          txHash: event.txHash,
          payload: { ownerAddress, name },
        },
      });
    });

    const ngo = await prisma.ngo.findFirst({ where: { ownerAddress }, select: { id: true } });
    if (ngo) {
      dispatchNotification({
        type: 'ngo_registered',
        ownerAddress,
        ngoId: ngo.id,
        eventId: event.id,
      });
    }
    return;
  }

  if (topic === 'ownaccpt') {
    const newOwnerAddress = scValToNative(event.value).toString();
    await prisma.$transaction(async (tx) => {
      await tx.ngo.updateMany({
        where: { ownerAddress },
        data: { ownerAddress: newOwnerAddress },
      });
      await tx.streamEvent.create({
        data: {
          type: topic,
          streamId: null,
          ledger: event.ledger,
          txHash: event.txHash,
          payload: { previousOwnerAddress: ownerAddress, ownerAddress: newOwnerAddress },
        },
      });
    });
    return;
  }

  if (topic === 'unregist') {
    await prisma.$transaction(async (tx) => {
      await tx.ngo.deleteMany({
        where: { ownerAddress, verified: false, streams: { none: {} } },
      });

      await tx.streamEvent.create({
        data: {
          type: topic,
          streamId: null,
          ledger: event.ledger,
          txHash: event.txHash,
          payload: { ownerAddress },
        },
      });
    });
    return;
  }

  if (topic === TOPICS.approved || topic === TOPICS.renewed) {
    const verifiedUntil = parseVerifiedUntil(event.value);
    await prisma.$transaction(async (tx) => {
      await tx.ngo.updateMany({
        where: { ownerAddress },
        data: {
          verified: true,
          ...(topic === TOPICS.approved ? { verifiedAt: new Date(event.ledgerClosedAt) } : {}),
          verifiedUntil,
        },
      });

      await tx.streamEvent.create({
        data: {
          type: topic,
          streamId: null,
          ledger: event.ledger,
          txHash: event.txHash,
          payload: { ownerAddress, verifiedUntil: verifiedUntil?.toISOString() ?? null },
        },
      });
    });

    const ngo = await prisma.ngo.findFirst({ where: { ownerAddress }, select: { id: true } });
    if (ngo) {
      dispatchNotification({
        type: 'ngo_approved',
        ownerAddress,
        ngoId: ngo.id,
        eventId: event.id,
      });
    }
    return;
  }

  if (
    topic === TOPICS.renamed ||
    topic === TOPICS.metadata ||
    topic === TOPICS.catset ||
    topic === TOPICS.cntrycode
  ) {
    let data: Prisma.NgoUpdateManyMutationInput;
    let payload: Prisma.InputJsonObject;
    if (topic === TOPICS.renamed) {
      const name: unknown = scValToNative(event.value);
      if (typeof name !== 'string' || !name.trim()) {
        throw new TypeError('NGO name must be a non-empty string');
      }
      data = { name };
      payload = { ownerAddress, name };
    } else if (topic === TOPICS.metadata) {
      const metadataUri = parseMetadataUri(event.value);
      data = { metadataUri };
      payload = { ownerAddress, metadataUri };
    } else if (topic === TOPICS.catset) {
      const categories = parseCategories(event.value);
      data = { categories: categories ?? Prisma.DbNull };
      payload = { ownerAddress, categories };
    } else {
      const countryCode = parseCountryCode(event.value);
      data = { countryCode };
      payload = { ownerAddress, countryCode };
    }

    await prisma.$transaction(async (tx) => {
      await tx.ngo.updateMany({ where: { ownerAddress }, data });

      await tx.streamEvent.create({
        data: {
          type: topic,
          streamId: null,
          ledger: event.ledger,
          txHash: event.txHash,
          payload,
        },
      });
    });
    return;
  }

  if (topic === TOPICS.revoked || topic === TOPICS.removed || topic === TOPICS.rejected) {
    await prisma.$transaction(async (tx) => {
      await tx.ngo.updateMany({
        where: { ownerAddress },
        data: { verified: false, verifiedAt: null, verifiedUntil: null },
      });

      await tx.streamEvent.create({
        data: {
          type: topic,
          streamId: null,
          ledger: event.ledger,
          txHash: event.txHash,
          payload: { ownerAddress },
        },
      });
    });

    if (topic === TOPICS.rejected) return;

    const ngo = await prisma.ngo.findFirst({ where: { ownerAddress }, select: { id: true } });
    if (ngo) {
      dispatchNotification({ type: 'ngo_revoked', ownerAddress, ngoId: ngo.id, eventId: event.id });
    }
  }
}
