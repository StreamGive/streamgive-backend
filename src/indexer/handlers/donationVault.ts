import { nativeToScVal, scValToNative } from '@stellar/stellar-sdk';

import { prisma } from '../../db.js';
import { logger } from '../../logger.js';
import { dispatchNotification } from '../../notifications/service.js';
import { callContract } from '../../stellar/rpc.js';
import { DONATION_VAULT_CONTRACT_ID } from '../contracts.js';
import { recordDeadLetter } from '../deadLetter.js';
import { DONATION_VAULT_TOPICS as TOPICS, reportUnhandledTopic } from '../topics.js';
import type { ContractEvent } from '../worker.js';

type DonationDb = Pick<typeof prisma, 'donor' | 'ngo' | 'stream'>;

/**
 * True when this exact event already wrote its `StreamEvent` row, so it is
 * being replayed (e.g. the indexer crashed before saving its checkpoint).
 * Handlers whose writes are not naturally idempotent check this first.
 */
async function isReplay(db: Pick<typeof prisma, 'streamEvent'>, event: ContractEvent) {
  return (await db.streamEvent.count({ where: { eventId: event.id } })) > 0;
}

async function ensureDonor(db: DonationDb, address: string) {
  return db.donor.upsert({
    where: { address },
    create: { address },
    update: {},
  });
}

async function ensureNgo(db: DonationDb, ownerAddress: string) {
  return db.ngo.upsert({
    where: { ownerAddress },
    // A stream can reference an NGO address that hasn't gone through
    // ngo-registry — donation-vault doesn't check registry membership
    // on-chain. Placeholder name until (if) a "register" event arrives;
    // `update: {}` below makes sure we never clobber a real name/verified
    // status that's already on file.
    create: { ownerAddress, name: '', verified: false },
    update: {},
  });
}

/**
 * Logs and dead-letters an event whose stream is not in the database. The
 * caller returns right after, so the transaction commits with only the dead
 * letter written.
 */
async function deadLetterUnknownStream(
  event: ContractEvent,
  onChainId: bigint,
  eventName: string,
): Promise<void> {
  logger.warn(
    { eventId: event.id, streamId: onChainId.toString() },
    `${eventName} event received for unknown stream`,
  );
  await recordDeadLetter(event, new Error(`unknown stream: ${onChainId}`));
}

const MAX_MEMO_LENGTH = 256;

/** Both `created` and `memoset` store up to 256 characters, or null for an empty memo. */
function parseMemo(value: unknown): string | null {
  const text =
    typeof value === 'string'
      ? value
      : value instanceof Uint8Array
        ? Buffer.from(value).toString('utf8')
        : '';
  return text === '' ? null : text.slice(0, MAX_MEMO_LENGTH);
}

/** The optional delayed start of a `created` event: seconds since the epoch, or null when absent or zero. */
function parseStartsAt(value: unknown): Date | null {
  const seconds = typeof value === 'bigint' ? Number(value) : value;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000)
    : null;
}

/**
 * Handles the donation-vault contract's `created` event, emitted when a
 * donor opens a new streaming donation to an NGO.
 *
 * Writes: upserts the `donor` and `ngo` rows (creating them if this is the
 * first time either address has been seen), then upserts a `stream` row
 * with status `ACTIVE`, the initial deposit as `balance`, and `withdrawn`
 * set to `0`. Persists a `StreamEvent` row in the same transaction.
 * Emits a `stream_created` notification. A replayed event writes nothing
 * and sends no second notification.
 */
async function handleStreamCreated(event: ContractEvent): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;

  const [donorVal, ngoVal, tokenVal, depositVal, rateVal, memoVal, startVal] = scValToNative(
    event.value,
  ) as [
    { toString(): string },
    { toString(): string },
    { toString(): string },
    bigint,
    bigint,
    unknown?,
    unknown?,
  ];
  const memo = parseMemo(memoVal);
  const startsAt = parseStartsAt(startVal);

  const result = await prisma.$transaction(async (tx) => {
    if (await isReplay(tx, event)) return null;

    const [donor, ngo] = await Promise.all([
      ensureDonor(tx, donorVal.toString()),
      ensureNgo(tx, ngoVal.toString()),
    ]);

    await tx.stream.upsert({
      where: { onChainId },
      create: {
        onChainId,
        donorId: donor.id,
        ngoId: ngo.id,
        tokenAddress: tokenVal.toString(),
        rate: rateVal.toString(),
        balance: depositVal.toString(),
        withdrawn: '0',
        status: 'ACTIVE',
        createdTxHash: event.txHash,
        memo,
        startsAt,
        createdAt: new Date(event.ledgerClosedAt),
      },
      update: {},
    });

    await tx.streamEvent.create({
      data: {
        type: TOPICS.created,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        eventId: event.id,
        payload: {
          donor: donorVal.toString(),
          ngo: ngoVal.toString(),
          token: tokenVal.toString(),
          deposit: depositVal.toString(),
          rate: rateVal.toString(),
          memo,
          startsAt: startsAt?.toISOString() ?? null,
        },
      },
    });

    return { ngo };
  });
  if (!result) return;

  dispatchNotification({
    type: 'stream_created',
    eventId: event.id,
    streamId: onChainId.toString(),
    donorAddress: donorVal.toString(),
    ngoId: result.ngo.id,
  });
}

async function handleMemoSet(event: ContractEvent): Promise<void> {
  const onChainId = scValToNative(event.topic[1]) as bigint;
  const value: unknown = scValToNative(event.value);
  // The contract sends [old_memo, new_memo]. Only the new value replaces the stored memo.
  const newMemo: unknown = Array.isArray(value) ? value[1] : value;
  if (newMemo !== null && typeof newMemo !== 'string' && !(newMemo instanceof Uint8Array)) {
    throw new TypeError('memoset requires a new memo');
  }
  const memo = parseMemo(newMemo);

  await prisma.$transaction(async (tx) => {
    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await recordDeadLetter(event, new Error(`unknown stream: ${onChainId}`));
      return;
    }
    if (stream.status === 'CANCELLED' || stream.memo === memo) return;

    // Editing a memo does not settle funds. Keep the remaining-time calculation intact.
    await tx.stream.update({
      where: { onChainId },
      data: { memo, updatedAt: stream.updatedAt },
    });
    await tx.streamEvent.create({
      data: {
        type: 'memoset',
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        eventId: event.id,
        payload: { memo },
      },
    });
  });
}

/**
 * Handles the donation-vault contract's `withdraw` event, emitted when
 * accrued funds are withdrawn to the NGO from an active stream.
 *
 * Writes: updates the matching `stream` row, subtracting the accrued
 * amount from `balance` and adding it to `withdrawn`. Persists a
 * `StreamEvent` row in the same transaction. No-ops if the stream isn't
 * known yet, if it is already cancelled, or if the event is a replay. Emits a
 * `stream_withdrawn` notification.
 *
 * Withdraw's event payload is just the accrued amount, so the new balance
 * and withdrawn total are fully determined by it — no ambiguity.
 */
async function handleWithdraw(event: ContractEvent): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;
  const accrued = scValToNative(event.value) as bigint;

  let shouldNotify = false;

  await prisma.$transaction(async (tx) => {
    // The update below applies a delta, so a replay would withdraw twice.
    if (await isReplay(tx, event)) return;

    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, 'withdraw');
      return;
    }

    if (stream.status === 'CANCELLED') {
      logger.warn(
        { eventId: event.id, streamId: onChainId.toString() },
        'ignoring withdraw event for cancelled stream',
      );
      return;
    }

    const balance = BigInt(stream.balance);
    const nextBalance = balance - accrued;
    if (nextBalance < 0n) {
      logger.warn(
        {
          onChainId: onChainId.toString(),
          balance: balance.toString(),
          accrued: accrued.toString(),
        },
        'withdraw exceeds recorded stream balance',
      );
    }

    await tx.stream.update({
      where: { onChainId },
      data: {
        balance: (nextBalance < 0n ? 0n : nextBalance).toString(),
        withdrawn: (BigInt(stream.withdrawn) + accrued).toString(),
        updatedAt: new Date(event.ledgerClosedAt),
      },
    });

    await tx.streamEvent.create({
      data: {
        type: TOPICS.withdraw,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        eventId: event.id,
        payload: { accrued: accrued.toString() },
      },
    });

    shouldNotify = true;
  });

  if (shouldNotify) {
    dispatchNotification({
      type: 'stream_withdrawn',
      eventId: event.id,
      streamId: onChainId.toString(),
      amount: accrued.toString(),
    });
  }
}

/**
 * Handles the donation-vault contract's `reduce` event, emitted when a donor
 * returns unspent balance from an active stream back to themselves.
 *
 * Writes: subtracts the refunded amount from `balance` (clamped at zero, same
 * as `withdraw`). `withdrawn` is untouched — the funds went back to the
 * donor, not to the NGO. No-ops if the stream isn't known yet or is already
 * cancelled. A replay (or a second `reduce` while a prior one is still being
 * applied) clamps the same way repeated withdraws do; it is not suppressed as
 * a duplicate.
 */
async function handleReduce(event: ContractEvent): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;
  const refunded = scValToNative(event.value) as bigint;

  await prisma.$transaction(async (tx) => {
    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, 'reduce');
      return;
    }

    if (stream.status === 'CANCELLED') {
      logger.warn(
        { eventId: event.id, streamId: onChainId.toString() },
        'ignoring reduce event for cancelled stream',
      );
      return;
    }

    const balance = BigInt(stream.balance);
    const nextBalance = balance - refunded;
    if (nextBalance < 0n) {
      logger.warn(
        {
          onChainId: onChainId.toString(),
          balance: balance.toString(),
          refunded: refunded.toString(),
        },
        'reduce exceeds recorded stream balance',
      );
    }

    await tx.stream.update({
      where: { onChainId },
      data: {
        balance: (nextBalance < 0n ? 0n : nextBalance).toString(),
        updatedAt: new Date(event.ledgerClosedAt),
      },
    });

    await tx.streamEvent.create({
      data: {
        type: TOPICS.reduce,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        payload: { refunded: refunded.toString() },
      },
    });
  });
}

/**
 * Handles the donation-vault contract's `drained` event, emitted when a
 * stream's balance reaches zero.
 *
 * Writes: zeroes `balance` and `rate` so downstream consumers (the API, the
 * running-low notification worker) read the stream as finished the same way
 * they already read any other zero-balance stream — there is no separate
 * "finished" status. No-ops if the stream isn't known yet, is cancelled, or
 * already has a zero balance (covers both a stream closed some other way and
 * a replayed `drained`), so this is idempotent.
 */
async function handleDrained(event: ContractEvent): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;

  await prisma.$transaction(async (tx) => {
    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, 'drained');
      return;
    }

    if (stream.status === 'CANCELLED' || stream.balance === '0') {
      return;
    }

    await tx.stream.update({
      where: { onChainId },
      data: { balance: '0', rate: '0', updatedAt: new Date(event.ledgerClosedAt) },
    });

    await tx.streamEvent.create({
      data: {
        type: TOPICS.drained,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        payload: {},
      },
    });
  });
}

/**
 * Handles the donation-vault contract's `transfer` event, emitted when a
 * stream moves from one NGO to another. The event value carries both the old
 * and new NGO addresses.
 *
 * Writes: moves the stream's `ngoId` to the new NGO, creating a placeholder
 * row for it (unverified, empty name) the same way `created` does if it
 * hasn't been seen before. No-ops if the stream isn't known yet, or if the
 * stream's current NGO no longer matches the event's "old" NGO — which is
 * exactly what a replay of an already-applied transfer looks like, so this is
 * idempotent.
 */
async function handleTransfer(event: ContractEvent): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;
  const [oldNgoVal, newNgoVal] = scValToNative(event.value) as [
    { toString(): string },
    { toString(): string },
  ];
  const oldNgoAddress = oldNgoVal.toString();
  const newNgoAddress = newNgoVal.toString();

  await prisma.$transaction(async (tx) => {
    const stream = await tx.stream.findUnique({ where: { onChainId }, include: { ngo: true } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, 'transfer');
      return;
    }

    if (stream.ngo.ownerAddress !== oldNgoAddress) {
      logger.warn(
        {
          eventId: event.id,
          streamId: onChainId.toString(),
          expected: oldNgoAddress,
          actual: stream.ngo.ownerAddress,
        },
        'ignoring transfer event: stream is not on the expected source NGO',
      );
      return;
    }

    const newNgo = await ensureNgo(tx, newNgoAddress);

    await tx.stream.update({
      where: { onChainId },
      data: { ngoId: newNgo.id },
    });

    await tx.streamEvent.create({
      data: {
        type: TOPICS.transfer,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        payload: { fromNgo: oldNgoAddress, toNgo: newNgoAddress },
      },
    });
  });
}

/**
 * Both `cancel` and `rescue` close the stream. A normal cancellation settles
 * accrued funds to the NGO first. A rescue refunds the full remaining balance
 * and carries only that refund as a single i128.
 */
async function handleStreamClosed(event: ContractEvent, type: 'cancel' | 'rescue'): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;
  const [accrued, refund] =
    type === 'cancel'
      ? (scValToNative(event.value) as [bigint, bigint])
      : [0n, scValToNative(event.value) as bigint];

  let shouldNotify = false;

  await prisma.$transaction(async (tx) => {
    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, type);
      return;
    }

    if (stream.status === 'CANCELLED') {
      logger.warn(
        { eventId: event.id, streamId: onChainId.toString() },
        `ignoring duplicate ${type} event for already cancelled stream`,
      );
      return;
    }

    await tx.stream.update({
      where: { onChainId },
      data: {
        withdrawn: (BigInt(stream.withdrawn) + accrued).toString(),
        balance: '0',
        lastRate: stream.rate,
        rate: '0',
        status: 'CANCELLED',
        pausedAt: null,
        updatedAt: new Date(event.ledgerClosedAt),
      },
    });

    await tx.streamEvent.create({
      data: {
        type,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        eventId: event.id,
        payload: {
          ...(type === 'cancel' && { accrued: accrued.toString() }),
          refund: refund.toString(),
        },
      },
    });

    shouldNotify = type === 'cancel';
  });

  if (shouldNotify) {
    dispatchNotification({
      type: 'stream_cancelled',
      eventId: event.id,
      streamId: onChainId.toString(),
      settledToNgo: accrued.toString(),
      refundToDonor: refund.toString(),
    });
  }
}

/**
 * Handles the donation-vault contract's `pause` event, emitted when a donor
 * pauses an active stream.
 *
 * Writes: sets the matching `stream` row to `PAUSED` and records when in
 * `pausedAt`, leaving `updatedAt` (the settlement time the remaining-time
 * calculation counts from) untouched. Persists a `StreamEvent` row in the same
 * transaction. Idempotent: a replayed event, or one for a stream that is not
 * `ACTIVE`, changes nothing and writes no second row.
 */
async function handlePause(event: ContractEvent): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;

  await prisma.$transaction(async (tx) => {
    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, 'pause');
      return;
    }

    if (stream.status !== 'ACTIVE') {
      logger.warn(
        { eventId: event.id, streamId: onChainId.toString(), status: stream.status },
        'ignoring pause event for a stream that is not active',
      );
      return;
    }

    const pausedAt = new Date(event.ledgerClosedAt);
    await tx.stream.update({
      where: { onChainId },
      data: { status: 'PAUSED', pausedAt, updatedAt: stream.updatedAt },
    });

    await tx.streamEvent.create({
      data: {
        type: TOPICS.pause,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        eventId: event.id,
        payload: { pausedAt: pausedAt.toISOString() },
      },
    });
  });
}

/**
 * Handles the donation-vault contract's `resume` event, emitted when a donor
 * resumes a paused stream.
 *
 * Writes: sets the matching `stream` row back to `ACTIVE`, clears `pausedAt`
 * and moves `updatedAt` forward by the time spent paused, so the paused period
 * does not count against the remaining time. Persists a `StreamEvent` row in
 * the same transaction. Idempotent: a replayed event, or one for a stream that
 * is not `PAUSED`, changes nothing and writes no second row.
 */
async function handleResume(event: ContractEvent): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;

  await prisma.$transaction(async (tx) => {
    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, 'resume');
      return;
    }

    if (stream.status !== 'PAUSED') {
      logger.warn(
        { eventId: event.id, streamId: onChainId.toString(), status: stream.status },
        'ignoring resume event for a stream that is not paused',
      );
      return;
    }

    const resumedAt = new Date(event.ledgerClosedAt);
    const pausedMs = stream.pausedAt
      ? Math.max(0, resumedAt.getTime() - stream.pausedAt.getTime())
      : 0;
    await tx.stream.update({
      where: { onChainId },
      data: {
        status: 'ACTIVE',
        pausedAt: null,
        updatedAt: new Date(stream.updatedAt.getTime() + pausedMs),
      },
    });

    await tx.streamEvent.create({
      data: {
        type: TOPICS.resume,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        eventId: event.id,
        payload: { resumedAt: resumedAt.toISOString(), pausedMs },
      },
    });
  });
}

/**
 * Entry point for all donation-vault contract events. Dispatches on the
 * event's topic to the handler for that on-chain event:
 * `created` → {@link handleStreamCreated}, `memoset` → {@link handleMemoSet},
 * `withdraw` → {@link handleWithdraw}, `cancel` and `rescue` → {@link handleStreamClosed}, `pause` → {@link handlePause}, `resume` →
 * {@link handleResume}, `topup`/`ratemod` → {@link handleStreamRefresh}, `reduce` →
 * {@link handleReduce}, `drained` → {@link handleDrained}, and `transfer` → {@link handleTransfer}.
 */
type DonationVaultHandler = (event: ContractEvent) => Promise<void>;

/** The fields of the contract's `get_stream` result used by this handler. */
interface OnChainStream {
  balance: bigint | number | string;
  rate: bigint | number | string;
}

/**
 * Refreshes stream balance and rate from chain state because the event payload
 * does not include any accrued amount settled during the contract call.
 */
async function handleStreamRefresh(
  event: ContractEvent,
  type: typeof TOPICS.topup | typeof TOPICS.ratemod,
): Promise<void> {
  const [, streamIdVal] = event.topic;
  const onChainId = scValToNative(streamIdVal) as bigint;
  const onChain = await callContract<OnChainStream>(
    event.contractId?.toString() || DONATION_VAULT_CONTRACT_ID,
    'get_stream',
    [nativeToScVal(onChainId, { type: 'u64' })],
  );
  const balance = BigInt(onChain.balance).toString();
  const rate = BigInt(onChain.rate).toString();

  await prisma.$transaction(async (tx) => {
    if (await isReplay(tx, event)) return;

    const stream = await tx.stream.findUnique({ where: { onChainId } });
    if (!stream) {
      await deadLetterUnknownStream(event, onChainId, type);
      return;
    }

    if (stream.status === 'CANCELLED') {
      logger.warn(
        { eventId: event.id, streamId: onChainId.toString() },
        `ignoring ${type} event for a cancelled stream`,
      );
      return;
    }

    await tx.stream.update({ where: { onChainId }, data: { balance, rate } });
    await tx.streamEvent.create({
      data: {
        type,
        streamId: onChainId,
        ledger: event.ledger,
        txHash: event.txHash,
        eventId: event.id,
        payload: { balance, rate },
      },
    });
  });
}

/** Every supported donation-vault topic and the handler that processes it. */
export const DONATION_VAULT_HANDLERS: Readonly<Record<string, DonationVaultHandler>> = {
  [TOPICS.created]: handleStreamCreated,
  [TOPICS.memoset]: handleMemoSet,
  [TOPICS.withdraw]: handleWithdraw,
  [TOPICS.cancel]: (event) => handleStreamClosed(event, 'cancel'),
  [TOPICS.rescue]: (event) => handleStreamClosed(event, 'rescue'),
  [TOPICS.pause]: handlePause,
  [TOPICS.paused]: handlePause,
  [TOPICS.resume]: handleResume,
  [TOPICS.resumed]: handleResume,
  [TOPICS.topup]: (event) => handleStreamRefresh(event, TOPICS.topup),
  [TOPICS.ratemod]: (event) => handleStreamRefresh(event, TOPICS.ratemod),
  [TOPICS.reduce]: handleReduce,
  [TOPICS.drained]: handleDrained,
  [TOPICS.transfer]: handleTransfer,
};

export async function handleDonationVaultEvent(event: ContractEvent): Promise<void> {
  const [topicSymbol] = event.topic;
  const topic = scValToNative(topicSymbol) as string;
  const handler = DONATION_VAULT_HANDLERS[topic];
  if (!handler) {
    reportUnhandledTopic('donation_vault', topic);
    return;
  }
  await handler(event);
}
