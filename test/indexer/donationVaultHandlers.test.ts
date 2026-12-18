import { describe, expect, it } from 'vitest';
import { nativeToScVal } from '@stellar/stellar-sdk';

import { DONATION_VAULT_HANDLERS, handleDonationVaultEvent } from '../../src/indexer/handlers/donationVault.js';
import type { ContractEvent } from '../../src/indexer/worker.js';

describe('DONATION_VAULT_HANDLERS', () => {
  it('exposes handlers for every supported donation-vault topic', () => {
    expect(Object.keys(DONATION_VAULT_HANDLERS).sort()).toEqual([
      'cancel',
      'created',
      'pause',
      'paused',
      'ratemod',
      'resume',
      'resumed',
      'topup',
      'withdraw',
    ]);
  });

  it('ignores unknown and Object.prototype topics', async () => {
    for (const topic of ['unknown_topic', 'toString']) {
      const event = {
        id: 'evt-1',
        ledger: 1,
        ledgerClosedAt: new Date().toISOString(),
        txHash: 'tx-1',
        topic: [nativeToScVal(topic, { type: 'symbol' })],
        value: nativeToScVal(null),
      } as unknown as ContractEvent;
      await expect(handleDonationVaultEvent(event)).resolves.toBeUndefined();
    }
  });
});
