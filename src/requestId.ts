import { randomUUID } from 'node:crypto';

import type { FastifyInstance, FastifyServerOptions } from 'fastify';

// Keep caller-provided IDs bounded and safe for logs and HTTP response headers.
const VALID_REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;
const REQUEST_ID_HOOK_REGISTERED = Symbol('fastify.requestIdHeader.registered');

export function sanitizeRequestId(rawId: unknown): string {
  if (typeof rawId === 'string') {
    const trimmed = rawId.trim();
    if (VALID_REQUEST_ID.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}

// Fastify binds `request.id` to each request's child logger. Sanitize incoming
// `x-request-id` values during ID generation so logs and response headers share
// the exact same validated correlation identifier.
export const requestIdOptions = {
  requestIdHeader: 'x-request-id',
  genReqId: (req) => {
    const headerValue = req.headers['x-request-id'];
    const candidate = Array.isArray(headerValue) ? headerValue[0] : headerValue;
    return sanitizeRequestId(candidate);
  },
} satisfies Pick<FastifyServerOptions, 'requestIdHeader' | 'genReqId'>;

export function registerRequestIdHeader(app: FastifyInstance): void {
  const guardedApp = app as FastifyInstance & { [REQUEST_ID_HOOK_REGISTERED]?: boolean };
  if (guardedApp[REQUEST_ID_HOOK_REGISTERED]) {
    return;
  }
  guardedApp[REQUEST_ID_HOOK_REGISTERED] = true;

  app.addHook('onRequest', async (request, reply) => {
    const validatedId = sanitizeRequestId(request.id);
    if (request.id !== validatedId) {
      request.id = validatedId;
    }
    reply.header('x-request-id', request.id);
  });
}
