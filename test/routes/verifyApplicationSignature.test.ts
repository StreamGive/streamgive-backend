import { Keypair } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

import { sep53Hash } from '../../src/middleware/adminAuth.js';
import {
  applicationChallengeMessage,
  verifyApplicationSignature,
} from '../../src/routes/ngoApplications/shared.js';

describe('verifyApplicationSignature', () => {
  const keypair = Keypair.random();
  const message = applicationChallengeMessage(
    keypair.publicKey(),
    '11111111-1111-4111-8111-111111111111',
    new Date('2026-12-18T00:00:00.000Z'),
  );

  it('accepts a valid base64 or hex SEP-53 signature from the matching keypair', () => {
    const rawSig = keypair.sign(sep53Hash(message));
    const base64Sig = Buffer.from(rawSig).toString('base64');
    const hexSig = Buffer.from(rawSig).toString('hex');

    expect(verifyApplicationSignature(keypair.publicKey(), message, base64Sig)).toBe(true);
    expect(verifyApplicationSignature(keypair.publicKey(), message, hexSig)).toBe(true);
  });

  it('rejects a valid signature produced by another key', () => {
    const otherKeypair = Keypair.random();
    const otherSig = Buffer.from(otherKeypair.sign(sep53Hash(message))).toString('base64');

    expect(verifyApplicationSignature(keypair.publicKey(), message, otherSig)).toBe(false);
  });

  it('rejects a signature for a different message', () => {
    const sig = Buffer.from(keypair.sign(sep53Hash(message))).toString('base64');

    expect(verifyApplicationSignature(keypair.publicKey(), `${message}\nextra`, sig)).toBe(false);
  });

  it('rejects malformed addresses and malformed signatures', () => {
    const validSig = Buffer.from(keypair.sign(sep53Hash(message))).toString('base64');

    expect(verifyApplicationSignature('', message, validSig)).toBe(false);
    expect(verifyApplicationSignature('not-a-stellar-key', message, validSig)).toBe(false);
    expect(verifyApplicationSignature(keypair.secret(), message, validSig)).toBe(false);
    expect(verifyApplicationSignature('G' + 'A'.repeat(55), message, validSig)).toBe(false);

    expect(verifyApplicationSignature(keypair.publicKey(), message, '')).toBe(false);
    expect(verifyApplicationSignature(keypair.publicKey(), message, 'not-valid-sig!')).toBe(false);
    expect(
      verifyApplicationSignature(
        keypair.publicKey(),
        message,
        Buffer.alloc(32, 1).toString('base64'),
      ),
    ).toBe(false);
    expect(
      verifyApplicationSignature(keypair.publicKey(), message, Buffer.alloc(65, 1).toString('hex')),
    ).toBe(false);
  });
});
