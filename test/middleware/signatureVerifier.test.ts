import { Keypair } from '@stellar/stellar-sdk';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { InMemoryReplayStore } from '../../src/middleware/replayStore.js';
import {
  bodyHash,
  sep53Hash,
  verifySignature,
  type VerifySignatureOptions,
} from '../../src/middleware/signatureVerifier.js';

const ADDRESS_HEADER = 'x-admin-address';
const TIMESTAMP_HEADER = 'x-admin-timestamp';
const SIGNATURE_HEADER = 'x-admin-signature';

function makeSignedHeaders(
  signer: Keypair,
  options: {
    address?: string;
    method?: string;
    url?: string;
    timestamp?: string;
    rawBody?: string;
    encoding?: 'base64' | 'hex';
  } = {},
) {
  const method = options.method ?? 'POST';
  const url = options.url ?? '/v1/admin/action';
  const timestamp = options.timestamp ?? String(Date.now());
  const rawBody = options.rawBody ?? '';
  const payload = `${method}:${url}:${timestamp}:${bodyHash(rawBody)}`;
  const sig = Buffer.from(signer.sign(sep53Hash(payload)));
  return {
    [ADDRESS_HEADER]: options.address ?? signer.publicKey(),
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: sig.toString(options.encoding ?? 'base64'),
  };
}

function makeRequest(
  headers: Record<string, string | undefined>,
  overrides: { method?: string; url?: string; rawBody?: string } = {},
): FastifyRequest {
  return {
    method: overrides.method ?? 'POST',
    url: overrides.url ?? '/v1/admin/action',
    headers,
    rawBody: overrides.rawBody ?? '',
    log: { warn: vi.fn() },
  } as unknown as FastifyRequest;
}

function makeReply() {
  const send = vi.fn();
  const code = vi.fn(() => ({ send }));
  const reply = { code } as unknown as FastifyReply;
  return { reply, code, send };
}

function makeOptions(replayStore: InMemoryReplayStore): VerifySignatureOptions {
  return {
    addressHeader: ADDRESS_HEADER,
    timestampHeader: TIMESTAMP_HEADER,
    signatureHeader: SIGNATURE_HEADER,
    replayStore,
  };
}

describe('verifySignature', () => {
  it('accepts a valid base64 or hex signature and records it in the replay store', async () => {
    const keypair = Keypair.random();
    const replayStore = new InMemoryReplayStore(60_000);

    const headersB64 = makeSignedHeaders(keypair, { encoding: 'base64' });
    const req1 = makeRequest(headersB64);
    const { reply: reply1, code: code1 } = makeReply();
    await expect(verifySignature(req1, reply1, makeOptions(replayStore))).resolves.toBe(true);
    expect(code1).not.toHaveBeenCalled();

    const headersHex = makeSignedHeaders(keypair, {
      encoding: 'hex',
      timestamp: String(Date.now() + 1),
    });
    const req2 = makeRequest(headersHex);
    const { reply: reply2, code: code2 } = makeReply();
    await expect(verifySignature(req2, reply2, makeOptions(replayStore))).resolves.toBe(true);
    expect(code2).not.toHaveBeenCalled();
  });

  it('rejects a signature produced by the wrong keypair', async () => {
    const expectedKey = Keypair.random();
    const wrongKey = Keypair.random();
    const replayStore = new InMemoryReplayStore(60_000);

    const headers = makeSignedHeaders(wrongKey, { address: expectedKey.publicKey() });
    const req = makeRequest(headers);
    const { reply, code, send } = makeReply();

    await expect(verifySignature(req, reply, makeOptions(replayStore))).resolves.toBe(false);
    expect(code).toHaveBeenCalledWith(401);
    expect(send).toHaveBeenCalledWith({ error: 'unauthorized' });
  });

  it('rejects a stale timestamp outside the 5-minute clock skew window', async () => {
    const keypair = Keypair.random();
    const replayStore = new InMemoryReplayStore(60_000);
    const staleTimestamp = String(Date.now() - 6 * 60 * 1000);

    const headers = makeSignedHeaders(keypair, { timestamp: staleTimestamp });
    const req = makeRequest(headers);
    const { reply, code, send } = makeReply();

    await expect(verifySignature(req, reply, makeOptions(replayStore))).resolves.toBe(false);
    expect(code).toHaveBeenCalledWith(401);
    expect(send).toHaveBeenCalledWith({ error: 'stale_signature' });
  });

  it('rejects a seconds-precision timestamp as timestamp_unit_mismatch', async () => {
    const keypair = Keypair.random();
    const replayStore = new InMemoryReplayStore(60_000);
    const secondsTimestamp = String(Math.floor(Date.now() / 1000));

    const headers = makeSignedHeaders(keypair, { timestamp: secondsTimestamp });
    const req = makeRequest(headers);
    const { reply, code, send } = makeReply();

    await expect(verifySignature(req, reply, makeOptions(replayStore))).resolves.toBe(false);
    expect(code).toHaveBeenCalledWith(401);
    expect(send).toHaveBeenCalledWith({ error: 'timestamp_unit_mismatch' });
  });

  it('rejects a replayed signature with replayed_signature', async () => {
    const keypair = Keypair.random();
    const replayStore = new InMemoryReplayStore(60_000);
    const headers = makeSignedHeaders(keypair);

    const firstReply = makeReply();
    await expect(
      verifySignature(makeRequest(headers), firstReply.reply, makeOptions(replayStore)),
    ).resolves.toBe(true);

    const secondReply = makeReply();
    await expect(
      verifySignature(makeRequest(headers), secondReply.reply, makeOptions(replayStore)),
    ).resolves.toBe(false);
    expect(secondReply.code).toHaveBeenCalledWith(401);
    expect(secondReply.send).toHaveBeenCalledWith({ error: 'replayed_signature' });
  });

  it('rejects requests missing required auth headers', async () => {
    const replayStore = new InMemoryReplayStore(60_000);
    const { reply, code, send } = makeReply();

    await expect(verifySignature(makeRequest({}), reply, makeOptions(replayStore))).resolves.toBe(
      false,
    );
    expect(code).toHaveBeenCalledWith(401);
    expect(send).toHaveBeenCalledWith({ error: 'unauthorized' });
  });
});
