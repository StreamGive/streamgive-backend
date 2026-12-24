import { afterEach, describe, expect, it, vi } from 'vitest';
import { createScriptLogger } from '../../src/scripts/logger.js';

describe('createScriptLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formats info, warn, and error messages in plain mode by default', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const logger = createScriptLogger();

    logger.info('started');
    logger.warn('retrying', { attempt: 2 });
    logger.error('failed', { code: 'E_TIMEOUT' });

    expect(logSpy).toHaveBeenNthCalledWith(1, 'started');
    expect(logSpy).toHaveBeenNthCalledWith(2, '[WARN] retrying {"attempt":2}');
    expect(logSpy).toHaveBeenNthCalledWith(3, '[ERROR] failed {"code":"E_TIMEOUT"}');
  });

  it('emits structured JSON lines in json mode', () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const logger = createScriptLogger({ json: true });

    logger.info('exported', { count: 4 });
    logger.warn('skipped');
    logger.error('aborted', { reason: 'bad input' });

    expect(JSON.parse(logSpy.mock.calls[0][0] as string)).toEqual({
      level: 'info',
      message: 'exported',
      count: 4,
    });
    expect(JSON.parse(logSpy.mock.calls[1][0] as string)).toEqual({
      level: 'warn',
      message: 'skipped',
    });
    expect(JSON.parse(logSpy.mock.calls[2][0] as string)).toEqual({
      level: 'error',
      message: 'aborted',
      reason: 'bad input',
    });
  });
});
