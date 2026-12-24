import { describe, expect, it } from 'vitest';
import { committedTotalsByToken } from '../../src/routes/tokenTotals.js';

describe('committedTotalsByToken', () => {
  it('returns an empty array when given no streams', () => {
    expect(committedTotalsByToken([])).toEqual([]);
  });

  it('aggregates active, paused, and cancelled streams per token sorted by address', () => {
    const result = committedTotalsByToken([
      { tokenAddress: 'CTOKEN_B', balance: '300', withdrawn: '200', status: 'ACTIVE' },
      { tokenAddress: 'CTOKEN_A', balance: '500', withdrawn: '100', status: 'PAUSED' },
      { tokenAddress: 'CTOKEN_B', balance: '999', withdrawn: '50', status: 'CANCELLED' },
      { tokenAddress: 'CTOKEN_A', balance: '400', withdrawn: '0', status: 'ACTIVE' },
    ]);

    expect(result).toEqual([
      { tokenAddress: 'CTOKEN_A', amount: '1000' },
      { tokenAddress: 'CTOKEN_B', amount: '550' },
    ]);
  });

  it('preserves full bigint precision above Number.MAX_SAFE_INTEGER', () => {
    const result = committedTotalsByToken([
      {
        tokenAddress: 'CTOKEN_BIG',
        balance: '9007199254740993',
        withdrawn: '9007199254740995',
        status: 'ACTIVE',
      },
      {
        tokenAddress: 'CTOKEN_BIG',
        balance: '100',
        withdrawn: '2',
        status: 'CANCELLED',
      },
    ]);

    expect(result).toEqual([
      {
        tokenAddress: 'CTOKEN_BIG',
        amount: '18014398509481990',
      },
    ]);
  });
});
