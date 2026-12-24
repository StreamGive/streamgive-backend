import { describe, expect, it } from 'vitest';

import { getPublicNgoName } from '../../src/routes/ngoName.js';

describe('getPublicNgoName', () => {
  it('prefers trimmed displayName over name when an override is set', () => {
    expect(
      getPublicNgoName({
        name: 'Legal NGO Name',
        displayName: '  Public Display Name  ',
      }),
    ).toBe('Public Display Name');
  });

  it('falls back to trimmed name when displayName is absent, null, or blank', () => {
    expect(getPublicNgoName({ name: '  StreamGive Relief  ' })).toBe('StreamGive Relief');
    expect(getPublicNgoName({ name: 'StreamGive Relief', displayName: null })).toBe(
      'StreamGive Relief',
    );
    expect(getPublicNgoName({ name: 'StreamGive Relief', displayName: '' })).toBe(
      'StreamGive Relief',
    );
    expect(getPublicNgoName({ name: 'StreamGive Relief', displayName: '   ' })).toBe(
      'StreamGive Relief',
    );
  });

  it('returns null when both displayName and name are empty or whitespace-only', () => {
    expect(getPublicNgoName({ name: '', displayName: '' })).toBeNull();
    expect(getPublicNgoName({ name: '   ', displayName: '   ' })).toBeNull();
    expect(getPublicNgoName({ name: '', displayName: null })).toBeNull();
  });

  it('returns null when the NGO object or both fields are null or undefined', () => {
    expect(getPublicNgoName(null)).toBeNull();
    expect(getPublicNgoName(undefined)).toBeNull();
    expect(getPublicNgoName({})).toBeNull();
    expect(getPublicNgoName({ name: null, displayName: null })).toBeNull();
  });
});
