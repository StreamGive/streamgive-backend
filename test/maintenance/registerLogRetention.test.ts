import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { deleteNotifications, deleteDeadLetters } = vi.hoisted(() => ({
  deleteNotifications: vi.fn(),
  deleteDeadLetters: vi.fn(),
}));

vi.mock('../../src/db.js', () => ({
  prisma: {
    notificationLog: { deleteMany: deleteNotifications },
    indexerDeadLetter: { deleteMany: deleteDeadLetters },
  },
}));

import { DEFAULT_LOG_RETENTION_DAYS } from '../../src/config.js';
import { registerLogRetention } from '../../src/maintenance/logRetention.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The two hooks the job registers, captured instead of run by a real server. */
function fakeApp() {
  const hooks: Record<string, () => Promise<void>> = {};
  const app = {
    addHook: vi.fn((name: string, hook: () => Promise<void>) => {
      hooks[name] = hook;
    }),
  } as unknown as FastifyInstance;
  return { app, hooks };
}

/** The `createdAt` cutoff passed to the first notification delete. */
function cutoffOfFirstRun(): Date {
  return deleteNotifications.mock.calls[0][0].where.createdAt.lt as Date;
}

describe('registerLogRetention', () => {
  const originalRetentionDays = process.env.LOG_RETENTION_DAYS;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-21T12:00:00.000Z'));
    deleteNotifications.mockReset().mockResolvedValue({ count: 0 });
    deleteDeadLetters.mockReset().mockResolvedValue({ count: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalRetentionDays === undefined) delete process.env.LOG_RETENTION_DAYS;
    else process.env.LOG_RETENTION_DAYS = originalRetentionDays;
  });

  it('registers only onReady and onClose hooks and schedules nothing until ready', () => {
    const { app } = fakeApp();

    registerLogRetention(app);

    expect(vi.mocked(app.addHook).mock.calls.map(([name]) => name)).toEqual(['onReady', 'onClose']);
    expect(vi.getTimerCount()).toBe(0);
    expect(deleteNotifications).not.toHaveBeenCalled();
  });

  it('prunes once on ready and schedules a single daily job', async () => {
    const { app, hooks } = fakeApp();
    registerLogRetention(app);

    await hooks.onReady();

    expect(deleteNotifications).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(deleteNotifications).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(deleteNotifications).toHaveBeenCalledTimes(3);
  });

  it('clears the job on close so it stops running', async () => {
    const { app, hooks } = fakeApp();
    registerLogRetention(app);
    await hooks.onReady();

    await hooks.onClose();

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * DAY_MS);
    expect(deleteNotifications).toHaveBeenCalledTimes(1);
  });

  it('does nothing on close when the app never became ready', async () => {
    const { app, hooks } = fakeApp();
    registerLogRetention(app);

    await expect(hooks.onClose()).resolves.toBeUndefined();
  });

  it('keeps running after a failed prune', async () => {
    deleteNotifications.mockRejectedValueOnce(new Error('db down'));
    const { app, hooks } = fakeApp();
    registerLogRetention(app);

    await expect(hooks.onReady()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(DAY_MS);

    expect(deleteNotifications).toHaveBeenCalledTimes(2);
  });

  it('respects LOG_RETENTION_DAYS', async () => {
    process.env.LOG_RETENTION_DAYS = '7';
    const { app, hooks } = fakeApp();
    registerLogRetention(app);

    await hooks.onReady();

    expect(cutoffOfFirstRun().getTime()).toBe(Date.now() - 7 * DAY_MS);
    expect(deleteDeadLetters.mock.calls[0][0].where.resolvedAt.lt).toEqual(cutoffOfFirstRun());
  });

  it('falls back to the default when LOG_RETENTION_DAYS is invalid', async () => {
    process.env.LOG_RETENTION_DAYS = 'soon';
    const { app, hooks } = fakeApp();
    registerLogRetention(app);

    await hooks.onReady();

    expect(cutoffOfFirstRun().getTime()).toBe(Date.now() - DEFAULT_LOG_RETENTION_DAYS * DAY_MS);
  });
});
