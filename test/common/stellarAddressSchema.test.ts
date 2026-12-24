import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { stellarAddressSchema } from '../../src/common/validation/stellar-address.validator.js';

describe('stellarAddressSchema', () => {
  it('accepts a valid public key', () => {
    const address = Keypair.random().publicKey();

    expect(stellarAddressSchema.safeParse(address).success).toBe(true);
  });

  it('rejects a public key with a wrong checksum', () => {
    const address = Keypair.random().publicKey();
    // Change the last character so the checksum no longer matches.
    const corrupted = address.slice(0, -1) + (address.endsWith('A') ? 'B' : 'A');

    const result = stellarAddressSchema.safeParse(corrupted);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toBe('Invalid Stellar public key or bad checksum');
    }
  });

  it('rejects a secret key', () => {
    const secret = Keypair.random().secret();

    expect(stellarAddressSchema.safeParse(secret).success).toBe(false);
  });

  it('rejects an empty string as required', () => {
    const result = stellarAddressSchema.safeParse('');

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toBe('Stellar address is required');
    }
  });

  it('rejects random text', () => {
    expect(stellarAddressSchema.safeParse('not-a-stellar-address').success).toBe(false);
  });
});
