import { describe, expect, it } from 'vitest';
import { isDecodeOrValidationError } from '../../src/indexer/worker.js';

describe('isDecodeOrValidationError (#658)', () => {
  it('returns true for TypeError, RangeError, and SyntaxError', () => {
    expect(isDecodeOrValidationError(new TypeError('bad type'))).toBe(true);
    expect(isDecodeOrValidationError(new RangeError('out of bounds'))).toBe(true);
    expect(isDecodeOrValidationError(new SyntaxError('unexpected token'))).toBe(true);
  });

  it('returns true when Error.name indicates validation, zod, or decode failure', () => {
    const valErr = new Error('invalid field');
    valErr.name = 'ValidationError';
    expect(isDecodeOrValidationError(valErr)).toBe(true);

    const zodErr = new Error('schema mismatch');
    zodErr.name = 'ZodError';
    expect(isDecodeOrValidationError(zodErr)).toBe(true);

    const decErr = new Error('bad payload');
    decErr.name = 'DecodeError';
    expect(isDecodeOrValidationError(decErr)).toBe(true);
  });

  it('returns false for transient operational errors', () => {
    const transientMessages = [
      'transient failure',
      'request timeout',
      'connection terminated',
      'connect ECONNREFUSED 127.0.0.1:5432',
      'database unavailable',
      'deadlock detected',
      'network unreachable',
      'read ECONNRESET',
      'socket hang up',
      'SERVICE_UNAVAILABLE',
    ];
    for (const msg of transientMessages) {
      expect(isDecodeOrValidationError(new Error(msg))).toBe(false);
    }
  });

  it('returns true for permanent event decode/validation error messages', () => {
    const permanentMessages = [
      'invalid scval tag',
      'malformed xdr buffer',
      'invalid strkey checksum',
      'failed to decode event',
      'validation failed for topic',
      'unknown stream id',
      'topics is not iterable',
      'malformed payload',
      "cannot read properties of undefined (reading '0')",
    ];
    for (const msg of permanentMessages) {
      expect(isDecodeOrValidationError(new Error(msg))).toBe(true);
    }
  });

  it('returns false for unrecognized Errors and non-Error values', () => {
    expect(isDecodeOrValidationError(new Error('unexpected internal state'))).toBe(false);
    expect(isDecodeOrValidationError(null)).toBe(false);
    expect(isDecodeOrValidationError('scval error')).toBe(false);
    expect(isDecodeOrValidationError({ message: 'malformed xdr' })).toBe(false);
  });
});


describe('isDecodeOrValidationError network failures', () => {
  it('treats a Node network failure as transient', () => {
    expect(isDecodeOrValidationError(new TypeError('fetch failed'))).toBe(false);
  });

  it('still treats other TypeErrors as permanent', () => {
    expect(isDecodeOrValidationError(new TypeError('invalid payload: shape mismatch'))).toBe(true);
  });

  it('keeps a TypeError that merely mentions a network term permanent', () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'networkPassphrase')");
    expect(isDecodeOrValidationError(err)).toBe(true);
  });

  it('keeps RangeError and SyntaxError permanent', () => {
    expect(isDecodeOrValidationError(new RangeError('out of range'))).toBe(true);
    expect(isDecodeOrValidationError(new SyntaxError('Unexpected token'))).toBe(true);
  });
});
