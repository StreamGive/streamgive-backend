import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDatabaseUrl } from '../src/db.js';

describe('getDatabaseUrl', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    delete process.env.DATABASE_URL;
    delete process.env.NODE_ENV;
  });

  afterEach(() => {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }

    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it('returns DATABASE_URL when set', () => {
    process.env.DATABASE_URL = 'postgresql://user:pass@db.example.com:5432/custom';
    process.env.NODE_ENV = 'production';
    expect(getDatabaseUrl()).toBe('postgresql://user:pass@db.example.com:5432/custom');
  });

  it('falls back to the local default URL when DATABASE_URL is missing outside production', () => {
    process.env.NODE_ENV = 'development';
    expect(getDatabaseUrl()).toBe('postgresql://streamgive:streamgive@localhost:5432/streamgive');
  });

  it('throws when DATABASE_URL is missing in production', () => {
    process.env.NODE_ENV = 'production';
    expect(() => getDatabaseUrl()).toThrow(
      'FATAL: DATABASE_URL environment variable is required in production but was not provided.',
    );
  });
});
