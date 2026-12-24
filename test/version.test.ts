import { afterEach, describe, expect, it } from 'vitest';

import packageJson from '../package.json' with { type: 'json' };
import { getBuildVersionInfo } from '../src/version.js';

describe('getBuildVersionInfo', () => {
  const origGitCommit = process.env.GIT_COMMIT;
  const origRenderCommit = process.env.RENDER_GIT_COMMIT;
  const origBuildTime = process.env.BUILD_TIME;

  afterEach(() => {
    if (origGitCommit === undefined) delete process.env.GIT_COMMIT;
    else process.env.GIT_COMMIT = origGitCommit;
    if (origRenderCommit === undefined) delete process.env.RENDER_GIT_COMMIT;
    else process.env.RENDER_GIT_COMMIT = origRenderCommit;
    if (origBuildTime === undefined) delete process.env.BUILD_TIME;
    else process.env.BUILD_TIME = origBuildTime;
  });

  it('returns fallback metadata when build environment variables are unset', () => {
    const info = getBuildVersionInfo({});

    expect(info).toEqual({
      version: packageJson.version,
      commit: 'unknown',
      buildTime: null,
    });
  });

  it('returns trimmed GIT_COMMIT and BUILD_TIME when set', () => {
    const info = getBuildVersionInfo({
      GIT_COMMIT: '  abc1234  ',
      BUILD_TIME: '  2026-12-18T00:00:00Z  ',
    });

    expect(info).toEqual({
      version: packageJson.version,
      commit: 'abc1234',
      buildTime: '2026-12-18T00:00:00Z',
    });
  });

  it('falls back to RENDER_GIT_COMMIT when GIT_COMMIT is unset', () => {
    const info = getBuildVersionInfo({
      RENDER_GIT_COMMIT: 'render-sha-999',
      BUILD_TIME: '2026-12-18T00:00:00Z',
    });

    expect(info).toEqual({
      version: packageJson.version,
      commit: 'render-sha-999',
      buildTime: '2026-12-18T00:00:00Z',
    });
  });

  it('prefers GIT_COMMIT over RENDER_GIT_COMMIT when both are provided', () => {
    const info = getBuildVersionInfo({
      GIT_COMMIT: 'primary-sha',
      RENDER_GIT_COMMIT: 'fallback-sha',
    });

    expect(info.commit).toBe('primary-sha');
  });

  it('treats whitespace-only values as unset', () => {
    const info = getBuildVersionInfo({
      GIT_COMMIT: '   ',
      BUILD_TIME: '   ',
    });

    expect(info).toEqual({
      version: packageJson.version,
      commit: 'unknown',
      buildTime: null,
    });
  });

  it('reads from process.env by default when called without arguments', () => {
    process.env.GIT_COMMIT = 'env-commit-sha';
    process.env.BUILD_TIME = '2026-12-18T01:00:00Z';

    expect(getBuildVersionInfo()).toEqual({
      version: packageJson.version,
      commit: 'env-commit-sha',
      buildTime: '2026-12-18T01:00:00Z',
    });
  });
});
