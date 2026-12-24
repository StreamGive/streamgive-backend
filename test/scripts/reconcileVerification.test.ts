import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';

const mocks = vi.hoisted(() => {
  process.env.NGO_REGISTRY_CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
  return {
    simulateTransaction: vi.fn(),
  };
});

vi.mock('../../src/stellar/rpc.js', () => ({
  rpcServer: {
    simulateTransaction: mocks.simulateTransaction,
  },
}));

vi.mock('../../src/db.js', () => ({
  prisma: {
    ngo: { findMany: vi.fn() },
    $disconnect: vi.fn(),
  },
}));

import { readOnChainVerifiedStatus } from '../../src/indexer/contracts.js';
import { readOnChainVerified } from '../../src/scripts/reconcileVerification.js';

const OWNER = Keypair.random().publicKey();

describe('readOnChainVerifiedStatus (#669)', () => {
  it('returns true when the reader reports verified', async () => {
    await expect(
      readOnChainVerifiedStatus({ isVerified: async () => true }, 'ngo-1'),
    ).resolves.toBe(true);
  });

  it('returns false when the reader reports unverified', async () => {
    await expect(
      readOnChainVerifiedStatus({ isVerified: async () => false }, 'ngo-1'),
    ).resolves.toBe(false);
  });

  it('returns null when the reader throws (not found / RPC error)', async () => {
    await expect(
      readOnChainVerifiedStatus(
        {
          isVerified: async () => {
            throw new Error('not found');
          },
        },
        'ngo-1',
      ),
    ).resolves.toBeNull();
  });
});

describe('readOnChainVerified (#669)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns true when RPC simulation returns boolean true', async () => {
    mocks.simulateTransaction.mockResolvedValueOnce({
      result: { retval: nativeToScVal(true, { type: 'bool' }) },
    });

    await expect(readOnChainVerified(OWNER)).resolves.toBe(true);
  });

  it('returns false when RPC simulation returns boolean false', async () => {
    mocks.simulateTransaction.mockResolvedValueOnce({
      result: { retval: nativeToScVal(false, { type: 'bool' }) },
    });

    await expect(readOnChainVerified(OWNER)).resolves.toBe(false);
  });

  it('returns null when the NGO is not registered or simulation has no retval', async () => {
    mocks.simulateTransaction.mockResolvedValueOnce({
      error: 'HostError: Error(Contract, #2) NotRegistered',
    });
    await expect(readOnChainVerified(OWNER)).resolves.toBeNull();

    mocks.simulateTransaction.mockResolvedValueOnce({
      error: 'NotFound',
    });
    await expect(readOnChainVerified(OWNER)).resolves.toBeNull();

    mocks.simulateTransaction.mockResolvedValueOnce({
      result: {},
    });
    await expect(readOnChainVerified(OWNER)).resolves.toBeNull();
  });

  it('throws on unexpected RPC simulation errors or non-boolean return values', async () => {
    mocks.simulateTransaction.mockResolvedValueOnce({
      error: 'RPC timeout',
    });
    await expect(readOnChainVerified(OWNER)).rejects.toThrow(/Simulation failed/);

    mocks.simulateTransaction.mockResolvedValueOnce({
      result: { retval: nativeToScVal('yes', { type: 'string' }) },
    });
    await expect(readOnChainVerified(OWNER)).rejects.toThrow(/Unsupported verified return type/);
  });
});
