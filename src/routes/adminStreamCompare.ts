import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { prisma } from '../db.js';
import { DONATION_VAULT_CONTRACT_ID } from '../indexer/contracts.js';
import { logger } from '../logger.js';
import { requireAdminSignature } from '../middleware/adminAuth.js';
import {
  readChainStream,
  STREAM_SNAPSHOT_FIELDS,
  type StreamSnapshot,
} from '../stellar/chainStream.js';

const MAX_U64 = 18_446_744_073_709_551_615n;

const paramsSchema = z.object({
  onChainId: z
    .string()
    .refine((value) => /^(0|[1-9]\d{0,19})$/.test(value) && BigInt(value) <= MAX_U64),
});

export interface StreamDifference {
  field: keyof StreamSnapshot;
  database: string | null;
  chain: string | null;
}

/** The fields on which two versions of a stream disagree; a missing version differs on every field. */
export function diffStreams(
  database: StreamSnapshot | null,
  chain: StreamSnapshot | null,
): StreamDifference[] {
  return STREAM_SNAPSHOT_FIELDS.flatMap((field) => {
    const stored = database?.[field] ?? null;
    const onChain = chain?.[field] ?? null;
    return stored === onChain ? [] : [{ field, database: stored, chain: onChain }];
  });
}

export async function adminStreamCompareRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Reads a stream from the donation-vault contract and compares it with the
   * indexed row, to tell whether the database or the indexer is at fault.
   * @route GET /v1/admin/streams/:onChainId/compare
   * @param onChainId Stream id assigned by the contract
   * @auth Admin signature required via `x-admin-address`, `x-admin-timestamp`, and `x-admin-signature`.
   * @returns 200 `{ onChainId, matches, database, chain, differences }` where `differences` lists `{ field, database, chain }` for each field that differs; 400 invalid id; 404 when neither the database nor the chain has the stream; 502 when the chain cannot be read; 503 when the contract is not configured.
   */
  app.get(
    '/admin/streams/:onChainId/compare',
    {
      preHandler: requireAdminSignature,
      schema: {
        tags: ['Admin'],
        summary: 'Compare a stream with the chain',
        description:
          'Reads the stream from the donation-vault contract and returns it next to the indexed version, with the fields that differ.',
        params: {
          type: 'object',
          properties: { onChainId: { type: 'string', pattern: '^(0|[1-9][0-9]{0,19})$' } },
          required: ['onChainId'],
        },
        response: {
          200: { type: 'object', additionalProperties: true },
          400: { type: 'object', additionalProperties: true },
          401: { type: 'object', additionalProperties: true },
          404: { type: 'object', additionalProperties: true },
          502: { type: 'object', additionalProperties: true },
          503: { type: 'object', additionalProperties: true },
        },
      },
    },
    async (request, reply) => {
      const parsedParams = paramsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return reply
          .code(400)
          .send({ error: 'invalid_request', details: parsedParams.error.flatten() });
      }
      if (DONATION_VAULT_CONTRACT_ID === '') {
        return reply.code(503).send({ error: 'contract_not_configured' });
      }

      const { onChainId } = parsedParams.data;

      const row = await prisma.stream.findUnique({
        where: { onChainId: BigInt(onChainId) },
        select: {
          rate: true,
          balance: true,
          withdrawn: true,
          status: true,
          tokenAddress: true,
          donor: { select: { address: true } },
          ngo: { select: { ownerAddress: true } },
        },
      });
      const database: StreamSnapshot | null = row && {
        donor: row.donor.address,
        ngo: row.ngo.ownerAddress,
        token: row.tokenAddress,
        rate: row.rate,
        balance: row.balance,
        withdrawn: row.withdrawn,
        status: row.status,
      };

      let chain: StreamSnapshot | null;
      try {
        chain = await readChainStream(DONATION_VAULT_CONTRACT_ID, BigInt(onChainId));
      } catch (error) {
        // The simulation fails the same way for an unknown id and for an RPC outage,
        // so a failed read with no stored row is reported as an unknown stream.
        if (!database) return reply.code(404).send({ error: 'not_found' });
        logger.warn({ err: error, onChainId }, 'could not read stream from the chain');
        return reply.code(502).send({ error: 'chain_unavailable' });
      }

      const differences = diffStreams(database, chain);
      return { onChainId, matches: differences.length === 0, database, chain, differences };
    },
  );
}
