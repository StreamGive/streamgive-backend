import { describe, expect, it } from 'vitest';

import {
  HANDLED_TOPICS,
  IGNORED_TOPICS,
  PUBLISHED_TOPICS,
  type WatchedContractName,
} from '../../src/indexer/topics.js';

const contracts = Object.keys(PUBLISHED_TOPICS) as WatchedContractName[];

describe('contract event topic coverage', () => {
  it.each(contracts)('%s: every published topic is handled or explicitly ignored', (contract) => {
    const accountedFor = new Set([...HANDLED_TOPICS[contract], ...IGNORED_TOPICS[contract]]);
    const missing = PUBLISHED_TOPICS[contract].filter((topic) => !accountedFor.has(topic));

    expect(missing).toEqual([]);
  });

  it.each(contracts)('%s: no topic is both handled and ignored', (contract) => {
    const overlap = HANDLED_TOPICS[contract].filter((topic) =>
      IGNORED_TOPICS[contract].includes(topic),
    );

    expect(overlap).toEqual([]);
  });

  it.each(contracts)('%s: handled and ignored topics are all published', (contract) => {
    const published = new Set(PUBLISHED_TOPICS[contract]);
    const stale = [...HANDLED_TOPICS[contract], ...IGNORED_TOPICS[contract]].filter(
      (topic) => !published.has(topic),
    );

    expect(stale).toEqual([]);
  });
});
