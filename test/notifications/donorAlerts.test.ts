import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('../../src/db.js', () => ({
  prisma: {
    donorEmailAlert: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
    },
    stream: { findUnique: vi.fn() },
  },
}));
vi.mock('../../src/logger.js', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { prisma } from '../../src/db.js';
import { logger } from '../../src/logger.js';
import {
  confirmDonorEmailAlert,
  notifyDonorAlerts,
  registerDonorEmailAlert,
  unsubscribeDonorEmailAlert,
} from '../../src/notifications/donorAlerts.js';

const findUnique = prisma.donorEmailAlert.findUnique as unknown as Mock;
const upsert = prisma.donorEmailAlert.upsert as unknown as Mock;
const updateMany = prisma.donorEmailAlert.updateMany as unknown as Mock;
const deleteMany = prisma.donorEmailAlert.deleteMany as unknown as Mock;
const findMany = prisma.donorEmailAlert.findMany as unknown as Mock;
const findStream = prisma.stream.findUnique as unknown as Mock;

const DONOR_ADDRESS = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
const ENV_KEYS = ['RESEND_API_KEY', 'NOTIFY_EMAIL_FROM', 'API_PUBLIC_URL'] as const;
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

describe('donor email alerts', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'));
    vi.stubGlobal('fetch', fetchMock);
    process.env.RESEND_API_KEY = 're_test_key';
    process.env.NOTIFY_EMAIL_FROM = 'StreamGive <no-reply@streamgive.test>';
    process.env.API_PUBLIC_URL = 'https://api.streamgive.test';
    findUnique.mockResolvedValue(null);
    upsert.mockResolvedValue({ unsubscribeToken: 'unsub-token-1' });
    updateMany.mockResolvedValue({ count: 1 });
    deleteMany.mockResolvedValue({ count: 1 });
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    findStream.mockResolvedValue(null);
    findMany.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
  });

  describe('registerDonorEmailAlert', () => {
    it('returns not_configured without touching the database when email settings are missing or invalid', async () => {
      delete process.env.RESEND_API_KEY;
      await expect(registerDonorEmailAlert(DONOR_ADDRESS, 'donor@example.com')).resolves.toBe(
        'not_configured',
      );

      process.env.RESEND_API_KEY = 're_test_key';
      delete process.env.NOTIFY_EMAIL_FROM;
      await expect(registerDonorEmailAlert(DONOR_ADDRESS, 'donor@example.com')).resolves.toBe(
        'not_configured',
      );

      process.env.NOTIFY_EMAIL_FROM = 'StreamGive <no-reply@streamgive.test>';
      process.env.API_PUBLIC_URL = 'http://insecure.example.com';
      await expect(registerDonorEmailAlert(DONOR_ADDRESS, 'donor@example.com')).resolves.toBe(
        'not_configured',
      );

      expect(findUnique).not.toHaveBeenCalled();
      expect(upsert).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns already_verified on repeat registration for a verified subscription', async () => {
      findUnique.mockResolvedValue({
        verifiedAt: new Date('2026-12-17T00:00:00.000Z'),
        lastVerificationSentAt: new Date('2026-12-17T00:00:00.000Z'),
      });

      await expect(registerDonorEmailAlert(DONOR_ADDRESS, '  Donor@Example.COM  ')).resolves.toBe(
        'already_verified',
      );

      expect(findUnique).toHaveBeenCalledWith({
        where: {
          donorAddress_email: { donorAddress: DONOR_ADDRESS, email: 'donor@example.com' },
        },
      });
      expect(upsert).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('returns cooldown when a repeat request arrives within the 5-minute cooldown window', async () => {
      findUnique.mockResolvedValue({
        verifiedAt: null,
        lastVerificationSentAt: new Date('2026-12-18T11:55:00.001Z'),
      });

      await expect(registerDonorEmailAlert(DONOR_ADDRESS, 'donor@example.com')).resolves.toBe(
        'cooldown',
      );

      expect(upsert).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends a fresh verification email after cooldown expires and returns sent', async () => {
      findUnique.mockResolvedValue({
        verifiedAt: null,
        lastVerificationSentAt: new Date('2026-12-18T11:55:00.000Z'),
      });

      await expect(registerDonorEmailAlert(DONOR_ADDRESS, '  Donor@Example.com ')).resolves.toBe(
        'sent',
      );

      expect(upsert).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.resend.com/emails');
      const payload = JSON.parse(init.body as string) as {
        to: string[];
        html: string;
        text: string;
      };
      expect(payload.to).toEqual(['donor@example.com']);
      expect(payload.html).toContain(
        'https://api.streamgive.test/v1/donor-email-alerts/verify?token=',
      );
      expect(payload.html).toContain(
        'https://api.streamgive.test/v1/donor-email-alerts/unsubscribe?token=unsub-token-1',
      );
    });

    it('returns failed when the email provider rejects the request', async () => {
      fetchMock.mockResolvedValue(new Response('bad gateway', { status: 502 }));

      await expect(registerDonorEmailAlert(DONOR_ADDRESS, 'donor@example.com')).resolves.toBe(
        'failed',
      );
    });
  });

  describe('confirmDonorEmailAlert', () => {
    it('returns true and clears the token when given a valid unexpired token', async () => {
      const token = 'valid-verify-token';
      updateMany.mockResolvedValue({ count: 1 });

      await expect(confirmDonorEmailAlert(token)).resolves.toBe(true);

      expect(updateMany).toHaveBeenCalledWith({
        where: {
          verificationTokenHash: sha256(token),
          verificationExpiresAt: { gt: new Date('2026-12-18T12:00:00.000Z') },
          verifiedAt: null,
        },
        data: {
          verifiedAt: new Date('2026-12-18T12:00:00.000Z'),
          verificationTokenHash: null,
          verificationExpiresAt: null,
        },
      });
    });

    it('returns false for an expired or repeated token', async () => {
      const token = 'expired-or-used-token';
      updateMany.mockResolvedValue({ count: 0 });

      await expect(confirmDonorEmailAlert(token)).resolves.toBe(false);
    });
  });

  describe('unsubscribeDonorEmailAlert', () => {
    it('deletes the subscription for a valid token and is idempotent on repeated tokens', async () => {
      const token = 'unsub-token-1';
      deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

      await expect(unsubscribeDonorEmailAlert(token)).resolves.toBeUndefined();
      await expect(unsubscribeDonorEmailAlert(token)).resolves.toBeUndefined();

      expect(deleteMany).toHaveBeenCalledTimes(2);
      expect(deleteMany).toHaveBeenNthCalledWith(1, { where: { unsubscribeToken: token } });
      expect(deleteMany).toHaveBeenNthCalledWith(2, { where: { unsubscribeToken: token } });
    });
  });
  describe('notifyDonorAlerts', () => {
    const streamCreated = {
      type: 'stream_created',
      eventId: 'event-1',
      streamId: '42',
      donorAddress: DONOR_ADDRESS,
      ngoId: 'ngo-1',
    } as const;

    beforeEach(() => {
      findStream.mockResolvedValue({
        onChainId: 42n,
        donor: { address: DONOR_ADDRESS },
        ngo: { name: 'Red Cross', displayName: null },
      });
    });

    it('emails a verified subscriber a summary and an unsubscribe link', async () => {
      findMany.mockResolvedValue([
        { email: 'donor@example.com', unsubscribeToken: 'unsub-token-1' },
      ]);

      await notifyDonorAlerts(streamCreated);

      expect(findStream).toHaveBeenCalledWith(
        expect.objectContaining({ where: { onChainId: 42n } }),
      );
      expect(findMany).toHaveBeenCalledWith({
        where: { donorAddress: DONOR_ADDRESS, verifiedAt: { not: null } },
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.resend.com/emails');
      const payload = JSON.parse(init.body as string) as {
        to: string[];
        subject: string;
        text: string;
        headers: Record<string, string>;
      };
      const stop =
        'https://api.streamgive.test/v1/donor-email-alerts/unsubscribe?token=unsub-token-1';
      expect(payload.to).toEqual(['donor@example.com']);
      expect(payload.subject).toBe('StreamGive: stream #42 was created');
      expect(payload.text).toContain('Your stream #42 to Red Cross was created.');
      expect(payload.text).toContain(stop);
      expect(payload.headers['List-Unsubscribe']).toBe(`<${stop}>`);
    });

    it('words a cancelled stream as ended and prefers the NGO display name', async () => {
      findStream.mockResolvedValue({
        onChainId: 42n,
        donor: { address: DONOR_ADDRESS },
        ngo: { name: 'Red Cross', displayName: 'Red Cross Nigeria' },
      });
      findMany.mockResolvedValue([
        { email: 'donor@example.com', unsubscribeToken: 'unsub-token-1' },
      ]);

      await notifyDonorAlerts({ ...streamCreated, type: 'stream_cancelled' });

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      const payload = JSON.parse(init.body as string) as { subject: string; text: string };
      expect(payload.subject).toBe('StreamGive: stream #42 has ended');
      expect(payload.text).toContain('Your stream #42 to Red Cross Nigeria has ended.');
    });

    it('sends nothing when the donor has no verified subscriber', async () => {
      // The query only asks for verified rows, so an unverified address never comes back.
      findMany.mockResolvedValue([]);

      await notifyDonorAlerts(streamCreated);

      expect(findMany).toHaveBeenCalledWith({
        where: { donorAddress: DONOR_ADDRESS, verifiedAt: { not: null } },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not throw and keeps alerting the other subscribers when the provider fails', async () => {
      findMany.mockResolvedValue([
        { email: 'first@example.com', unsubscribeToken: 'unsub-1' },
        { email: 'second@example.com', unsubscribeToken: 'unsub-2' },
      ]);
      fetchMock
        .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
        .mockRejectedValueOnce(new Error('network down'));

      await expect(notifyDonorAlerts(streamCreated)).resolves.toBeUndefined();

      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('logs and swallows a database failure', async () => {
      findStream.mockRejectedValue(new Error('database unavailable'));

      await expect(notifyDonorAlerts(streamCreated)).resolves.toBeUndefined();

      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({ err: expect.any(Error) }),
        'donor email alerts failed',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('ignores other event types, an unknown stream and missing email settings', async () => {
      await notifyDonorAlerts({
        type: 'ngo_approved',
        eventId: 'event-2',
        ownerAddress: DONOR_ADDRESS,
        ngoId: 'ngo-1',
      });
      expect(findStream).not.toHaveBeenCalled();

      findStream.mockResolvedValue(null);
      await notifyDonorAlerts(streamCreated);
      expect(findMany).not.toHaveBeenCalled();

      delete process.env.RESEND_API_KEY;
      await notifyDonorAlerts(streamCreated);

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
