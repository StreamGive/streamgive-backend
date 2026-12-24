import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleDonationVaultEvent } from '../../src/indexer/handlers/donationVault.js';
import { handleNgoRegistryEvent } from '../../src/indexer/handlers/ngoRegistry.js';
import { resetWarnedTopicsForTests } from '../../src/indexer/topics.js';
import { logger } from '../../src/logger.js';
import { renderMetrics } from '../../src/metrics.js';
import { addressScVal, makeEvent, symbolScVal } from '../helpers/events.js';

const OWNER = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';

function ignoredTotal(topic: string): number {
  const match = renderMetrics().match(
    new RegExp(`^streamgive_indexer_events_ignored_total\\{topic="${topic}"\\} (\\d+)$`, 'm'),
  );
  return Number(match?.[1] ?? 0);
}

describe('unhandled event topics', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetWarnedTopicsForTests();
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it('warns once per unknown donation vault topic and counts every event', async () => {
    const event = makeEvent([symbolScVal('brand_new')], symbolScVal('x'));
    const before = ignoredTotal('brand_new');

    await handleDonationVaultEvent(event);
    await handleDonationVaultEvent(event);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { contract: 'donation_vault', topic: 'brand_new' },
      expect.stringContaining('unknown topic'),
    );
    expect(ignoredTotal('brand_new')).toBe(before + 2);
  });

  it('warns once per unknown ngo registry topic and counts every event', async () => {
    const event = makeEvent([symbolScVal('mystery'), addressScVal(OWNER)], symbolScVal('x'));
    const before = ignoredTotal('mystery');

    await handleNgoRegistryEvent(event);
    await handleNgoRegistryEvent(event);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { contract: 'ngo_registry', topic: 'mystery' },
      expect.stringContaining('unknown topic'),
    );
    expect(ignoredTotal('mystery')).toBe(before + 2);
  });

  it('warns separately for the same topic on different contracts', async () => {
    await handleDonationVaultEvent(makeEvent([symbolScVal('shared')], symbolScVal('x')));
    await handleNgoRegistryEvent(
      makeEvent([symbolScVal('shared'), addressScVal(OWNER)], symbolScVal('x')),
    );

    expect(warn).toHaveBeenCalledTimes(2);
  });
});
