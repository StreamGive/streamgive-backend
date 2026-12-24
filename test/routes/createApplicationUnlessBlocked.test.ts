import { afterEach, describe, expect, it } from 'vitest';

import { prisma } from '../../src/db.js';
import { createApplicationUnlessBlocked } from '../../src/routes/ngoApplications/shared.js';
import { fakeAddress, resetDb } from '../helpers/db.js';

const ownerAddress = fakeAddress('A');

function applicationData(name = 'Test NGO') {
  return { ownerAddress, name, description: 'A test NGO description.', contactEmail: 'a@b.org' };
}

function seed(status: 'PENDING' | 'APPROVED' | 'REJECTED') {
  return prisma.ngoApplication.create({ data: { ...applicationData('Existing NGO'), status } });
}

describe('createApplicationUnlessBlocked', () => {
  afterEach(async () => {
    await resetDb();
  });

  it('creates a PENDING application when the address has none', async () => {
    const result = await createApplicationUnlessBlocked(applicationData());

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.application.status).toBe('PENDING');
    expect(result.application.ownerAddress).toBe(ownerAddress);
    expect(await prisma.ngoApplication.count({ where: { ownerAddress } })).toBe(1);
  });

  it('is blocked by a pending application and creates nothing', async () => {
    await seed('PENDING');

    const result = await createApplicationUnlessBlocked(applicationData());

    expect(result).toEqual({ ok: false, status: 'PENDING' });
    expect(await prisma.ngoApplication.count({ where: { ownerAddress } })).toBe(1);
  });

  it('is blocked by an approved application and creates nothing', async () => {
    await seed('APPROVED');

    const result = await createApplicationUnlessBlocked(applicationData());

    expect(result).toEqual({ ok: false, status: 'APPROVED' });
    expect(await prisma.ngoApplication.count({ where: { ownerAddress } })).toBe(1);
  });

  it('allows a new application after a rejected one', async () => {
    await seed('REJECTED');

    const result = await createApplicationUnlessBlocked(applicationData('Second try'));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.application.status).toBe('PENDING');
    expect(await prisma.ngoApplication.count({ where: { ownerAddress } })).toBe(2);
  });

  it("is not blocked by another address's application", async () => {
    await prisma.ngoApplication.create({
      data: { ...applicationData(), ownerAddress: fakeAddress('B'), status: 'PENDING' },
    });

    const result = await createApplicationUnlessBlocked(applicationData());

    expect(result.ok).toBe(true);
  });
});
