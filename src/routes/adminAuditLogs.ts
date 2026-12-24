import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { prisma } from '../db.js';
import { requireAdminSignature } from '../middleware/adminAuth.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_OFFSET = 50_000;
const STELLAR_ACCOUNT_PATTERN = /^G[A-Z2-7]{55}$/;

const querySchema = z.object({
  adminAddress: z.string().regex(STELLAR_ACCOUNT_PATTERN).optional(),
  action: z.string().trim().min(1).max(100).optional(),
  targetId: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).max(MAX_OFFSET).default(0),
});

type AuditLogQuery = z.infer<typeof querySchema>;

function buildAuditLogWhere({ adminAddress, action, targetId }: AuditLogQuery) {
  return {
    ...(adminAddress !== undefined ? { adminAddress } : {}),
    ...(action !== undefined ? { action } : {}),
    ...(targetId !== undefined ? { targetId } : {}),
  };
}

export async function adminAuditLogRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/admin/audit-logs',
    {
      preHandler: requireAdminSignature,
      schema: {
        tags: ['Admin'],
        summary: 'List admin audit log entries',
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            adminAddress: { type: 'string', pattern: '^G[A-Z2-7]{55}$' },
            action: { type: 'string', minLength: 1, maxLength: 100 },
            targetId: { type: 'string', minLength: 1, maxLength: 200 },
            limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, default: DEFAULT_LIMIT },
            offset: { type: 'integer', minimum: 0, maximum: MAX_OFFSET, default: 0 },
          },
        },
        response: {
          200: { type: 'object', additionalProperties: true },
          400: { type: 'object', additionalProperties: true },
          401: { type: 'object', additionalProperties: true },
          503: { type: 'object', additionalProperties: true },
        },
      },
    },
    async (request, reply) => {
      const parsed = querySchema.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({
          code: 'VALIDATION_ERROR',
          error: 'Invalid query parameters',
          details: parsed.error.flatten(),
        });
      }

      const { limit, offset } = parsed.data;
      const where = buildAuditLogWhere(parsed.data);

      const [entries, total] = await Promise.all([
        prisma.adminAuditLog.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit,
          skip: offset,
        }),
        prisma.adminAuditLog.count({ where }),
      ]);

      return {
        entries,
        total,
        limit,
        offset,
        hasMore: offset + entries.length < total,
      };
    },
  );
}
