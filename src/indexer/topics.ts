/** Canonical Soroban event topic names emitted by the ngo-registry contract. */
export const NGO_REGISTRY_TOPICS = {
  REGISTER: 'register',
  APPROVED: 'approved',
  RENEWED: 'renewed',
  REVOKED: 'revoked',
  METADATA: 'metadata',
  CATSET: 'catset',
  CNTRYCODE: 'cntrycode',
} as const;

/** Canonical Soroban event topic names emitted by the donation-vault contract. */
export const DONATION_VAULT_TOPICS = {
  CREATED: 'created',
  WITHDRAW: 'withdraw',
  CANCEL: 'cancel',
  PAUSE: 'pause',
  PAUSED: 'paused',
  RESUME: 'resume',
  RESUMED: 'resumed',
  TOPUP: 'topup',
  RATEMOD: 'ratemod',
} as const;
