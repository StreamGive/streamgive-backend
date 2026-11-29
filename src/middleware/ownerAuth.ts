import { StrKey } from '@stellar/stellar-sdk';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { InMemoryReplayStore, type ReplayStore } from './replayStore.js';
import { verifySignature } from './signatureVerifier.js';

let ownerReplayStore: ReplayStore = new InMemoryReplayStore();

/**
 * Replaces the replay store with a custom implementation.
 *
 * Tests use this to inject a fresh store per test, and production
 * deployments can use it to switch from the default in-memory store to
 * a shared Redis or database-backed store for horizontal scaling.
 */
export function setOwnerReplayStore(store: ReplayStore): void {
  ownerReplayStore = store;
}

export async function requireOwnerSignature(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const address = request.headers['x-owner-address'];

  if (typeof address !== 'string' || !address) {
    return reply.code(401).send({ error: 'unauthorized' });
  }

  if (!StrKey.isValidEd25519PublicKey(address)) {
    return reply.code(401).send({ error: 'invalid_owner_address' });
  }

  await verifySignature(request, reply, {
    addressHeader: 'x-owner-address',
    timestampHeader: 'x-owner-timestamp',
    signatureHeader: 'x-owner-signature',
    replayStore: ownerReplayStore,
  });
}
