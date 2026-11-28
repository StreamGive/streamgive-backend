import type { FastifyReply, FastifyRequest } from 'fastify';

import { InMemoryReplayStore, type ReplayStore } from './replayStore.js';
import { bodyHash, sep53Hash, verifySignature } from './signatureVerifier.js';

let replayStore: ReplayStore = new InMemoryReplayStore();

/**
 * Replaces the replay store with a custom implementation.
 *
 * Tests use this to inject a fresh store per test, and production
 * deployments can use it to switch from the default in-memory store to
 * a shared Redis or database-backed store for horizontal scaling.
 */
export function setAdminReplayStore(store: ReplayStore): void {
  replayStore = store;
}

export { bodyHash, sep53Hash } from './signatureVerifier.js';

function configuredAdminAddresses(): string[] {
  const listed = (process.env.ADMIN_ADDRESSES ?? '').split(',');
  const single = process.env.ADMIN_ADDRESS ? [process.env.ADMIN_ADDRESS] : [];
  const cleaned = [...single, ...listed]
    .map((address) => address.trim())
    .filter((address) => address.length > 0);
  return [...new Set(cleaned)];
}

export async function requireAdminSignature(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const allowedAdmins = configuredAdminAddresses();

  if (allowedAdmins.length === 0) {
    reply.code(503).send({ error: 'admin_auth_not_configured' });
    return;
  }

  const address = request.headers['x-admin-address'];

  if (typeof address !== 'string' || !allowedAdmins.includes(address)) {
    reply.code(401).send({ error: 'unauthorized' });
    return;
  }

  await verifySignature(request, reply, {
    addressHeader: 'x-admin-address',
    timestampHeader: 'x-admin-timestamp',
    signatureHeader: 'x-admin-signature',
    replayStore,
  });
}
