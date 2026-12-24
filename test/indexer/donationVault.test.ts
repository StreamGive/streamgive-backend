import { xdr } from '@stellar/stellar-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/notifications/service.js', () => ({ dispatchNotification: vi.fn() }));
vi.mock('../../src/stellar/rpc.js', () => ({ callContract: vi.fn() }));

import { prisma } from '../../src/db.js';
import {
  DONATION_VAULT_HANDLERS,
  handleDonationVaultEvent,
} from '../../src/indexer/handlers/donationVault.js';
import { handleNgoRegistryEvent } from '../../src/indexer/handlers/ngoRegistry.js';
import { logger } from '../../src/logger.js';
import { dispatchNotification } from '../../src/notifications/service.js';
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
import { DONATION_VAULT_TOPICS, NGO_REGISTRY_TOPICS } from '../../src/indexer/topics.js';

describe('handleDonationVaultEvent', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.mocked(dispatchNotification).mockClear();
    vi.mocked(callContract).mockReset();
    await resetDb();
  });

  it('creates a stream (and placeholder donor/ngo rows) on a created event', async () => {
    const donor = fakeAddress('A');
    const ngo = fakeAddress('B');
    const token = fakeAddress('C');

    const closedAt = '2024-01-15T12:00:00.000Z';
    const txHash = 'b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4';
    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.created), u64ScVal(1n)],
      xdr.ScVal.scvVec([
        addressScVal(donor),
        addressScVal(ngo),
        addressScVal(token),
        i128ScVal(1000n),
        i128ScVal(10n),
      ]),
      { ledgerClosedAt: closedAt, txHash },
    );

    await handleDonationVaultEvent(event);

    const stream = await prisma.stream.findUnique({ where: { onChainId: 1n } });
    expect(stream?.balance).toBe('1000');
    expect(stream?.rate).toBe('10');
    expect(stream?.withdrawn).toBe('0');
    expect(stream?.status).toBe('ACTIVE');
    expect(stream?.createdAt.toISOString()).toBe(new Date(closedAt).toISOString());
    expect(stream?.createdTxHash).toBe(txHash);

    expect(await prisma.donor.findUnique({ where: { address: donor } })).not.toBeNull();

    // Never went through ngo-registry — placeholder, unverified.
    const ngoRow = await prisma.ngo.findUniqueOrThrow({ where: { ownerAddress: ngo } });
    expect(ngoRow?.verified).toBe(false);
    expect(dispatchNotification).toHaveBeenCalledWith({
      type: 'stream_created',
      eventId: event.id,
      streamId: '1',
      donorAddress: donor,
      ngoId: ngoRow.id,
    });

    // A StreamEvent row must be written atomically with the stream upsert.
    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'created' } });
    expect(streamEvent).not.toBeNull();
    expect(streamEvent?.streamId).toBe(1n);
    expect(streamEvent?.ledger).toBe(100);
    expect(streamEvent?.txHash).toBe(txHash);
    expect(streamEvent?.payload).toMatchObject({
      deposit: '1000',
      rate: '10',
    });
  });

  it('preserves a registered and verified NGO name on a created event', async () => {
    const donor = fakeAddress('M');
    const ngo = fakeAddress('N');
    const token = fakeAddress('O');
    const registeredName = 'Doctors Without Borders';

    await handleNgoRegistryEvent(
      makeEvent(
        [symbolScVal(NGO_REGISTRY_TOPICS.register), addressScVal(ngo)],
        stringScVal(registeredName),
      ),
    );
    await handleNgoRegistryEvent(
      makeEvent([symbolScVal(NGO_REGISTRY_TOPICS.approved), addressScVal(ngo)], stringScVal('')),
    );

    await handleDonationVaultEvent(
      makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.created), u64ScVal(5n)],
        xdr.ScVal.scvVec([
          addressScVal(donor),
          addressScVal(ngo),
          addressScVal(token),
          i128ScVal(1000n),
          i128ScVal(10n),
        ]),
      ),
    );

    const ngoRow = await prisma.ngo.findUnique({ where: { ownerAddress: ngo } });
    expect(ngoRow?.name).toBe(registeredName);
    expect(ngoRow?.verified).toBe(true);
  });

  it('applies a withdraw event as a balance/withdrawn delta', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('D') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('E'), name: 'NGO E' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 2n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('F'),
        rate: '10',
        balance: '1000',
        withdrawn: '0',
      },
    });

    await handleDonationVaultEvent(
      makeEvent([symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(2n)], i128ScVal(500n)),
    );

    const stream = await prisma.stream.findUnique({ where: { onChainId: 2n } });
    expect(stream?.balance).toBe('500');
    expect(stream?.withdrawn).toBe('500');

    // A StreamEvent row must be written atomically with the stream update.
    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'withdraw' } });
    expect(streamEvent).not.toBeNull();
    expect(streamEvent?.streamId).toBe(2n);
    expect(streamEvent?.ledger).toBe(100);
    expect(streamEvent?.payload).toMatchObject({ accrued: '500' });
  });

  it('sets updatedAt from the on-chain ledger close time on a withdraw event', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('D2') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('E2'), name: 'NGO E2' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 20n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('F2'),
        rate: '10',
        balance: '1000',
        withdrawn: '0',
      },
    });

    const onChainTime = '2024-03-10T08:00:00.000Z';
    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(20n)],
      i128ScVal(200n),
      {
        ledgerClosedAt: onChainTime,
      },
    );
    await handleDonationVaultEvent(event);

    const stream = await prisma.stream.findUnique({ where: { onChainId: 20n } });
    expect(stream?.updatedAt.toISOString()).toBe(new Date(onChainTime).toISOString());
  });

  it('clamps the balance to zero when accrued exceeds the recorded balance', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('M') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('N'), name: 'NGO N' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 5n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('O'),
        rate: '10',
        balance: '400',
        withdrawn: '100',
      },
    });

    await handleDonationVaultEvent(
      makeEvent([symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(5n)], i128ScVal(500n)),
    );

    const stream = await prisma.stream.findUnique({ where: { onChainId: 5n } });
    expect(stream?.balance).toBe('0');
    expect(stream?.withdrawn).toBe('600');
    expect(warn).toHaveBeenCalledWith(
      { onChainId: '5', balance: '400', accrued: '500' },
      'withdraw exceeds recorded stream balance',
    );
  });

  it('applies a cancel event: settles accrued, zeroes balance/rate, marks cancelled', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('G') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('H'), name: 'NGO H' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 3n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('I'),
        rate: '10',
        balance: '1000',
        withdrawn: '200',
      },
    });

    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(3n)],
      xdr.ScVal.scvVec([i128ScVal(300n), i128ScVal(700n)]),
    );
    await handleDonationVaultEvent(event);

    const stream = await prisma.stream.findUnique({ where: { onChainId: 3n } });
    expect(stream?.balance).toBe('0');
    expect(stream?.rate).toBe('0');
    expect(stream?.lastRate).toBe('10'); // original rate preserved from before cancel
    expect(stream?.withdrawn).toBe('500'); // 200 already withdrawn + 300 settled on cancel
    expect(stream?.status).toBe('CANCELLED');

    // A StreamEvent row must be written atomically with the stream update.
    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'cancel' } });
    expect(streamEvent).not.toBeNull();
    expect(streamEvent?.streamId).toBe(3n);
    expect(streamEvent?.ledger).toBe(100);
    expect(streamEvent?.payload).toMatchObject({ accrued: '300', refund: '700' });
  });

  it('sets updatedAt from the on-chain ledger close time on a cancel event', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('G2') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('H2'), name: 'NGO H2' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 30n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('I2'),
        rate: '10',
        balance: '1000',
        withdrawn: '200',
      },
    });

    const onChainTime = '2024-06-20T15:30:00.000Z';
    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(30n)],
      xdr.ScVal.scvVec([i128ScVal(300n), i128ScVal(700n)]),
      { ledgerClosedAt: onChainTime },
    );
    await handleDonationVaultEvent(event);

    const stream = await prisma.stream.findUnique({ where: { onChainId: 30n } });
    expect(stream?.updatedAt.toISOString()).toBe(new Date(onChainTime).toISOString());
  });

  it('refreshes balance and rate from get_stream on a topup event', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('J') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('K'), name: 'NGO K' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 4n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('L'),
        rate: '10',
        balance: '1000',
        withdrawn: '0',
      },
    });
    vi.mocked(callContract).mockResolvedValue({ balance: 1450n, rate: 10n });

    await handleDonationVaultEvent(
      makeEvent([symbolScVal(DONATION_VAULT_TOPICS.topup), u64ScVal(4n)], i128ScVal(500n)),
    );

    expect(callContract).toHaveBeenCalledOnce();
    expect(vi.mocked(callContract).mock.calls[0][1]).toBe('get_stream');
    const stream = await prisma.stream.findUnique({ where: { onChainId: 4n } });
    expect(stream?.balance).toBe('1450'); // the read, not the event's 500
    expect(stream?.rate).toBe('10');

    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'topup' } });
    expect(streamEvent?.payload).toEqual({ balance: '1450', rate: '10' });
  });

  it('is idempotent when the same created event is replayed', async () => {
    const donor = fakeAddress('AA');
    const ngo = fakeAddress('AB');
    const token = fakeAddress('AC');

    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.created), u64ScVal(7n)],
      xdr.ScVal.scvVec([
        addressScVal(donor),
        addressScVal(ngo),
        addressScVal(token),
        i128ScVal(1000n),
        i128ScVal(10n),
      ]),
    );

    // Process the exact same event twice — the second pass is a replay
    // (e.g. indexer restarted after a crash between handler and checkpoint).
    await handleDonationVaultEvent(event);
    await handleDonationVaultEvent(event);

    // Exactly one row of each, not two.
    expect(await prisma.donor.count({ where: { address: donor } })).toBe(1);
    expect(await prisma.ngo.count({ where: { ownerAddress: ngo } })).toBe(1);
    expect(await prisma.stream.count({ where: { onChainId: 7n } })).toBe(1);

    // And the single stream row has the original values — the replay didn't
    // touch balance/rate/status.
    const stream = await prisma.stream.findUnique({ where: { onChainId: 7n } });
    expect(stream?.balance).toBe('1000');
    expect(stream?.rate).toBe('10');
    expect(stream?.withdrawn).toBe('0');
    expect(stream?.status).toBe('ACTIVE');
  });

  it('warns and records a dead letter when a withdraw event is received for an unknown stream', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const unknownOnChainId = 999n;
    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(unknownOnChainId)],
      i128ScVal(500n),
    );

    await expect(handleDonationVaultEvent(event)).resolves.not.toThrow();

    const stream = await prisma.stream.findUnique({ where: { onChainId: unknownOnChainId } });
    expect(stream).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      { eventId: event.id, streamId: unknownOnChainId.toString() },
      'withdraw event received for unknown stream',
    );

    const deadLetter = await prisma.indexerDeadLetter.findUnique({
      where: { eventId: event.id },
    });
    expect(deadLetter).not.toBeNull();
    expect(deadLetter?.error).toContain(`unknown stream: ${unknownOnChainId}`);
  });

  it('warns and records a dead letter when a cancel event is received for an unknown stream', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const unknownOnChainId = 999n;
    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(unknownOnChainId)],
      xdr.ScVal.scvVec([i128ScVal(300n), i128ScVal(700n)]),
    );

    await expect(handleDonationVaultEvent(event)).resolves.not.toThrow();

    const stream = await prisma.stream.findUnique({ where: { onChainId: unknownOnChainId } });
    expect(stream).toBeNull();
    expect(warn).toHaveBeenCalledWith(
      { eventId: event.id, streamId: unknownOnChainId.toString() },
      'cancel event received for unknown stream',
    );

    const deadLetter = await prisma.indexerDeadLetter.findUnique({
      where: { eventId: event.id },
    });
    expect(deadLetter).not.toBeNull();
    expect(deadLetter?.error).toContain(`unknown stream: ${unknownOnChainId}`);
  });

  it('refreshes balance and rate from get_stream on a ratemod event', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('M') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('N'), name: 'NGO N' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 5n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('O'),
        rate: '10',
        balance: '1000',
        withdrawn: '300',
        status: 'ACTIVE',
      },
    });
    // The balance differs from the stored one because accrual settled when the rate changed.
    vi.mocked(callContract).mockResolvedValue({ balance: 940n, rate: 25n });

    await handleDonationVaultEvent(
      makeEvent([symbolScVal(DONATION_VAULT_TOPICS.ratemod), u64ScVal(5n)], i128ScVal(25n)),
    );

    const stream = await prisma.stream.findUnique({ where: { onChainId: 5n } });
    expect(stream?.rate).toBe('25');
    expect(stream?.balance).toBe('940');
    expect(stream?.withdrawn).toBe('300');
    expect(await prisma.streamEvent.count({ where: { type: 'ratemod' } })).toBe(1);
  });

  it('dead-letters a topup event for an unknown stream', async () => {
    vi.mocked(callContract).mockResolvedValue({ balance: 1n, rate: 1n });
    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.topup), u64ScVal(999n)],
      i128ScVal(500n),
      { id: 'unknown-stream-topup' },
    );

    await handleDonationVaultEvent(event);
    await handleDonationVaultEvent(event);

    const deadLetter = await prisma.indexerDeadLetter.findFirst();
    expect(deadLetter?.error).toContain('unknown stream: 999');
    expect(deadLetter?.attempts).toBe(2);
    expect(await prisma.indexerDeadLetter.count()).toBe(1);
    expect(await prisma.streamEvent.count({ where: { type: 'topup' } })).toBe(0);
  });

  it('has an explicit handler for every known donation-vault topic', () => {
    expect(Object.keys(DONATION_VAULT_HANDLERS).sort()).toEqual([
      'cancel',
      'created',
      'drained',
      'memoset',
      'pause',
      'paused',
      'ratemod',
      'reduce',
      'rescue',
      'resume',
      'resumed',
      'topup',
      'transfer',
      'withdraw',
    ]);
  });

  it('leaves a cancelled stream untouched on a topup event', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('S') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('T'), name: 'NGO T' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 6n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('U'),
        rate: '0',
        balance: '0',
        withdrawn: '100',
        status: 'CANCELLED',
      },
    });
    vi.mocked(callContract).mockResolvedValue({ balance: 500n, rate: 10n });

    await handleDonationVaultEvent(
      makeEvent([symbolScVal(DONATION_VAULT_TOPICS.topup), u64ScVal(6n)], i128ScVal(500n)),
    );

    const stream = await prisma.stream.findUnique({ where: { onChainId: 6n } });
    expect(stream?.balance).toBe('0');
    expect(await prisma.streamEvent.count({ where: { type: 'topup' } })).toBe(0);
  });

  it('throws and leaves the stream unchanged when get_stream fails', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('V') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('W'), name: 'NGO W' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 7n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('X'),
        rate: '10',
        balance: '1000',
        withdrawn: '0',
      },
    });
    vi.mocked(callContract).mockRejectedValue(new Error('rpc down'));

    await expect(
      handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.topup), u64ScVal(7n)], i128ScVal(500n)),
      ),
    ).rejects.toThrow('rpc down');

    const stream = await prisma.stream.findUnique({ where: { onChainId: 7n } });
    expect(stream?.balance).toBe('1000');
  });

  it('does not re-apply accrued to withdrawn on a duplicated cancel event (#266)', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('P') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('Q'), name: 'NGO Q' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 40n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('R'),
        rate: '10',
        balance: '1000',
        withdrawn: '0',
        status: 'ACTIVE',
      },
    });

    const cancelEvent = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(40n)],
      xdr.ScVal.scvVec([i128ScVal(300n), i128ScVal(700n)]),
    );

    // First cancel event applies
    await handleDonationVaultEvent(cancelEvent);

    let stream = await prisma.stream.findUnique({ where: { onChainId: 40n } });
    expect(stream?.status).toBe('CANCELLED');
    expect(stream?.balance).toBe('0');
    expect(stream?.rate).toBe('0');
    expect(stream?.withdrawn).toBe('300');

    // Duplicate cancel event should be ignored
    await handleDonationVaultEvent(cancelEvent);

    stream = await prisma.stream.findUnique({ where: { onChainId: 40n } });
    expect(stream?.status).toBe('CANCELLED');
    expect(stream?.balance).toBe('0');
    expect(stream?.rate).toBe('0');
    expect(stream?.withdrawn).toBe('300');

    const cancelEvents = await prisma.streamEvent.findMany({
      where: { streamId: 40n, type: 'cancel' },
    });
    expect(cancelEvents).toHaveLength(1);
  });

  it('ignores a withdraw event received after stream is cancelled (#266)', async () => {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('S') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('T'), name: 'NGO T' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 50n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('U'),
        rate: '10',
        balance: '1000',
        withdrawn: '0',
        status: 'ACTIVE',
      },
    });

    // First cancel stream
    await handleDonationVaultEvent(
      makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(50n)],
        xdr.ScVal.scvVec([i128ScVal(400n), i128ScVal(600n)]),
      ),
    );

    let stream = await prisma.stream.findUnique({ where: { onChainId: 50n } });
    expect(stream?.status).toBe('CANCELLED');
    expect(stream?.withdrawn).toBe('400');
    expect(stream?.balance).toBe('0');

    // Withdraw arriving after cancel should be ignored
    await handleDonationVaultEvent(
      makeEvent([symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(50n)], i128ScVal(100n)),
    );

    stream = await prisma.stream.findUnique({ where: { onChainId: 50n } });
    expect(stream?.status).toBe('CANCELLED');
    expect(stream?.withdrawn).toBe('400');
    expect(stream?.balance).toBe('0');

    const withdrawEvents = await prisma.streamEvent.findMany({
      where: { streamId: 50n, type: 'withdraw' },
    });
    expect(withdrawEvents).toHaveLength(0);
  });

  it('does not fail handler or dead-letter when notification log write fails (#269)', async () => {
    vi.spyOn(prisma.notificationLog, 'create').mockRejectedValue(
      new Error('database error in notificationLog.create'),
    );

    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('V') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('W'), name: 'NGO W' },
    });
    await prisma.stream.create({
      data: {
        onChainId: 60n,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('X'),
        rate: '10',
        balance: '1000',
        withdrawn: '0',
        status: 'ACTIVE',
      },
    });

    const event = makeEvent(
      [symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(60n)],
      i128ScVal(250n),
    );

    await expect(handleDonationVaultEvent(event)).resolves.not.toThrow();

    const stream = await prisma.stream.findUnique({ where: { onChainId: 60n } });
    expect(stream?.balance).toBe('750');
    expect(stream?.withdrawn).toBe('250');

    const deadLetter = await prisma.indexerDeadLetter.findUnique({
      where: { eventId: event.id },
    });
    expect(deadLetter).toBeNull();
  });
});

describe('handleDonationVaultEvent handler branches (#316)', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.mocked(dispatchNotification).mockClear();
    await resetDb();
  });

  async function seedStream(onChainId: bigint, balance: string, withdrawn = '0') {
    const donorRow = await prisma.donor.create({ data: { address: fakeAddress('D') } });
    const ngoRow = await prisma.ngo.create({
      data: { ownerAddress: fakeAddress('E'), name: 'NGO E' },
    });
    await prisma.stream.create({
      data: {
        onChainId,
        donorId: donorRow.id,
        ngoId: ngoRow.id,
        tokenAddress: fakeAddress('F'),
        rate: '10',
        balance,
        withdrawn,
      },
    });
  }

  const clampWarnings = (warn: ReturnType<typeof vi.spyOn>) =>
    warn.mock.calls.filter(([, message]) => message === 'withdraw exceeds recorded stream balance');

  describe('withdraw clamp', () => {
    it('does not warn on an ordinary withdraw that leaves a positive balance', async () => {
      const warn = vi.spyOn(logger, 'warn');
      await seedStream(70n, '1000');

      await handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(70n)], i128ScVal(400n)),
      );

      expect(clampWarnings(warn)).toHaveLength(0);
      const stream = await prisma.stream.findUnique({ where: { onChainId: 70n } });
      expect(stream?.balance).toBe('600');
    });

    it('does not warn when a withdraw drains the balance to exactly zero', async () => {
      const warn = vi.spyOn(logger, 'warn');
      await seedStream(71n, '500');

      await handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(71n)], i128ScVal(500n)),
      );

      expect(clampWarnings(warn)).toHaveLength(0);
      const stream = await prisma.stream.findUnique({ where: { onChainId: 71n } });
      expect(stream?.balance).toBe('0');
      expect(stream?.withdrawn).toBe('500');
    });

    it('warns once on a clamp and still records the event and notification with the raw amount', async () => {
      const warn = vi.spyOn(logger, 'warn');
      await seedStream(72n, '400', '100');
      const event = makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.withdraw), u64ScVal(72n)],
        i128ScVal(500n),
      );

      await handleDonationVaultEvent(event);

      expect(clampWarnings(warn)).toEqual([
        [
          { onChainId: '72', balance: '400', accrued: '500' },
          'withdraw exceeds recorded stream balance',
        ],
      ]);

      // The clamp only floors the balance; the audit trail keeps the real amount.
      const streamEvent = await prisma.streamEvent.findFirst({ where: { streamId: 72n } });
      expect(streamEvent?.type).toBe('withdraw');
      expect(streamEvent?.payload).toMatchObject({ accrued: '500' });
      expect(dispatchNotification).toHaveBeenCalledWith({
        type: 'stream_withdrawn',
        eventId: event.id,
        streamId: '72',
        amount: '500',
      });
    });
  });

  describe('rescue', () => {
    it.each(['ACTIVE', 'PAUSED'])(
      'closes a stream in %s status and records the refund once',
      async (status) => {
        const onChainId = 90n;
        const refund = 9007199254740993n;
        await seedStream(onChainId, refund.toString(), '200');
        if (status === 'PAUSED') {
          await handleDonationVaultEvent(
            makeEvent([symbolScVal('pause'), u64ScVal(onChainId)], xdr.ScVal.scvVoid()),
          );
        }
        const event = makeEvent([symbolScVal('rescue'), u64ScVal(onChainId)], i128ScVal(refund), {
          ledger: 101,
          ledgerClosedAt: '2026-10-01T12:00:00.000Z',
        });

        await handleDonationVaultEvent(event);
        await handleDonationVaultEvent(event);

        const stream = await prisma.stream.findUniqueOrThrow({ where: { onChainId } });
        expect(stream).toMatchObject({
          status: 'CANCELLED',
          balance: '0',
          rate: '0',
          lastRate: '10',
          withdrawn: '200',
          pausedAt: null,
          updatedAt: new Date(event.ledgerClosedAt),
        });
        const rows = await prisma.streamEvent.findMany({
          where: { streamId: onChainId, type: 'rescue' },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ ledger: event.ledger, txHash: event.txHash });
        expect(rows[0].payload).toEqual({ refund: refund.toString() });
      },
    );

    it('dead-letters a rescue for an unknown stream', async () => {
      const event = makeEvent([symbolScVal('rescue'), u64ScVal(999n)], i128ScVal(0n));
      await handleDonationVaultEvent(event);

      const deadLetter = await prisma.indexerDeadLetter.findUnique({
        where: { eventId: event.id },
      });
      expect(deadLetter?.error).toContain('unknown stream: 999');
      expect(await prisma.streamEvent.count({ where: { streamId: 999n } })).toBe(0);
    });
  });

  describe('cancel for an NGO that never registered', () => {
    const createdEvent = (onChainId: bigint, donor: string, ngo: string) =>
      makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.created), u64ScVal(onChainId)],
        xdr.ScVal.scvVec([
          addressScVal(donor),
          addressScVal(ngo),
          addressScVal(fakeAddress('T')),
          i128ScVal(1000n),
          i128ScVal(10n),
        ]),
      );

    it('keeps the placeholder NGO (empty name, unverified) when its stream is cancelled', async () => {
      const donor = fakeAddress('P');
      const ngo = fakeAddress('Q');
      await handleDonationVaultEvent(createdEvent(80n, donor, ngo));

      const before = await prisma.ngo.findUniqueOrThrow({ where: { ownerAddress: ngo } });
      expect(before.name).toBe('');
      expect(before.verified).toBe(false);

      const cancel = makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(80n)],
        xdr.ScVal.scvVec([i128ScVal(300n), i128ScVal(700n)]),
      );
      await handleDonationVaultEvent(cancel);

      const stream = await prisma.stream.findUniqueOrThrow({ where: { onChainId: 80n } });
      expect(stream.status).toBe('CANCELLED');
      expect(stream.ngoId).toBe(before.id);

      const after = await prisma.ngo.findUniqueOrThrow({ where: { ownerAddress: ngo } });
      expect(after.id).toBe(before.id);
      expect(after.name).toBe('');
      expect(after.verified).toBe(false);
      expect(await prisma.ngo.count()).toBe(1);

      expect(dispatchNotification).toHaveBeenCalledWith({
        type: 'stream_cancelled',
        eventId: cancel.id,
        streamId: '80',
        settledToNgo: '300',
        refundToDonor: '700',
      });
    });

    it('does not invent an NGO or donor when the cancelled stream is unknown', async () => {
      const event = makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(81n)],
        xdr.ScVal.scvVec([i128ScVal(300n), i128ScVal(700n)]),
      );

      await handleDonationVaultEvent(event);

      expect(await prisma.ngo.count()).toBe(0);
      expect(await prisma.donor.count()).toBe(0);
      expect(dispatchNotification).not.toHaveBeenCalled();
    });
  });

  describe('reduce', () => {
    it('lowers the balance by the refunded amount without touching withdrawn', async () => {
      await seedStream(90n, '1000', '200');

      await handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.reduce), u64ScVal(90n)], i128ScVal(300n)),
      );

      const stream = await prisma.stream.findUnique({ where: { onChainId: 90n } });
      expect(stream?.balance).toBe('700');
      expect(stream?.withdrawn).toBe('200');

      const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'reduce' } });
      expect(streamEvent?.payload).toMatchObject({ refunded: '300' });
    });

    it('clamps the balance to zero on replay, the same way a repeated withdraw does', async () => {
      await seedStream(91n, '500');
      const event = makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.reduce), u64ScVal(91n)],
        i128ScVal(500n),
      );

      await handleDonationVaultEvent(event);
      expect((await prisma.stream.findUnique({ where: { onChainId: 91n } }))?.balance).toBe('0');

      // Replaying the same event again subtracts a second time and clamps.
      await handleDonationVaultEvent(event);
      expect((await prisma.stream.findUnique({ where: { onChainId: 91n } }))?.balance).toBe('0');
    });

    it('dead-letters a reduce event for an unknown stream', async () => {
      await handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.reduce), u64ScVal(999n)], i128ScVal(100n)),
      );

      const deadLetter = await prisma.indexerDeadLetter.findFirst();
      expect(deadLetter?.error).toContain('unknown stream: 999');
    });

    it('ignores a reduce event for a cancelled stream', async () => {
      await seedStream(92n, '500');
      await handleDonationVaultEvent(
        makeEvent(
          [symbolScVal(DONATION_VAULT_TOPICS.cancel), u64ScVal(92n)],
          xdr.ScVal.scvVec([i128ScVal(0n), i128ScVal(500n)]),
        ),
      );

      await handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.reduce), u64ScVal(92n)], i128ScVal(50n)),
      );

      const stream = await prisma.stream.findUnique({ where: { onChainId: 92n } });
      expect(stream?.status).toBe('CANCELLED');
      expect(stream?.balance).toBe('0');
      expect(await prisma.streamEvent.count({ where: { type: 'reduce' } })).toBe(0);
    });
  });

  describe('drained', () => {
    it('zeroes balance and rate when a stream is drained', async () => {
      await seedStream(93n, '400');

      await handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.drained), u64ScVal(93n)], i128ScVal(0n)),
      );

      const stream = await prisma.stream.findUnique({ where: { onChainId: 93n } });
      expect(stream?.balance).toBe('0');
      expect(stream?.rate).toBe('0');

      const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'drained' } });
      expect(streamEvent).not.toBeNull();
    });

    it('is idempotent: a replayed drained event writes no second StreamEvent row', async () => {
      await seedStream(94n, '400');
      const event = makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.drained), u64ScVal(94n)],
        i128ScVal(0n),
      );

      await handleDonationVaultEvent(event);
      await handleDonationVaultEvent(event);

      const stream = await prisma.stream.findUnique({ where: { onChainId: 94n } });
      expect(stream?.balance).toBe('0');
      expect(stream?.rate).toBe('0');
      expect(await prisma.streamEvent.count({ where: { type: 'drained' } })).toBe(1);
    });

    it('dead-letters a drained event for an unknown stream', async () => {
      await handleDonationVaultEvent(
        makeEvent([symbolScVal(DONATION_VAULT_TOPICS.drained), u64ScVal(999n)], i128ScVal(0n)),
      );

      const deadLetter = await prisma.indexerDeadLetter.findFirst();
      expect(deadLetter?.error).toContain('unknown stream: 999');
    });
  });

  describe('transfer', () => {
    it('moves the stream to the new NGO, creating a placeholder row for it', async () => {
      await seedStream(95n, '400');
      const stream = await prisma.stream.findUniqueOrThrow({ where: { onChainId: 95n } });
      const oldNgo = await prisma.ngo.findUniqueOrThrow({ where: { id: stream.ngoId } });
      const newNgoAddress = fakeAddress('NEWNGO');

      const event = makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.transfer), u64ScVal(95n)],
        xdr.ScVal.scvVec([addressScVal(oldNgo.ownerAddress), addressScVal(newNgoAddress)]),
      );
      await handleDonationVaultEvent(event);

      const updated = await prisma.stream.findUniqueOrThrow({ where: { onChainId: 95n } });
      const newNgo = await prisma.ngo.findUniqueOrThrow({ where: { ownerAddress: newNgoAddress } });
      expect(updated.ngoId).toBe(newNgo.id);
      expect(newNgo.verified).toBe(false);
      expect(newNgo.name).toBe('');

      const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'transfer' } });
      expect(streamEvent?.payload).toMatchObject({
        fromNgo: oldNgo.ownerAddress,
        toNgo: newNgoAddress,
      });
    });

    it('is idempotent: a replayed transfer no-ops once the stream is already on the new NGO', async () => {
      await seedStream(96n, '400');
      const stream = await prisma.stream.findUniqueOrThrow({ where: { onChainId: 96n } });
      const oldNgo = await prisma.ngo.findUniqueOrThrow({ where: { id: stream.ngoId } });
      const newNgoAddress = fakeAddress('NEWNGO2');

      const event = makeEvent(
        [symbolScVal(DONATION_VAULT_TOPICS.transfer), u64ScVal(96n)],
        xdr.ScVal.scvVec([addressScVal(oldNgo.ownerAddress), addressScVal(newNgoAddress)]),
      );

      await handleDonationVaultEvent(event);
      // Replaying the same event: the stream is no longer on `oldNgo`, so this
      // must not move it again or write a second StreamEvent row.
      await handleDonationVaultEvent(event);

      const updated = await prisma.stream.findUniqueOrThrow({ where: { onChainId: 96n } });
      const newNgo = await prisma.ngo.findUniqueOrThrow({ where: { ownerAddress: newNgoAddress } });
      expect(updated.ngoId).toBe(newNgo.id);
      expect(await prisma.streamEvent.count({ where: { type: 'transfer' } })).toBe(1);
    });

    it('dead-letters a transfer event for an unknown stream', async () => {
      await handleDonationVaultEvent(
        makeEvent(
          [symbolScVal(DONATION_VAULT_TOPICS.transfer), u64ScVal(999n)],
          xdr.ScVal.scvVec([addressScVal(fakeAddress('X')), addressScVal(fakeAddress('Y'))]),
        ),
      );

      const deadLetter = await prisma.indexerDeadLetter.findFirst();
      expect(deadLetter?.error).toContain('unknown stream: 999');
    });
  });
});
