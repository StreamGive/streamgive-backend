import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configuredAdminAddresses } from '../../src/middleware/adminAuth.js';

const originalAdminAddress = process.env.ADMIN_ADDRESS;
const originalAdminAddresses = process.env.ADMIN_ADDRESSES;

function restore(name: 'ADMIN_ADDRESS' | 'ADMIN_ADDRESSES', value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

describe('configuredAdminAddresses', () => {
  beforeEach(() => {
    delete process.env.ADMIN_ADDRESS;
    delete process.env.ADMIN_ADDRESSES;
  });

  afterEach(() => {
    restore('ADMIN_ADDRESS', originalAdminAddress);
    restore('ADMIN_ADDRESSES', originalAdminAddresses);
  });

  it('returns an empty list when nothing is configured', () => {
    expect(configuredAdminAddresses()).toEqual([]);
  });

  it('reads a single address from ADMIN_ADDRESS', () => {
    process.env.ADMIN_ADDRESS = 'GADMIN1';

    expect(configuredAdminAddresses()).toEqual(['GADMIN1']);
  });

  it('reads a single address from ADMIN_ADDRESSES', () => {
    process.env.ADMIN_ADDRESSES = 'GADMIN1';

    expect(configuredAdminAddresses()).toEqual(['GADMIN1']);
  });

  it('reads several comma-separated addresses', () => {
    process.env.ADMIN_ADDRESSES = 'GADMIN1,GADMIN2,GADMIN3';

    expect(configuredAdminAddresses()).toEqual(['GADMIN1', 'GADMIN2', 'GADMIN3']);
  });

  it('trims spaces around each address', () => {
    process.env.ADMIN_ADDRESS = '  GADMIN1 ';
    process.env.ADMIN_ADDRESSES = ' GADMIN2 ,\tGADMIN3\n';

    expect(configuredAdminAddresses()).toEqual(['GADMIN1', 'GADMIN2', 'GADMIN3']);
  });

  it('removes duplicates within and across both variables', () => {
    process.env.ADMIN_ADDRESS = 'GADMIN1';
    process.env.ADMIN_ADDRESSES = 'GADMIN1, GADMIN2,GADMIN2 ,GADMIN1';

    expect(configuredAdminAddresses()).toEqual(['GADMIN1', 'GADMIN2']);
  });

  it('drops empty and whitespace-only entries', () => {
    process.env.ADMIN_ADDRESS = '   ';
    process.env.ADMIN_ADDRESSES = ',GADMIN1,, ,GADMIN2,';

    expect(configuredAdminAddresses()).toEqual(['GADMIN1', 'GADMIN2']);
  });

  it('returns an empty list when the only entries are invalid', () => {
    process.env.ADMIN_ADDRESS = '';
    process.env.ADMIN_ADDRESSES = ' , ,';

    expect(configuredAdminAddresses()).toEqual([]);
  });
});
