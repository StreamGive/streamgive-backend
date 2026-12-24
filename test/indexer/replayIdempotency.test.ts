import { xdr } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/notifications/service.js', () => ({ dispatchNotification: vi.fn() }));
vi.mock('../../src/stellar/rpc.js', () => ({ callContract: vi.fn() }));

import { prisma } from '../../src/db.js';
import { handleDonationVaultEvent } from '../../src/indexer/handlers/donationVault.js';
import { HANDLED_TOPICS } from '../../src/indexer/topics.js';
import { callContract } from '../../src/stellar/rpc.js';
import { fakeAddress, resetDb } from '../helpers/db.js';
import {
  addressScVal,
  i128ScVal,
  makeEvent,
  stringScVal,
  symbolScVal,
  u64ScVal,
} from '../helpers/events.js';

const ON_CHAIN_ID = 1n;
const T0 = new Date('2026-06-01T00:00:00.000Z');
const CLOSED_AT = '2026-06-01T00:01:00.000Z';

async function createStream(overrides: Record<string, unknown> = {}) {
  const donor = await prisma.donor.create({ data: { address: fakeAddress('A') } });
  const ngo = await prisma.ngo.create({
    data: { ownerAddress: fakeAddress('B'), name: 'NGO', verified: true },
  });
  await prisma.stream.create({
    data: {
      onChainId: ON_CHAIN_ID,
      donorId: donor.id,
      ngoId: ngo.id,
      tokenAddress: fakeAddress('T'),
      rate: '10',
      balance: '1000',
      withdrawn: '0',
      status: 'ACTIVE',
      updatedAt: T0,
      ...overrides,
    },
  });
}

/** The prior state each topic needs, and the event value the contract would send. */
const FIXTURES: Record<string, { setup: () => Promise<void>; value: () => xdr.ScVal }> = {
  created: {
    setup: async () => {},
    value: () =>
      xdr.ScVal.scvVec([
        addressScVal(fakeAddress('A')),
        addressScVal(fakeAddress('B')),
        addressScVal(fakeAddress('T')),
        i128ScVal(1000n),
        i128ScVal(10n),
      ]),
  },
  memoset: {
    setup: () => createStream(),
    value: () => xdr.ScVal.scvVec([stringScVal(''), stringScVal('Thank you')]),
  },
  withdraw: { setup: () => createStream(), value: () => i128ScVal(100n) },
  cancel: {
    setup: () => createStream(),
    value: () => xdr.ScVal.scvVec([i128ScVal(100n), i128ScVal(900n)]),
  },
  rescue: { setup: () => createStream(), value: () => i128ScVal(1000n) },
  pause: { setup: () => createStream(), value: () => u64ScVal(0n) },
  paused: { setup: () => createStream(), value: () => u64ScVal(0n) },
  resume: {
    setup: () => createStream({ status: 'PAUSED', pausedAt: T0 }),
    value: () => u64ScVal(0n),
  },
  resumed: {
    setup: () => createStream({ status: 'PAUSED', pausedAt: T0 }),
    value: () => u64ScVal(0n),
  },
  topup: { setup: () => createStream(), value: () => i128ScVal(500n) },
  ratemod: { setup: () => createStream(), value: () => i128ScVal(20n) },
};

async function snapshot() {
  return {
    donors: await prisma.donor.findMany({ orderBy: { address: 'asc' } }),
    ngos: await prisma.ngo.findMany({ orderBy: { ownerAddress: 'asc' } }),
    streams: await prisma.stream.findMany({ orderBy: { onChainId: 'asc' } }),
    deadLetters: await prisma.indexerDeadLetter.count(),
  };
}

describe('replaying a donation-vault event', () => {
  afterEach(async () => {
    vi.mocked(callContract).mockReset();
    await resetDb();
  });

  it('has a fixture for every handled topic', () => {
    expect(Object.keys(FIXTURES).sort()).toEqual([...HANDLED_TOPICS.donation_vault].sort());
  });

  it.each([...HANDLED_TOPICS.donation_vault])(
    'writes one StreamEvent row and leaves state unchanged when %s is replayed',
    async (topic) => {
      const fixture = FIXTURES[topic];
      if (!fixture) throw new Error(`no replay fixture for ${topic}`);
      await fixture.setup();
      // topup and ratemod read the stream back from chain; the chain does not
      // change between the original delivery and the replay.
      vi.mocked(callContract).mockResolvedValue({ balance: 1450n, rate: 20n });

      const event = makeEvent([symbolScVal(topic), u64ScVal(ON_CHAIN_ID)], fixture.value(), {
        ledgerClosedAt: CLOSED_AT,
      });

      await handleDonationVaultEvent(event);
      const afterFirst = await snapshot();
      await handleDonationVaultEvent(event);

      expect(await prisma.streamEvent.count({ where: { streamId: ON_CHAIN_ID } })).toBe(1);
      expect(await snapshot()).toEqual(afterFirst);
    },
  );
});
