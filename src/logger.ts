import pino, { type LoggerOptions } from 'pino';

const VALID_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

const isDevelopment = process.env.NODE_ENV === 'development';
const requestedLevel = process.env.LOG_LEVEL?.trim().toLowerCase();

const level =
  requestedLevel && VALID_LEVELS.has(requestedLevel)
    ? requestedLevel
    : isDevelopment
      ? 'debug'
      : 'info';

const transport: LoggerOptions['transport'] = isDevelopment
  ? {
      target: 'pino-pretty',
      options: {
        translateTime: 'SYS:standard',
        ignore: 'pid,hostname',
      },
    }
  : undefined;

const options: LoggerOptions = {
  level,
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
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
      'headers.authorization',
      'headers["x-api-key"]',
    ],
    censor: '[REDACTED]',
  },
  ...(transport ? { transport } : {}),
};

export const logger = pino(options);
