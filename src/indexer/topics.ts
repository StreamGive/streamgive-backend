import { logger } from '../logger.js';
import { recordIndexerEventIgnored } from '../metrics.js';

export type WatchedContractName = 'ngo_registry' | 'donation_vault';

export const NGO_REGISTRY_TOPICS = {
  register: 'register',
  renamed: 'renamed',
  approved: 'approved',
  renewed: 'renewed',
  revoked: 'revoked',
  removed: 'removed',
  rejected: 'rejected',
  metadata: 'metadata',
  catset: 'catset',
  cntrycode: 'cntrycode',
} as const;

// Every topic each contract publishes. When the contract gains an event, add
// it here: test/indexer/topicCoverage.test.ts fails until the topic is either
// handled or listed in the explicit ignore list below.
export const PUBLISHED_TOPICS: Record<WatchedContractName, readonly string[]> = {
  ngo_registry: [
    'register',
    'renamed',
    'approved',
    'renewed',
    'revoked',
    'removed',
    'rejected',
    'metadata',
    'catset',
    'cntrycode',
  ],
  donation_vault: [
    'created',
    'withdraw',
    'cancel',
    'pause',
    'paused',
    'resume',
    'resumed',
    'topup',
    'ratemod',
  ],
};

export const HANDLED_TOPICS: Record<WatchedContractName, readonly string[]> = {
  ngo_registry: Object.values(NGO_REGISTRY_TOPICS),
  donation_vault: ['created', 'withdraw', 'cancel', 'pause', 'paused', 'resume', 'resumed'],
};

// Topics we know about and deliberately do not index. These are counted but
// never warned about.
export const IGNORED_TOPICS: Record<WatchedContractName, readonly string[]> = {
  ngo_registry: [],
  donation_vault: ['topup', 'ratemod'],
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
