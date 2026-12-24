import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { prisma } from '../../src/db.js';
import { buildServer } from '../../src/server.js';
import { signAdminRequest } from '../helpers/adminAuth.js';
import { resetDb } from '../helpers/db.js';

const adminKeypair = Keypair.random();
const ENDPOINT_A = '11111111-1111-4111-8111-111111111111';
const ENDPOINT_B = '22222222-2222-4222-8222-222222222222';
const SECRET_URL = 'https://hooks.example.com/services/T000/B000/secret-path';

async function getDeliveries(query = '') {
  const app = buildServer();
  const url = `/v1/admin/webhook-deliveries${query}`;
  const response = await app.inject({
    method: 'GET',
    url,
    headers: signAdminRequest(adminKeypair, 'GET', url),
  });
  await app.close();
  return response;
}

function delivery(index: number, overrides: Record<string, unknown> = {}) {
  return {
    deliveryKey: `delivery-${index}`,
    eventId: `event-${index}`,
    eventType: 'stream_created',
    channel: `webhook:${ENDPOINT_A}`,
    url: SECRET_URL,
    secret: 'whsec_super_secret',
    previousSecret: 'whsec_old_secret',
    payload: '{"private":"payload"}',
    createdAt: new Date(1700000000000 + index * 1000),
    ...overrides,
  };
}

describe('GET /v1/admin/webhook-deliveries', () => {
  beforeAll(() => {
    process.env.ADMIN_ADDRESS = adminKeypair.publicKey();
  });

  afterEach(async () => {
    await resetDb();
  });

  it('requires an admin signature', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/v1/admin/webhook-deliveries' });
    await app.close();

    expect(response.statusCode).toBe(401);
  });

  it('filters by status and endpoint', async () => {
    await prisma.webhookDelivery.createMany({
      data: [
        delivery(1, { status: 'FAILED', attempts: 5 }),
        delivery(2, { status: 'SUCCEEDED' }),
        delivery(3, { status: 'FAILED', channel: `webhook:${ENDPOINT_B}` }),
        delivery(4, { status: 'PENDING' }),
      ],
    });

    const failed = await getDeliveries('?status=FAILED');
    expect(failed.statusCode).toBe(200);
    expect(failed.json().total).toBe(2);
    expect(failed.json().deliveries.map((d: { eventId: string }) => d.eventId)).toEqual([
      'event-3',
      'event-1',
    ]);

    const failedForA = await getDeliveries(`?status=FAILED&endpoint=${ENDPOINT_A}`);
    expect(failedForA.json().deliveries).toHaveLength(1);
    expect(failedForA.json().deliveries[0]).toMatchObject({
      eventId: 'event-1',
      endpointId: ENDPOINT_A,
      status: 'FAILED',
      attempts: 5,
      maxAttempts: 5,
    });

    const forB = await getDeliveries(`?endpoint=${ENDPOINT_B}`);
    expect(forB.json().total).toBe(1);
  });

  it('never returns URLs, payloads or secrets', async () => {
    await prisma.webhookDelivery.create({
      data: delivery(1, {
        status: 'FAILED',
        lastError: `connect ECONNREFUSED ${SECRET_URL}?token=abc`,
      }),
    });
    await prisma.webhookDelivery.create({
      data: delivery(2, { channel: 'webhook', deliveryKey: 'legacy' }),
    });

    const response = await getDeliveries();
    const body = response.json();
    const text = response.body;

    expect(response.statusCode).toBe(200);
    expect(text).not.toContain('hooks.example.com');
    expect(text).not.toContain('whsec_');
    expect(text).not.toContain('private');
    for (const row of body.deliveries) {
      expect(Object.keys(row)).not.toEqual(
        expect.arrayContaining(['url', 'secret', 'previousSecret', 'payload']),
      );
    }
    expect(body.deliveries.map((d: { lastError: string | null }) => d.lastError)).toContain(
      'connect ECONNREFUSED [redacted-url]',
    );
    // A delivery queued before per-endpoint channels has no endpoint id.
    expect(
      body.deliveries.find((d: { eventId: string }) => d.eventId === 'event-2').endpointId,
    ).toBeNull();
  });

  it('pages newest first with a cursor', async () => {
    await prisma.webhookDelivery.createMany({ data: [1, 2, 3].map((index) => delivery(index)) });

    const first = await getDeliveries('?limit=2');
    expect(first.json()).toMatchObject({ total: 3, hasMore: true });
    expect(first.json().deliveries.map((d: { eventId: string }) => d.eventId)).toEqual([
      'event-3',
      'event-2',
    ]);

    const second = await getDeliveries(`?limit=2&cursor=${first.json().nextCursor}`);
    expect(second.json()).toMatchObject({ hasMore: false, nextCursor: null });
    expect(second.json().deliveries.map((d: { eventId: string }) => d.eventId)).toEqual([
      'event-1',
    ]);
  });

  it('returns an empty page for an unknown cursor and 400 for bad filters', async () => {
    await prisma.webhookDelivery.create({ data: delivery(1) });

    const unknown = await getDeliveries('?cursor=33333333-3333-4333-8333-333333333333');
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json()).toMatchObject({ deliveries: [], total: 1, hasMore: false });

    expect((await getDeliveries('?status=DONE')).statusCode).toBe(400);
    expect((await getDeliveries('?endpoint=not-a-uuid')).statusCode).toBe(400);
  });
});
