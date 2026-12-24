import { describe, expect, it } from 'vitest';
import { MAX_TIMESERIES_DAYS, resolveTimeseriesRange } from '../../src/routes/impact.js';

describe('resolveTimeseriesRange', () => {
  const fixedNow = new Date('2026-06-30T12:00:00Z');

  it('defaults to the last 30 days ending today (UTC) when from and to are omitted', () => {
    expect(resolveTimeseriesRange({}, fixedNow)).toEqual({
      from: '2026-06-01',
      to: '2026-06-30',
    });
  });

  it('derives a 30-day inclusive window forward when only from is provided', () => {
    expect(resolveTimeseriesRange({ from: '2026-01-01' }, fixedNow)).toEqual({
      from: '2026-01-01',
      to: '2026-01-30',
    });
  });

  it('derives a 30-day inclusive window backward when only to is provided', () => {
    expect(resolveTimeseriesRange({ to: '2026-03-31' }, fixedNow)).toEqual({
      from: '2026-03-02',
      to: '2026-03-31',
    });
  });

  it('accepts a single-day range and an exact MAX_TIMESERIES_DAYS range', () => {
    expect(resolveTimeseriesRange({ from: '2026-05-10', to: '2026-05-10' }, fixedNow)).toEqual({
      from: '2026-05-10',
      to: '2026-05-10',
    });

    // 2026-01-01 through 2026-03-31 in non-leap year 2026 is 31 + 28 + 31 = 90 days.
    expect(MAX_TIMESERIES_DAYS).toBe(90);
    expect(resolveTimeseriesRange({ from: '2026-01-01', to: '2026-03-31' }, fixedNow)).toEqual({
      from: '2026-01-01',
      to: '2026-03-31',
    });
  });

  it('returns invalid_range when from is after to', () => {
    expect(resolveTimeseriesRange({ from: '2026-05-15', to: '2026-05-10' }, fixedNow)).toEqual({
      error: 'invalid_range',
    });
  });

  it('returns range_too_large when the inclusive span exceeds MAX_TIMESERIES_DAYS', () => {
    // 2026-01-01 through 2026-04-01 is 91 days.
    expect(resolveTimeseriesRange({ from: '2026-01-01', to: '2026-04-01' }, fixedNow)).toEqual({
      error: 'range_too_large',
    });
  });
});
