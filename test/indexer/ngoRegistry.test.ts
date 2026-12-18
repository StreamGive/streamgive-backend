import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/notifications/service.js', () => ({ dispatchNotification: vi.fn() }));

import { prisma } from '../../src/db.js';
import { handleNgoRegistryEvent } from '../../src/indexer/handlers/ngoRegistry.js';
import { dispatchNotification } from '../../src/notifications/service.js';
import { fakeAddress, resetDb } from '../helpers/db.js';
import { nativeToScVal } from '@stellar/stellar-sdk';

import { addressScVal, makeEvent, stringScVal, symbolScVal } from '../helpers/events.js';

describe('handleNgoRegistryEvent', () => {
  afterEach(async () => {
    vi.mocked(dispatchNotification).mockClear();
    await resetDb();
  });

  it('creates an unverified NGO on a register event', async () => {
    const owner = fakeAddress('A');

    await handleNgoRegistryEvent(
      makeEvent([symbolScVal('register'), addressScVal(owner)], stringScVal('Red Cross')),
    );

    const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.name).toBe('Red Cross');
    expect(ngo?.verified).toBe(false);

    // A StreamEvent row must be written atomically with the ngo upsert.
    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'register' } });
    expect(streamEvent).not.toBeNull();
    expect(streamEvent?.streamId).toBeNull();
    expect(streamEvent?.ledger).toBe(100);
    expect(streamEvent?.payload).toMatchObject({ ownerAddress: owner, name: 'Red Cross' });
  });

  it('dispatches an ngo_registered notification on a register event', async () => {
    const owner = fakeAddress('E');
    const event = makeEvent([symbolScVal('register'), addressScVal(owner)], stringScVal('Oxfam'));

    await handleNgoRegistryEvent(event);

    const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo).not.toBeNull();
    expect(dispatchNotification).toHaveBeenCalledTimes(1);
    expect(dispatchNotification).toHaveBeenCalledWith({
      type: 'ngo_registered',
      ownerAddress: owner,
      ngoId: ngo?.id,
      eventId: event.id,
    });
  });

  it('marks an existing NGO verified on an approved event', async () => {
    const owner = fakeAddress('B');
    await prisma.ngo.create({ data: { ownerAddress: owner, name: 'Doctors Without Borders' } });

    await handleNgoRegistryEvent(
      makeEvent([symbolScVal('approved'), addressScVal(owner)], stringScVal('')),
    );

    const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.verified).toBe(true);

    // A StreamEvent row must be written atomically with the ngo update.
    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'approved' } });
    expect(streamEvent).not.toBeNull();
    expect(streamEvent?.streamId).toBeNull();
    expect(streamEvent?.payload).toMatchObject({ ownerAddress: owner });
  });

  it('records when an NGO was verified and clears it on revoke', async () => {
    const owner = fakeAddress('V');
    await prisma.ngo.create({ data: { ownerAddress: owner, name: 'Water Aid' } });
    const ledgerClosedAt = '2026-11-01T12:00:00.000Z';

    await handleNgoRegistryEvent(
      makeEvent([symbolScVal('approved'), addressScVal(owner)], stringScVal(''), {
        ledgerClosedAt,
      }),
    );
    let ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.verifiedAt?.toISOString()).toBe(ledgerClosedAt);

    await handleNgoRegistryEvent(
      makeEvent([symbolScVal('revoked'), addressScVal(owner)], stringScVal('')),
    );
    ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.verifiedAt).toBeNull();
  });

  it('is a no-op for an approved event with no matching NGO', async () => {
    const owner = fakeAddress('C');

    // Should not throw even though no NGO row exists for this address —
    // updateMany (not update) is exactly for this case.
    await expect(
      handleNgoRegistryEvent(
        makeEvent([symbolScVal('approved'), addressScVal(owner)], stringScVal('')),
      ),
    ).resolves.not.toThrow();

    const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo).toBeNull();

    // A StreamEvent is still written even when no NGO row was found —
    // the event happened on-chain regardless.
    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'approved' } });
    expect(streamEvent).not.toBeNull();
    expect(streamEvent?.payload).toMatchObject({ ownerAddress: owner });
  });

  it('marks a verified NGO unverified on a revoked event following approval', async () => {
    const owner = fakeAddress('D');
    await prisma.ngo.create({ data: { ownerAddress: owner, name: 'UNICEF' } });

    await handleNgoRegistryEvent(
      makeEvent([symbolScVal('approved'), addressScVal(owner)], stringScVal('')),
    );
    let ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.verified).toBe(true);

    const txHash = '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';
    const event = makeEvent([symbolScVal('revoked'), addressScVal(owner)], stringScVal(''), {
      txHash,
    });
    await handleNgoRegistryEvent(event);
    ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.verified).toBe(false);

    // A StreamEvent row must be written atomically with the ngo update.
    const streamEvent = await prisma.streamEvent.findFirst({ where: { type: 'revoked' } });
    expect(streamEvent).not.toBeNull();
    expect(streamEvent?.streamId).toBeNull();
    expect(streamEvent?.ledger).toBe(100);
    expect(streamEvent?.txHash).toBe(txHash);
    expect(streamEvent?.payload).toMatchObject({ ownerAddress: owner });
  });

  it('dispatches ngo_approved notification for approved event', async () => {
    const owner = fakeAddress('F');
    await prisma.ngo.create({ data: { ownerAddress: owner, name: 'Save the Whales' } });

    const event = makeEvent([symbolScVal('approved'), addressScVal(owner)], stringScVal(''));
    await handleNgoRegistryEvent(event);

    const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.verified).toBe(true);

    expect(dispatchNotification).toHaveBeenCalledWith({
      type: 'ngo_approved',
      ownerAddress: owner,
      ngoId: ngo!.id,
      eventId: event.id,
    });
  });

  it('dispatches ngo_revoked notification for revoked event', async () => {
    const owner = fakeAddress('G');
    await prisma.ngo.create({ data: { ownerAddress: owner, name: 'Green Earth', verified: true } });

    const event = makeEvent([symbolScVal('revoked'), addressScVal(owner)], stringScVal(''));
    await handleNgoRegistryEvent(event);

    const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
    expect(ngo?.verified).toBe(false);

    expect(dispatchNotification).toHaveBeenCalledWith({
      type: 'ngo_revoked',
      ownerAddress: owner,
      ngoId: ngo!.id,
      eventId: event.id,
    });
  });

  describe('profile events', () => {
    const categoriesScVal = (names: string[]) =>
      nativeToScVal(names.map((name) => nativeToScVal(name, { type: 'symbol' })));

    it('stores the metadata URI, categories and country code', async () => {
      const owner = fakeAddress('H');
      await prisma.ngo.create({ data: { ownerAddress: owner, name: 'Clean Water' } });

      await handleNgoRegistryEvent(
        makeEvent(
          [symbolScVal('metadata'), addressScVal(owner)],
          stringScVal('ipfs://bafy-clean-water'),
        ),
      );
      await handleNgoRegistryEvent(
        makeEvent(
          [symbolScVal('catset'), addressScVal(owner)],
          categoriesScVal(['water', 'health', 'water']),
        ),
      );
      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('cntrycode'), addressScVal(owner)], stringScVal('ng')),
      );

      const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
      expect(ngo?.metadataUri).toBe('ipfs://bafy-clean-water');
      expect(ngo?.categories).toEqual(['water', 'health']);
      expect(ngo?.countryCode).toBe('NG');
      // The profile events must not touch the registry state.
      expect(ngo?.name).toBe('Clean Water');
      expect(ngo?.verified).toBe(false);

      const events = await prisma.streamEvent.findMany({
        where: { type: { in: ['metadata', 'catset', 'cntrycode'] } },
        orderBy: { createdAt: 'asc' },
      });
      expect(events.map((event) => event.type)).toEqual(['metadata', 'catset', 'cntrycode']);
      expect(events[2].payload).toMatchObject({ ownerAddress: owner, countryCode: 'NG' });
      expect(events[2].streamId).toBeNull();
    });

    it('replaces a stored value and clears it when the event is empty', async () => {
      const owner = fakeAddress('I');
      await prisma.ngo.create({
        data: {
          ownerAddress: owner,
          name: 'Books For All',
          metadataUri: 'ipfs://old',
          categories: ['education'],
          countryCode: 'GH',
        },
      });

      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('metadata'), addressScVal(owner)], stringScVal('ipfs://new')),
      );
      let ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
      expect(ngo?.metadataUri).toBe('ipfs://new');

      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('metadata'), addressScVal(owner)], stringScVal('')),
      );
      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('catset'), addressScVal(owner)], categoriesScVal([])),
      );
      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('cntrycode'), addressScVal(owner)], stringScVal('')),
      );

      ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
      expect(ngo?.metadataUri).toBeNull();
      expect(ngo?.categories).toBeNull();
      expect(ngo?.countryCode).toBeNull();
    });

    it('rejects a payload of the wrong shape without changing the NGO', async () => {
      const owner = fakeAddress('J');
      await prisma.ngo.create({
        data: { ownerAddress: owner, name: 'Shelter Now', countryCode: 'KE' },
      });

      await expect(
        handleNgoRegistryEvent(
          makeEvent([symbolScVal('cntrycode'), addressScVal(owner)], stringScVal('Kenya')),
        ),
      ).rejects.toThrow('two letters');
      await expect(
        handleNgoRegistryEvent(
          makeEvent([symbolScVal('catset'), addressScVal(owner)], stringScVal('health')),
        ),
      ).rejects.toThrow('list');
      await expect(
        handleNgoRegistryEvent(
          makeEvent([symbolScVal('metadata'), addressScVal(owner)], nativeToScVal(7)),
        ),
      ).rejects.toThrow('string');

      const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
      expect(ngo?.countryCode).toBe('KE');
      expect(await prisma.streamEvent.count()).toBe(0);
    });

    it('is a no-op for an NGO that has not registered yet', async () => {
      const owner = fakeAddress('K');

      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('cntrycode'), addressScVal(owner)], stringScVal('US')),
      );

      expect(await prisma.ngo.findUnique({ where: { ownerAddress: owner } })).toBeNull();
      expect(await prisma.streamEvent.count({ where: { type: 'cntrycode' } })).toBe(1);
    });
  });

  describe('removed', () => {
    it('resets a registered NGO back to unregistered state', async () => {
      const owner = fakeAddress('R');
      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('register'), addressScVal(owner)], stringScVal('Removed NGO')),
      );
      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('approved'), addressScVal(owner)], nativeToScVal(null)),
      );

      await handleNgoRegistryEvent(
        makeEvent([symbolScVal('removed'), addressScVal(owner)], nativeToScVal(null)),
      );

      const ngo = await prisma.ngo.findUnique({ where: { ownerAddress: owner } });
      expect(ngo?.name).toBe('');
      expect(ngo?.verified).toBe(false);
      expect(ngo?.verifiedAt).toBeNull();
      expect(ngo?.verifiedUntil).toBeNull();
      expect(await prisma.streamEvent.count({ where: { type: 'removed' } })).toBe(1);
    });
  });
});
