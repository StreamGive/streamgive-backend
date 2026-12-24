import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryRawMock = vi.hoisted(() => vi.fn());

vi.mock('../../src/db.js', () => ({
  prisma: {
    $queryRaw: queryRawMock,
  },
}));

import { getPlatformTotalSum } from '../../src/services/impactService.js';

describe('getPlatformTotalSum', () => {
  beforeEach(() => {
    queryRawMock.mockReset();
  });

  it('returns "0" when the streams table is empty (null SUM)', async () => {
    queryRawMock.mockResolvedValueOnce([{ total: null }]);
    await expect(getPlatformTotalSum()).resolves.toBe('0');

    queryRawMock.mockResolvedValueOnce([]);
    await expect(getPlatformTotalSum()).resolves.toBe('0');
  });

  it('preserves exact string precision for amounts larger than a 64-bit integer', async () => {
    const hugeTotal = '999999999999999999999999999999123456789';
    queryRawMock.mockResolvedValueOnce([{ total: hugeTotal }]);

    const result = await getPlatformTotalSum();
    expect(result).toBe(hugeTotal);
  });
});
