import { describe, expect, it } from 'vitest';

import { isDecodeOrValidationError } from '../../src/indexer/worker.js';

describe('isDecodeOrValidationError', () => {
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
