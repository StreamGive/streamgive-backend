import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { prisma } from '../db.js';
import { requireAdminSignature } from '../middleware/adminAuth.js';
import { redactUrls } from './notificationLogs.js';

const WEBHOOK_CHANNEL_PREFIX = 'webhook:';

/**
 * Query schema for GET /v1/admin/webhook-deliveries:
 * - limit: 1 to 100 items per page (default: 100)
 * - cursor: optional UUID pointing to the last item of the previous page
 * - status: optional delivery status filter
 * - endpoint: optional notification endpoint UUID
 */
const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  cursor: z.string().uuid().optional(),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED']).optional(),
  endpoint: z.string().uuid().optional(),
});

// Explicit field list: the snapshotted `url`, `secret`, previous secret and
// `payload` columns must never reach this route, so a column added to
// webhook_deliveries later has to be reviewed before it can show up here.
const deliverySelect = {
  id: true,
  eventId: true,
  eventType: true,
  channel: true,
  status: true,
  attempts: true,
  maxAttempts: true,
  nextAttemptAt: true,
  lastError: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

type DeliveryRow = {
  id: string;
  eventId: string | null;
  eventType: string;
  channel: string;
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** Public shape of a delivery: the endpoint is named by id, never by URL, and error text has URLs removed. */
function publicDelivery({ channel, lastError, ...rest }: DeliveryRow) {
  return {
    ...rest,
    endpointId: channel.startsWith(WEBHOOK_CHANNEL_PREFIX)
      ? channel.slice(WEBHOOK_CHANNEL_PREFIX.length)
      : null,
    lastError: redactUrls(lastError),
  };
}

export async function adminWebhookDeliveryRoutes(app: FastifyInstance): Promise<void> {
  /**
   * Lists webhook deliveries with their retry state, newest first.
   * @route GET /v1/admin/webhook-deliveries
   * @query limit, cursor, status, endpoint
   * @auth Admin signature required via `x-admin-address`, `x-admin-timestamp`, and `x-admin-signature`.
   * @returns 200 `{ deliveries: WebhookDelivery[], total: number, hasMore: boolean, nextCursor: string | null }`, without URLs, payloads or secrets; 400 `{ error: "invalid_request", details }`.
   */
  app.get(
    '/admin/webhook-deliveries',
    {
      preHandler: requireAdminSignature,
      schema: {
        tags: ['Admin'],
        summary: 'List webhook deliveries',
        description:
          'Returns paginated webhook deliveries filtered by status and notification endpoint. Webhook URLs, payloads and secrets are never included.',
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'integer', minimum: 1, maximum: 100, default: 100 },
            cursor: { type: 'string', format: 'uuid' },
            status: { type: 'string', enum: ['PENDING', 'SUCCEEDED', 'FAILED'] },
            endpoint: { type: 'string', format: 'uuid' },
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
      const parsedQuery = querySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        return reply
          .code(400)
          .send({ error: 'invalid_request', details: parsedQuery.error.flatten() });
      }

      const { limit, cursor, status, endpoint } = parsedQuery.data;
      const where = {
        ...(status === undefined ? {} : { status }),
        ...(endpoint === undefined ? {} : { channel: `${WEBHOOK_CHANNEL_PREFIX}${endpoint}` }),
      };

      // An unknown cursor is an empty page, not a Prisma record-not-found error.
      const cursorRow = cursor
        ? await prisma.webhookDelivery.findUnique({
            where: { id: cursor },
            select: { id: true, createdAt: true },
          })
        : null;

      if (cursor && !cursorRow) {
        return {
          deliveries: [],
          total: await prisma.webhookDelivery.count({ where }),
          hasMore: false,
          nextCursor: null,
        };
      }

      const [total, rows] = await Promise.all([
        prisma.webhookDelivery.count({ where }),
        prisma.webhookDelivery.findMany({
          where: cursorRow
            ? {
                ...where,
                OR: [
                  { createdAt: { lt: cursorRow.createdAt } },
                  { createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
                ],
              }
            : where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limit + 1,
          select: deliverySelect,
        }),
      ]);

      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;

      return {
        deliveries: page.map(publicDelivery),
        total,
        hasMore,
        nextCursor: hasMore ? page[page.length - 1].id : null,
      };
    },
  );
}
