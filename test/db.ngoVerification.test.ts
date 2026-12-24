import { afterEach, describe, expect, it } from 'vitest';

import { getNgoVerificationRecords, prisma, setNgoVerified } from '../src/db.js';
import { fakeAddress, resetDb } from './helpers/db.js';

describe('getNgoVerificationRecords and setNgoVerified', () => {
  afterEach(async () => {
    await resetDb();
  });

  it('reads seeded NGO verification records and persists flag updates', async () => {
    const first = await prisma.ngo.create({
      data: {
        ownerAddress: fakeAddress('A'),
        name: 'Alpha Aid',
        verified: false,
      },
    });
    const second = await prisma.ngo.create({
      data: {
        ownerAddress: fakeAddress('B'),
        name: 'Beta Relief',
        verified: true,
      },
    });

    const initialRecords = await getNgoVerificationRecords();
    expect(initialRecords).toHaveLength(2);
    expect(initialRecords).toEqual(
      expect.arrayContaining([
        { id: first.id, ownerAddress: first.ownerAddress, verified: false },
        { id: second.id, ownerAddress: second.ownerAddress, verified: true },
      ]),
    );

    await setNgoVerified(first.id, true);

    const updatedRecords = await getNgoVerificationRecords();
    expect(updatedRecords).toEqual(
      expect.arrayContaining([
        { id: first.id, ownerAddress: first.ownerAddress, verified: true },
        { id: second.id, ownerAddress: second.ownerAddress, verified: true },
      ]),
    );
  });
});
