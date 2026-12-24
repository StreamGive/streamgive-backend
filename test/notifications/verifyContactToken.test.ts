import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  challenges: new Map<string, { applicationId: string; expiresAt: Date }>(),
  verifiedApps: new Set<string>(),
}));

vi.mock('../../src/db.js', () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<boolean>) =>
      fn({
        ngoApplicationContactChallenge: {
          findUnique: async ({ where }: { where: { tokenHash: string } }) =>
            state.challenges.get(where.tokenHash) ?? null,
          deleteMany: async ({ where }: { where: { tokenHash: string } }) => {
            const existed = state.challenges.delete(where.tokenHash);
            return { count: existed ? 1 : 0 };
          },
        },
        ngoApplication: {
          update: async ({ where }: { where: { id: string } }) => {
            state.verifiedApps.add(where.id);
            return { id: where.id };
          },
        },
      }),
    ),
  },
}));

import { verifyContactToken } from '../../src/notifications/contactVerification.js';

function hash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

describe('verifyContactToken (#657)', () => {
  beforeEach(() => {
    state.challenges.clear();
    state.verifiedApps.clear();
  });

  it('verifies a valid token, consumes the challenge, and marks the application verified', async () => {
    const token = 'valid-contact-token';
    state.challenges.set(hash(token), {
      applicationId: 'app-1',
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(verifyContactToken(token)).resolves.toBe(true);
    expect(state.verifiedApps.has('app-1')).toBe(true);
    expect(state.challenges.has(hash(token))).toBe(false);
  });

  it('rejects an unknown token', async () => {
    await expect(verifyContactToken('unknown-token')).resolves.toBe(false);
    expect(state.verifiedApps.size).toBe(0);
  });

  it('rejects and deletes an expired token without verifying the application', async () => {
    const token = 'expired-contact-token';
    state.challenges.set(hash(token), {
      applicationId: 'app-2',
      expiresAt: new Date(Date.now() - 1_000),
    });

    await expect(verifyContactToken(token)).resolves.toBe(false);
    expect(state.verifiedApps.has('app-2')).toBe(false);
    expect(state.challenges.has(hash(token))).toBe(false);
  });

  it('rejects a reused token on the second verification attempt', async () => {
    const token = 'single-use-token';
    state.challenges.set(hash(token), {
      applicationId: 'app-3',
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(verifyContactToken(token)).resolves.toBe(true);
    state.verifiedApps.clear();

    await expect(verifyContactToken(token)).resolves.toBe(false);
    expect(state.verifiedApps.has('app-3')).toBe(false);
  });
});
