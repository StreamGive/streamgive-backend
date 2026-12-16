import { describe, expect, it } from 'vitest';

import { isDecodeOrValidationError } from '../../src/indexer/worker.js';

describe('isDecodeOrValidationError', () => {
  it('treats a Node network failure as transient', () => {
    expect(isDecodeOrValidationError(new TypeError('fetch failed'))).toBe(false);
  });

  it('still treats other TypeErrors as permanent', () => {
    expect(isDecodeOrValidationError(new TypeError('invalid payload: shape mismatch'))).toBe(true);
  });

  it('treats a network TypeError with a different wording as transient', () => {
    expect(
      isDecodeOrValidationError(new TypeError('NetworkError when attempting to fetch resource')),
    ).toBe(false);
  });

  it('keeps RangeError and SyntaxError permanent', () => {
    expect(isDecodeOrValidationError(new RangeError('out of range'))).toBe(true);
    expect(isDecodeOrValidationError(new SyntaxError('Unexpected token'))).toBe(true);
  });
});
