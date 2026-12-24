import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  updateMany: vi.fn(),
  update: vi.fn(),
}));

vi.mock('../../src/db.js', () => ({
  prisma: {
    webhookDelivery: {
      findUnique: mocks.findUnique,
      findUniqueOrThrow: mocks.findUniqueOrThrow,
      updateMany: mocks.updateMany,
      update: mocks.update,
    },
    notificationLog: {
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(async () => null),
      upsert: vi.fn(async () => ({})),
      create: vi.fn(async () => ({})),
    },
  },
}));

vi.mock('../../src/notifications/urlValidation.js', () => ({
  isSafeWebhookUrl: vi.fn(async () => true),
}));

import { processWebhookDelivery } from '../../src/notifications/service.js';

function makeDelivery(overrides: Record<string, unknown> = {}) {
  return {
    id: 'del-1',
    deliveryKey: 'key-1',
    eventId: 'evt-1',
    eventType: 'stream.created',
    channel: 'webhook:test',
    url: 'https://hooks.example.com/streamgive',
    secret: 'whsec_test',
    previousSecret: null,
    previousSecretExpiresAt: null,
    payload: JSON.stringify({
      eventId: 'evt-1',
      type: 'stream.created',
      timestamp: '2026-12-01T00:00:00.000Z',
      data: { streamId: 's-1' },
    }),
    status: 'PENDING',
    attempts: 0,
    maxAttempts: 3,
    nextAttemptAt: new Date(Date.now() - 1_000),
    lockedUntil: null,
    completedAt: null,
    lastError: null,
    ...overrides,
  };
}

describe('processWebhookDelivery (#668)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('marks delivery SUCCEEDED when the webhook endpoint returns 2xx', async () => {
    const candidate = makeDelivery({ attempts: 0, maxAttempts: 3 });
    const claimed = makeDelivery({ attempts: 1, maxAttempts: 3 });
    mocks.findUnique.mockResolvedValueOnce(candidate);
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });
    mocks.findUniqueOrThrow.mockResolvedValueOnce(claimed);
    mocks.update.mockResolvedValueOnce({});

    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('ok', { status: 200 }));

    const result = await processWebhookDelivery('del-1');
    expect(result).toBe(true);
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'del-1' },
      data: expect.objectContaining({
        status: 'SUCCEEDED',
        lockedUntil: null,
        lastError: null,
        completedAt: expect.any(Date),
      }),
    });
  });

  it('keeps delivery PENDING with backoff on a retryable failure', async () => {
    const candidate = makeDelivery({ attempts: 0, maxAttempts: 3 });
    const claimed = makeDelivery({ attempts: 1, maxAttempts: 3 });
    mocks.findUnique.mockResolvedValueOnce(candidate);
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });
    mocks.findUniqueOrThrow.mockResolvedValueOnce(claimed);
    mocks.update.mockResolvedValueOnce({});

    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('unavailable', { status: 503 }));

    const before = Date.now();
    const result = await processWebhookDelivery('del-1');
    expect(result).toBe(false);
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'del-1' },
      data: expect.objectContaining({
        status: 'PENDING',
        completedAt: null,
        lockedUntil: null,
        lastError: expect.stringContaining('503'),
      }),
    });
    const updateArg = mocks.update.mock.calls[0][0] as { data: { nextAttemptAt: Date } };
    expect(updateArg.data.nextAttemptAt.getTime()).toBeGreaterThan(before);
  });

  it('marks delivery FAILED on the final attempt when maxAttempts is reached', async () => {
    const candidate = makeDelivery({ attempts: 2, maxAttempts: 3 });
    const claimed = makeDelivery({ attempts: 3, maxAttempts: 3 });
    mocks.findUnique.mockResolvedValueOnce(candidate);
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });
    mocks.findUniqueOrThrow.mockResolvedValueOnce(claimed);
    mocks.update.mockResolvedValueOnce({});

    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('server error', { status: 500 }));

    const result = await processWebhookDelivery('del-1');
    expect(result).toBe(false);
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'del-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        completedAt: expect.any(Date),
        lockedUntil: null,
        lastError: expect.stringContaining('500'),
      }),
    });
  });

  it('returns early for missing, already-succeeded, or contended deliveries', async () => {
    mocks.findUnique.mockResolvedValueOnce(null);
    expect(await processWebhookDelivery('missing')).toBe(false);

    mocks.findUnique.mockResolvedValueOnce(makeDelivery({ status: 'SUCCEEDED' }));
    expect(await processWebhookDelivery('done')).toBe(true);

    mocks.findUnique.mockResolvedValueOnce(makeDelivery({ status: 'FAILED' }));
    expect(await processWebhookDelivery('failed')).toBe(false);

    mocks.findUnique.mockResolvedValueOnce(makeDelivery());
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await processWebhookDelivery('contended')).toBe(false);
  });
});
