import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DEV_JWT_SECRET,
  DEFAULT_DEV_SEED_ENCRYPTION_KEY,
  parseEnvironment
} from './env.ts';

const PRODUCTION_ENV: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  HOST: '127.0.0.1',
  PORT: '4000',
  DATABASE_URL: 'postgresql://api_user:private_password@db.example.internal:5432/neuro_synapse',
  DATABASE_SSL: 'true',
  REDIS_URL: 'rediss://redis.example.internal:6380',
  JWT_SECRET: 'private-production-jwt-secret-'.repeat(3),
  SEED_ENCRYPTION_KEY: Buffer.alloc(32, 0x42).toString('base64'),
  CORS_ORIGIN: 'https://casino.example.com,https://admin.example.com',
  JURISDICTION_MODE: 'SOCIAL_GLOBAL'
};

describe('API environment configuration', () => {
  it('provides safe, reproducible local defaults', () => {
    const result = parseEnvironment({});

    expect(result.NODE_ENV).toBe('development');
    expect(result.HOST).toBe('127.0.0.1');
    expect(result.PORT).toBe(4_000);
    expect(result.DATABASE_URL).toContain('127.0.0.1:5432/neuro_synapse');
    expect(result.REDIS_URL).toContain('127.0.0.1:6379');
    expect(result.seedEncryptionKey).toHaveLength(32);
    expect(result.compliancePolicy.realMoneyEnabled).toBe(false);
    expect(result.corsOrigins).toEqual([
      'http://localhost:8081',
      'http://localhost:19006'
    ]);
  });

  it('coerces numeric values and canonicalizes duplicate origins', () => {
    const result = parseEnvironment({
      PORT: '4100',
      CORS_ORIGIN: 'http://localhost:8081/,http://localhost:8081'
    });

    expect(result.PORT).toBe(4_100);
    expect(result.corsOrigins).toEqual(['http://localhost:8081']);
  });

  it('rejects invalid ports and malformed database URLs', () => {
    expect(() => parseEnvironment({ PORT: '65536' })).toThrow(/Invalid API environment/);
    expect(() => parseEnvironment({
      DATABASE_URL: 'https://database.example.com'
    })).toThrow(/DATABASE_URL must use/);
  });

  it('requires a canonical 32-byte AES seed key', () => {
    expect(() => parseEnvironment({
      SEED_ENCRYPTION_KEY: Buffer.alloc(31, 0x42).toString('base64')
    })).toThrow(/exactly 32 bytes/);

    expect(() => parseEnvironment({
      SEED_ENCRYPTION_KEY: 'not-valid-base64'
    })).toThrow(/exactly 32 bytes/);

    expect(parseEnvironment({
      SEED_ENCRYPTION_KEY: Buffer.alloc(32, 0x24).toString('base64')
    }).seedEncryptionKey).toHaveLength(32);
  });

  it('rejects wildcard, credential-bearing and path-based CORS entries', () => {
    expect(() => parseEnvironment({ CORS_ORIGIN: '*' })).toThrow(/Wildcard CORS/);
    expect(() => parseEnvironment({
      CORS_ORIGIN: 'https://user:password@example.com'
    })).toThrow(/bare HTTP\(S\) origins/);
    expect(() => parseEnvironment({
      CORS_ORIGIN: 'https://example.com/admin'
    })).toThrow(/bare HTTP\(S\) origins/);
  });

  it('accepts a fully explicit production configuration with TLS and private keys', () => {
    const result = parseEnvironment(PRODUCTION_ENV);

    expect(result.isProduction).toBe(true);
    expect(result.databaseSsl).toBe(true);
    expect(result.corsOrigins).toEqual([
      'https://casino.example.com',
      'https://admin.example.com'
    ]);
    expect(result.seedEncryptionKey).toHaveLength(32);
  });

  it('rejects production configurations that rely on development defaults', () => {
    expect(() => parseEnvironment({ NODE_ENV: 'production' }))
      .toThrow(/DATABASE_URL must be explicitly configured/);

    expect(() => parseEnvironment({
      ...PRODUCTION_ENV,
      JWT_SECRET: DEFAULT_DEV_JWT_SECRET
    })).toThrow(/private JWT_SECRET/);

    expect(() => parseEnvironment({
      ...PRODUCTION_ENV,
      SEED_ENCRYPTION_KEY: DEFAULT_DEV_SEED_ENCRYPTION_KEY
    })).toThrow(/private, independently generated SEED_ENCRYPTION_KEY/);
  });

  it('rejects Redis URL query overrides and invalid database paths', () => {
    expect(() => parseEnvironment({
      REDIS_URL: 'rediss://redis.example.internal:6380/0?tls=false'
    })).toThrow(/query parameters/);

    expect(() => parseEnvironment({
      REDIS_URL: 'redis://127.0.0.1:6379/not-a-database'
    })).toThrow(/database path/);
  });

  it('requires PostgreSQL TLS, Redis TLS and HTTPS origins in production', () => {
    expect(() => parseEnvironment({
      ...PRODUCTION_ENV,
      DATABASE_SSL: 'false'
    })).toThrow(/verified TLS/);

    expect(() => parseEnvironment({
      ...PRODUCTION_ENV,
      REDIS_URL: 'redis://redis.example.internal:6379'
    })).toThrow(/rediss:\/\//);

    expect(() => parseEnvironment({
      ...PRODUCTION_ENV,
      CORS_ORIGIN: 'http://casino.example.com'
    })).toThrow(/CORS origins must use HTTPS/);
  });

  it('blocks real-money jurisdiction profiles until required integrations exist', () => {
    expect(() => parseEnvironment({
      JURISDICTION_MODE: 'UKGC_2026'
    })).toThrow(/API startup is blocked/);
  });
});
