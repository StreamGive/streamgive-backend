import { createHmac } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sendWebhookPing } from '../../src/notifications/service.js';

const TARGET = {
  id: 'endpoint-1',
  url: 'https://1.1.1.1/webhook',
  secret: 'whsec_test_secret',
};

describe('sendWebhookPing', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns ok: true with statusCode 200 and signs the ping payload', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

    const result = await sendWebhookPing({
      ...TARGET,
      previousSecret: 'whsec_old_secret',
      previousSecretExpiresAt: new Date(Date.now() + 60_000),
    });

    expect(result.ok).toBe(true);
    expect(result.statusCode).toBe(200);
    expect(result.error).toBeUndefined();
    expect(result.deliveryId).toMatch(/^ping-/);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [
      string,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(url).toBe(TARGET.url);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);

    const parsedBody = JSON.parse(init.body as string) as {
      type: string;
      endpointId: string;
      sentAt: string;
    };
    expect(parsedBody.type).toBe('ping');
    expect(parsedBody.endpointId).toBe(TARGET.id);
    expect(Number.isNaN(Date.parse(parsedBody.sentAt))).toBe(false);

    const deliveryId = init.headers['x-streamgive-delivery-id'];
    const timestamp = init.headers['x-streamgive-timestamp'];
    expect(deliveryId).toBe(result.deliveryId);
    expect(init.headers['x-streamgive-signature']).toBe(
      `v1=${createHmac('sha256', TARGET.secret).update(`${timestamp}.${deliveryId}.${init.body}`).digest('hex')}`,
    );
    expect(init.headers['x-streamgive-signature-previous']).toBe(
      `v1=${createHmac('sha256', 'whsec_old_secret').update(`${timestamp}.${deliveryId}.${init.body}`).digest('hex')}`,
    );
  });

  it('returns ok: false with statusCode 500 when the receiver responds with 500', async () => {
    fetchMock.mockResolvedValue(new Response('Internal Error', { status: 500 }));

    const result = await sendWebhookPing(TARGET);

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBe(500);
    expect(result.error).toBeUndefined();
    expect(result.deliveryId).toMatch(/^ping-/);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns ok: false with statusCode null and error "timeout" when fetch times out', async () => {
    const timeoutErr = new Error('The operation was aborted due to timeout');
    timeoutErr.name = 'TimeoutError';
    fetchMock.mockRejectedValue(timeoutErr);

    const result = await sendWebhookPing(TARGET);

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBeNull();
    expect(result.error).toBe('timeout');
    expect(result.deliveryId).toMatch(/^ping-/);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns unsafe_destination without calling fetch for non-public URLs', async () => {
    const result = await sendWebhookPing({ ...TARGET, url: 'http://127.0.0.1/webhook' });

    expect(result.ok).toBe(false);
    expect(result.statusCode).toBeNull();
    expect(result.error).toBe('unsafe_destination');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
