import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  bodyHash,
  requireAdminSignature,
  sep53Hash,
  setAdminReplayStore,
} from '../../src/middleware/adminAuth.js';
import { requireOwnerSignature, setOwnerReplayStore } from '../../src/middleware/ownerAuth.js';
import { InMemoryReplayStore, type ReplayStore } from '../../src/middleware/replayStore.js';

function createFakeReplayStore() {
  const seen = new Set<string>();
  const store: ReplayStore = {
    has: vi.fn((key: string) => seen.has(key)),
    set: vi.fn((key: string) => {
      seen.add(key);
    }),
    prune: vi.fn(),
  };
  return store;
}

function createMockReply() {
  return {
    statusCode: undefined as number | undefined,
    payload: undefined as unknown,
    code(status: number) {
      this.statusCode = status;
      return this;
    },
    send(payload: unknown) {
      this.payload = payload;
      return this;
    },
  };
}

function signHeaders(
  keypair: Keypair,
  prefix: 'x-admin' | 'x-owner',
  method: string,
  url: string,
  timestamp: string,
) {
  const payload = `${method}:${url}:${timestamp}:${bodyHash('')}`;
  const signature = Buffer.from(keypair.sign(sep53Hash(payload))).toString('base64');
  return {
    [`${prefix}-address`]: keypair.publicKey(),
    [`${prefix}-timestamp`]: timestamp,
    [`${prefix}-signature`]: signature,
  };
}

describe('replay store swapping', () => {
  const originalAdminAddress = process.env.ADMIN_ADDRESS;
  const originalAdminAddresses = process.env.ADMIN_ADDRESSES;

  afterEach(() => {
    setAdminReplayStore(new InMemoryReplayStore());
    setOwnerReplayStore(new InMemoryReplayStore());
    if (originalAdminAddress === undefined) delete process.env.ADMIN_ADDRESS;
    else process.env.ADMIN_ADDRESS = originalAdminAddress;
    if (originalAdminAddresses === undefined) delete process.env.ADMIN_ADDRESSES;
    else process.env.ADMIN_ADDRESSES = originalAdminAddresses;
  });

  it('consults a custom ReplayStore plugged into setAdminReplayStore', async () => {
    const admin = Keypair.random();
    process.env.ADMIN_ADDRESS = admin.publicKey();
    delete process.env.ADMIN_ADDRESSES;

    const fakeStore = createFakeReplayStore();
    setAdminReplayStore(fakeStore);

    const url = '/v1/ngo-applications';
    const timestamp = String(Date.now());
    const headers = signHeaders(admin, 'x-admin', 'GET', url, timestamp);
    const expectedKey = `${admin.publicKey()}:GET:${url}:${timestamp}`;

    const firstReply = createMockReply();
    await requireAdminSignature({ headers, method: 'GET', url } as never, firstReply as never);
    expect(firstReply.statusCode).toBeUndefined();
    expect(fakeStore.has).toHaveBeenCalledWith(expectedKey);
    expect(fakeStore.set).toHaveBeenCalledWith(expectedKey, expect.any(Number));

    const replayReply = createMockReply();
    await requireAdminSignature({ headers, method: 'GET', url } as never, replayReply as never);
    expect(replayReply.statusCode).toBe(401);
    expect(replayReply.payload).toEqual({ error: 'replayed_signature' });
    expect(fakeStore.has).toHaveBeenCalledTimes(2);
    expect(fakeStore.set).toHaveBeenCalledTimes(1);
  });

  it('consults a custom ReplayStore plugged into setOwnerReplayStore', async () => {
    const owner = Keypair.random();
    const fakeStore = createFakeReplayStore();
    setOwnerReplayStore(fakeStore);

    const url = '/v1/ngos/11111111-1111-4111-8111-111111111111/profile';
    const timestamp = String(Date.now());
    const headers = signHeaders(owner, 'x-owner', 'PATCH', url, timestamp);
    const expectedKey = `${owner.publicKey()}:PATCH:${url}:${timestamp}`;

    const firstReply = createMockReply();
    await requireOwnerSignature({ headers, method: 'PATCH', url } as never, firstReply as never);
    expect(firstReply.statusCode).toBeUndefined();
    expect(fakeStore.has).toHaveBeenCalledWith(expectedKey);
    expect(fakeStore.set).toHaveBeenCalledWith(expectedKey, expect.any(Number));

    const replayReply = createMockReply();
    await requireOwnerSignature({ headers, method: 'PATCH', url } as never, replayReply as never);
    expect(replayReply.statusCode).toBe(401);
    expect(replayReply.payload).toEqual({ error: 'replayed_signature' });
    expect(fakeStore.has).toHaveBeenCalledTimes(2);
    expect(fakeStore.set).toHaveBeenCalledTimes(1);
  });
});
