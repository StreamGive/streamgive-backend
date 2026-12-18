import { describe, expect, it } from 'vitest';

import { DONATION_VAULT_TOPICS, NGO_REGISTRY_TOPICS } from '../../src/indexer/topics.js';

describe('indexer event topics', () => {
  it('defines canonical ngo-registry and donation-vault topic constants', () => {
    expect(Object.values(NGO_REGISTRY_TOPICS)).toEqual([
      'register',
      'approved',
      'renewed',
      'revoked',
      'metadata',
      'catset',
      'cntrycode',
    ]);
    expect(Object.values(DONATION_VAULT_TOPICS)).toEqual([
      'created',
      'withdraw',
      'cancel',
      'pause',
      'paused',
      'resume',
      'resumed',
      'topup',
      'ratemod',
    ]);
  });
});
