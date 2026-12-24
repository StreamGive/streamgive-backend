import Fastify, { type FastifyInstance } from 'fastify';

import { parseConfig } from './config.js';
import { envInt } from './config/env.js';
import { registerLogRetention } from './maintenance/logRetention.js';
import { registerCompression } from './plugins/compression.js';
import { healthRoutesPlugin } from './plugins/healthRoutes.js';
import { metricsRoutePlugin } from './plugins/metricsRoute.js';
import { openApiPlugin } from './plugins/openapi.js';
import { requestMetricsPlugin } from './plugins/requestMetrics.js';
import { serverLifecyclePlugin } from './plugins/serverLifecycle.js';
import { serverSecurityPlugin } from './plugins/serverSecurity.js';
import { versionRoutePlugin } from './plugins/versionRoute.js';
import { registerRequestIdHeader, requestIdOptions } from './requestId.js';
import { adminAuditLogRoutes } from './routes/adminAuditLogs.js';
import { adminOverviewRoutes } from './routes/adminOverview.js';
import { adminStreamCompareRoutes } from './routes/adminStreamCompare.js';
import { adminWebhookDeliveryRoutes } from './routes/adminWebhookDeliveries.js';
import { deadLetterRoutes } from './routes/deadLetters.js';
import { donorEmailAlertRoutes } from './routes/donorEmailAlerts.js';
import { donorRoutes } from './routes/donors.js';
import { impactRoutes } from './routes/impact.js';
import { indexerStatusRoutes } from './routes/indexerStatus.js';
import { ngoApplicationRoutes } from './routes/ngoApplications.js';
import { ngoRoutes } from './routes/ngos.js';
import { ngoAdminRoutes } from './routes/ngosAdmin.js';
import { ngoOwnerRoutes } from './routes/ngosOwner.js';
import { notificationEndpointRoutes } from './routes/notificationEndpoints.js';
import { notificationLogRoutes } from './routes/notificationLogs.js';
import { streamRoutes } from './routes/streams.js';
import { tokenRoutes } from './routes/tokens.js';

export type TrustProxySetting =
  boolean | string | string[] | ((address: string, hop: number) => boolean);

export interface BuildServerOptions {
  trustProxy?: TrustProxySetting;
}

export { withTimeout } from './plugins/healthRoutes.js';

const SENSITIVE_LOG_REDACT_PATHS = [
  'password',
  'secret',
  'token',
  'apiKey',
  'api_key',
  'authorization',
  '*.password',
  '*.secret',
  '*.token',
  '*.apiKey',
  '*.api_key',
  '*.authorization',
  'req.headers.authorization',
  'req.headers["x-api-key"]',
];

const V1_ROUTE_PLUGINS = [
  ngoRoutes,
  ngoAdminRoutes,
  ngoOwnerRoutes,
  donorRoutes,
  donorEmailAlertRoutes,
  streamRoutes,
  tokenRoutes,
  impactRoutes,
  ngoApplicationRoutes,
  indexerStatusRoutes,
  deadLetterRoutes,
  notificationEndpointRoutes,
  notificationLogRoutes,
  adminAuditLogRoutes,
  adminOverviewRoutes,
  adminStreamCompareRoutes,
  adminWebhookDeliveryRoutes,
] as const;

/**
 * Parses the TRUST_PROXY environment variable into a Fastify trustProxy setting.
 *
 * Behind a reverse proxy, Fastify's `socket.remoteAddress` is the proxy IP unless
 * `trustProxy` is configured. Defaults to `true` when omitted or blank.
 */
export function parseTrustProxy(value: string | undefined): TrustProxySetting {
  if (value === undefined) {
    return true;
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    return true;
  }

  const lower = trimmed.toLowerCase();
  if (lower === 'true') {
    return true;
  }
  if (lower === 'false') {
    return false;
  }

  if (/^[+-]?\d+$/.test(trimmed)) {
    const hops = envInt(trimmed, 'TRUST_PROXY', {
      min: -Number.MAX_SAFE_INTEGER,
      max: Number.MAX_SAFE_INTEGER,
    });
    if (hops === undefined) {
      return true;
    }
    if (hops <= 0) {
      return false;
    }
    return (_address: string, hop: number) => hop < hops;
  }

  if (trimmed.includes(',')) {
    const entries = trimmed
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    return entries.length > 0 ? entries : true;
  }

  return trimmed;
}

export function buildServer(options?: BuildServerOptions): FastifyInstance {
  const cfg = parseConfig(process.env);
  const usePrettyLogs = !['production', 'test'].includes(process.env.NODE_ENV ?? '');
  const trustProxySetting =
    options?.trustProxy !== undefined ? options.trustProxy : parseTrustProxy(cfg.TRUST_PROXY);

  const app = Fastify({
    ...requestIdOptions,
    bodyLimit: cfg.BODY_LIMIT_BYTES,
    logger: {
      level: cfg.LOG_LEVEL,
      redact: {
        paths: SENSITIVE_LOG_REDACT_PATHS,
        censor: '[REDACTED]',
      },
      ...(usePrettyLogs
        ? {
            transport: {
              target: 'pino-pretty',
              options: {
                translateTime: 'SYS:standard',
                ignore: 'pid,hostname',
              },
            },
          }
        : {}),
    },
    trustProxy: trustProxySetting,
  });

  registerRequestIdHeader(app);

  // Core infrastructure & observability plugins
  app.register(registerCompression);
  app.register(serverLifecyclePlugin, { bodyLimit: cfg.BODY_LIMIT_BYTES });
  app.register(serverSecurityPlugin, {
    allowedOrigins: cfg.CORS_ORIGINS,
    rateLimitMax: cfg.RATE_LIMIT_MAX,
    rateLimitWindow: cfg.RATE_LIMIT_WINDOW,
    maintenanceMode: cfg.MAINTENANCE_MODE,
  });
  app.register(requestMetricsPlugin, {
    slowRequestThresholdMs: cfg.SLOW_REQUEST_THRESHOLD_MS,
  });
  app.register(metricsRoutePlugin);
  app.register(openApiPlugin);
  app.register(healthRoutesPlugin, {
    healthCheckTimeoutMs: cfg.HEALTH_CHECK_TIMEOUT_MS,
    indexerLagThreshold: cfg.INDEXER_LAG_THRESHOLD,
  });
  app.register(versionRoutePlugin);

  // Versioned domain API routes
  for (const routePlugin of V1_ROUTE_PLUGINS) {
    app.register(routePlugin, { prefix: '/v1' });
  }

  registerLogRetention(app);

  return app;
}
