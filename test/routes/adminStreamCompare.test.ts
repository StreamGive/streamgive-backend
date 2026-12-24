import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { callContract } = vi.hoisted(() => ({ callContract: vi.fn() }));
vi.mock('../../src/stellar/rpc.js', () => ({ callContract }));
vi.mock('../../src/indexer/contracts.js', () => ({
  DONATION_VAULT_CONTRACT_ID: 'CVAULT',
  NGO_REGISTRY_CONTRACT_ID: 'CREGISTRY',
  WATCHED_CONTRACT_IDS: ['CREGISTRY', 'CVAULT'],
}));

import { prisma } from '../../src/db.js';
import { diffStreams } from '../../src/routes/adminStreamCompare.js';
import { buildServer } from '../../src/server.js';
import { signAdminRequest } from '../helpers/adminAuth.js';
import { fakeAddress, fakeContractAddress, resetDb } from '../helpers/db.js';

const adminKeypair = Keypair.random();
const DONOR = fakeAddress('D');
const NGO = fakeAddress('N');
const TOKEN = fakeContractAddress('T');

/** The decoded return value of `get_stream`, as callContract would hand it back. */
function chainStream(overrides: Record<string, unknown> = {}) {
  return {
    donor: DONOR,
    ngo: NGO,
    token: TOKEN,
    rate: 10n,
    balance: 900n,
    withdrawn: 100n,
    status: ['Active'],
    ...overrides,
  };
}

async function seedStream(onChainId = 7n) {
  const donor = await prisma.donor.create({ data: { address: DONOR } });
  const ngo = await prisma.ngo.create({ data: { ownerAddress: NGO, name: 'Compare NGO' } });
  await prisma.stream.create({
    data: {
      onChainId,
      donorId: donor.id,
      ngoId: ngo.id,
      tokenAddress: TOKEN,
      rate: '10',
      balance: '900',
      withdrawn: '100',
      status: 'ACTIVE',
    },
  });
}

async function compare(onChainId: string) {
  const app = buildServer();
  const url = `/v1/admin/streams/${onChainId}/compare`;
  const response = await app.inject({
    method: 'GET',
    url,
    headers: signAdminRequest(adminKeypair, 'GET', url),
  });
  await app.close();
  return response;
}

describe('GET /v1/admin/streams/:onChainId/compare', () => {
  beforeAll(() => {
    process.env.ADMIN_ADDRESS = adminKeypair.publicKey();
  });

  beforeEach(() => {
    callContract.mockReset();
  });

  afterEach(async () => {
    await resetDb();
  });

  it('requires an admin signature', async () => {
    const app = buildServer();
    const response = await app.inject({ method: 'GET', url: '/v1/admin/streams/7/compare' });
    await app.close();

    expect(response.statusCode).toBe(401);
    expect(callContract).not.toHaveBeenCalled();
  });

  it('reports a stream that matches the chain', async () => {
    await seedStream();
    callContract.mockResolvedValue(chainStream());

    const response = await compare('7');

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ onChainId: '7', matches: true, differences: [] });
    expect(body.database).toEqual(body.chain);
    expect(body.database).toEqual({
      donor: DONOR,
      ngo: NGO,
      token: TOKEN,
      rate: '10',
      balance: '900',
      withdrawn: '100',
      status: 'ACTIVE',
    });
    expect(callContract).toHaveBeenCalledWith('CVAULT', 'get_stream', [
      nativeToScVal(7n, { type: 'u64' }),
    ]);
  });

  it('returns both versions and the fields that differ', async () => {
    await seedStream();
    callContract.mockResolvedValue(
      chainStream({ balance: 650n, withdrawn: 350n, status: ['Cancelled'] }),
    );

    const response = await compare('7');

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.matches).toBe(false);
    expect(body.database).toMatchObject({ balance: '900', withdrawn: '100', status: 'ACTIVE' });
    expect(body.chain).toMatchObject({ balance: '650', withdrawn: '350', status: 'CANCELLED' });
    expect(body.differences).toEqual([
      { field: 'balance', database: '900', chain: '650' },
      { field: 'withdrawn', database: '100', chain: '350' },
      { field: 'status', database: 'ACTIVE', chain: 'CANCELLED' },
    ]);
  });

  it('reports a stream the indexer never stored', async () => {
    callContract.mockResolvedValue(chainStream());

    const response = await compare('9');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ matches: false, database: null });
    expect(response.json().differences).toHaveLength(7);
  });

  it('answers 404 for a stream neither side knows and 502 when the chain is unreadable', async () => {
    callContract.mockRejectedValue(new Error('Soroban simulation failed: not found'));
    expect((await compare('9')).statusCode).toBe(404);

    await seedStream();
    const unreadable = await compare('7');
    expect(unreadable.statusCode).toBe(502);
    expect(unreadable.json()).toEqual({ error: 'chain_unavailable' });
  });

  it('rejects an id that is not a u64', async () => {
    expect((await compare('abc')).statusCode).toBe(400);
    expect((await compare('18446744073709551616')).statusCode).toBe(400);
    expect(callContract).not.toHaveBeenCalled();
  });
});

describe('diffStreams', () => {
  const same = {
    donor: DONOR,
    ngo: NGO,
    token: TOKEN,
    rate: '1',
    balance: '2',
    withdrawn: '3',
    status: 'ACTIVE',
  };

  it('is empty for equal snapshots and lists only differing fields otherwise', () => {
    expect(diffStreams(same, { ...same })).toEqual([]);
    expect(diffStreams(same, { ...same, rate: '5' })).toEqual([
      { field: 'rate', database: '1', chain: '5' },
    ]);
  });
});
