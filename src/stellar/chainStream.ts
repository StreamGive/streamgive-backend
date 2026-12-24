import { nativeToScVal } from '@stellar/stellar-sdk';

import { callContract } from './rpc.js';

/** A stream as the donation-vault contract reports it, in the same terms the database stores. */
export interface StreamSnapshot {
  donor: string;
  ngo: string;
  token: string;
  rate: string;
  balance: string;
  withdrawn: string;
  status: string;
}

export const STREAM_SNAPSHOT_FIELDS = [
  'donor',
  'ngo',
  'token',
  'rate',
  'balance',
  'withdrawn',
  'status',
] as const satisfies ReadonlyArray<keyof StreamSnapshot>;

function text(value: unknown, field: string): string {
  if (typeof value === 'string' && value !== '') return value;
  if (typeof value === 'bigint' || typeof value === 'number') return value.toString();
  throw new TypeError(`chain stream has no usable "${field}"`);
}

/** Unit enum variants decode to `['Active']`, `{ Active: ... }` or a bare string, depending on the contract. */
function statusName(value: unknown): string {
  const name = Array.isArray(value)
    ? value[0]
    : typeof value === 'object' && value !== null
      ? Object.keys(value)[0]
      : value;
  return text(name, 'status').toUpperCase();
}

/** Maps the decoded return value of `get_stream` onto a {@link StreamSnapshot}. */
export function toStreamSnapshot(raw: unknown): StreamSnapshot {
  if (typeof raw !== 'object' || raw === null) {
    throw new TypeError('chain stream is not an object');
  }
  const stream = raw as Record<string, unknown>;
  return {
    donor: text(stream.donor, 'donor'),
    ngo: text(stream.ngo, 'ngo'),
    token: text(stream.token, 'token'),
    rate: text(stream.rate, 'rate'),
    balance: text(stream.balance, 'balance'),
    withdrawn: text(stream.withdrawn, 'withdrawn'),
    status: statusName(stream.status),
  };
}

/** Reads one stream from the donation-vault contract with a read-only `get_stream` call. */
export async function readChainStream(
  contractId: string,
  onChainId: bigint,
): Promise<StreamSnapshot> {
  const raw = await callContract<unknown>(contractId, 'get_stream', [
    nativeToScVal(onChainId, { type: 'u64' }),
  ]);
  return toStreamSnapshot(raw);
}
