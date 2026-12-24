import { logger } from '../logger.js';
import { recordIndexerEventIgnored } from '../metrics.js';

export type WatchedContractName = 'ngo_registry' | 'donation_vault';

export const NGO_REGISTRY_TOPICS = {
  register: 'register',
  unregist: 'unregist',
  renamed: 'renamed',
  approved: 'approved',
  renewed: 'renewed',
  revoked: 'revoked',
  metadata: 'metadata',
  catset: 'catset',
  cntrycode: 'cntrycode',
} as const;

export const DONATION_VAULT_TOPICS = {
  created: 'created',
  memoset: 'memoset',
  withdraw: 'withdraw',
  cancel: 'cancel',
  rescue: 'rescue',
  pause: 'pause',
  paused: 'paused',
  resume: 'resume',
  resumed: 'resumed',
  topup: 'topup',
  ratemod: 'ratemod',
  reduce: 'reduce',
  drained: 'drained',
  transfer: 'transfer',
} as const;

// Every topic each contract publishes. When the contract gains an event, add
// it here: test/indexer/topicCoverage.test.ts fails until the topic is either
// handled or listed in the explicit ignore list below.
export const PUBLISHED_TOPICS: Record<WatchedContractName, readonly string[]> = {
  ngo_registry: [
    'register',
    'unregist',
    'renamed',
    'approved',
    'renewed',
    'revoked',
    'metadata',
    'catset',
    'cntrycode',
    'ownaccpt',
    'removed',
    'rejected',
  ],
  donation_vault: [
    'created',
    'memoset',
    'withdraw',
    'cancel',
    'rescue',
    'pause',
    'paused',
    'resume',
    'resumed',
    'topup',
    'ratemod',
    'reduce',
    'drained',
    'transfer',
  ],
};

export const HANDLED_TOPICS: Record<WatchedContractName, readonly string[]> = {
  ngo_registry: [
    'register',
    'unregist',
    'renamed',
    'approved',
    'renewed',
    'revoked',
    'metadata',
    'catset',
    'cntrycode',
    'ownaccpt',
    'removed',
    'rejected',
  ],
  donation_vault: [
    'created',
    'memoset',
    'withdraw',
    'cancel',
    'rescue',
    'pause',
    'paused',
    'resume',
    'resumed',
    'topup',
    'ratemod',
    'reduce',
    'drained',
    'transfer',
  ],
};

// Topics we know about and deliberately do not index. These are counted but
// never warned about.
export const IGNORED_TOPICS: Record<WatchedContractName, readonly string[]> = {
  ngo_registry: [],
  donation_vault: [],
};

const warnedTopics = new Set<string>();

/**
 * Records an event whose topic a handler did not act on. Every such event is
 * counted by topic; a topic that is not on the explicit ignore list also logs
 * one warning per contract and topic for the life of the process.
 */
export function reportUnhandledTopic(contract: WatchedContractName, topic: string): void {
  recordIndexerEventIgnored(topic);

  if (IGNORED_TOPICS[contract].includes(topic)) return;

  const key = `${contract}\u0000${topic}`;
  if (warnedTopics.has(key)) return;
  warnedTopics.add(key);
  logger.warn({ contract, topic }, 'indexer: ignoring event with an unknown topic');
}

/** Clears the warn-once memory so tests can start from a clean slate. */
export function resetWarnedTopicsForTests(): void {
  warnedTopics.clear();
}
