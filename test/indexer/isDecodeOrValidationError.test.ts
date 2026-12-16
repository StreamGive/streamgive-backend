import { describe, expect, it } from 'vitest';

import { isDecodeOrValidationError } from '../../src/indexer/worker.js';

describe('isDecodeOrValidationError', () => {
  it('treats a Node network failure as transient', () => {
    expect(isDecodeOrValidationError(new TypeError('fetch failed'))).toBe(false);
  });

  it('still treats other TypeErrors as permanent', () => {
    expect(isDecodeOrValidationError(new TypeError('invalid payload: shape mismatch'))).toBe(true);
  });
});
