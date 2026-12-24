import { Keypair } from '@stellar/stellar-sdk';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';

import type { ReplayStore } from './replayStore.js';

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const SECONDS_TIMESTAMP_MAXMAGNI = 100_000_000_000;
const ED25519_SIGNATURE_BYTES = 64;
const SEP53_PREFIX = 'Stellar Signed Message:\n';

export function sep53Hash(message: string): Buffer {
  const encoded = Buffer.concat([
    Buffer.from(SEP53_PREFIX, 'utf-8'),
    Buffer.from(message, 'utf-8'),
  ]);
  return createHash('sha256').update(encoded).digest();
}

export function bodyHash(body: Buffer | string = ''): string {
  return createHash('sha256').update(body).digest('hex');
}

export interface VerifySignatureOptions {
  addressHeader: string;
  timestampHeader: string;
  signatureHeader: string;
  replayStore: ReplayStore;
}

export async function verifySignature(
  request: FastifyRequest,
  reply: FastifyReply,
  options: VerifySignatureOptions,
): Promise<boolean> {
  const { addressHeader, timestampHeader, signatureHeader, replayStore } = options;

  const address = request.headers[addressHeader];
  const timestampRaw = request.headers[timestampHeader];
  const signature = request.headers[signatureHeader];

  if (
    typeof address !== 'string' ||
    typeof timestampRaw !== 'string' ||
    typeof signature !== 'string'
  ) {
    reply.code(401).send({ error: 'unauthorized' });
    return false;
  }

  const timestamp = Number(timestampRaw);
  if (!Number.isSafeInteger(timestamp)) {
    reply.code(401).send({ error: 'stale_signature' });
    return false;
  }

  if (timestamp > 0 && timestamp < SECONDS_TIMESTAMP_MAXMAGNI) {
    reply.code(401).send({ error: 'timestamp_unit_mismatch' });
    return false;
  }

  if (Math.abs(Date.now() - timestamp) > MAX_CLOCK_SKEW_MS) {
    reply.code(401).send({ error: 'stale_signature' });
    return false;
  }

  const rawBody: Buffer | string =
    (request as FastifyRequest & { rawBody?: Buffer | string }).rawBody ?? '';
  const payload = `${request.method}:${request.url}:${timestampRaw}:${bodyHash(rawBody)}`;

  try {
    const keypair = Keypair.fromPublicKey(address);
    const hash = sep53Hash(payload);

    const candidates: Array<[string, Buffer]> = [
      ['base64', Buffer.from(signature, 'base64')],
      ['hex', Buffer.from(signature, 'hex')],
    ];

    const replayKey = `${address}:${request.method}:${request.url}:${timestampRaw}`;
    const now = Date.now();
    if (replayStore.has(replayKey)) {
      reply.code(401).send({ error: 'replayed_signature' });
      return false;
    }

    const matched = candidates.find(
      ([, sig]) => sig.length === ED25519_SIGNATURE_BYTES && keypair.verify(hash, sig),
    );

    if (!matched) {
      reply.code(401).send({ error: 'unauthorized' });
      return false;
    }

    replayStore.set(replayKey, now);
    return true;
  } catch (err) {
    request.log.warn({ err }, 'signature check threw');
    reply.code(401).send({ error: 'unauthorized' });
    return false;
  }
}
