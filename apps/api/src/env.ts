import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import {
  getCompliancePolicy,
  JurisdictionSchema
} from '@neuro/shared';
import { z } from 'zod';

const sourceDirectory = dirname(fileURLToPath(import.meta.url));

// Resolve paths from this module, not process.cwd(): pnpm, tsx and Drizzle
// invoke the API from different working directories. Process env always wins.
loadDotenv({ path: resolve(sourceDirectory, '../.env') });
loadDotenv({ path: resolve(sourceDirectory, '../../../.env') });

export const DEFAULT_DEV_JWT_SECRET =
  'neuro-synapse-local-development-jwt-secret-2026-not-for-production';
export const DEFAULT_DEV_SEED_ENCRYPTION_KEY =
  'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=';

const DEFAULT_DATABASE_URL =
  'postgresql://neuro:neuro_dev_password@127.0.0.1:5432/neuro_synapse';
const DEFAULT_REDIS_URL =
  'redis://:neuro_dev_redis_password@127.0.0.1:6379';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),

  // Loopback is the safe default. Set HOST=0.0.0.0 explicitly when a phone
  // or another machine must reach the API over the local network.
  HOST: z.string().trim().min(1).default('127.0.0.1'),

  DATABASE_URL: z.string().url().default(DEFAULT_DATABASE_URL),
  DATABASE_SSL: z.enum(['true', 'false']).default('false'),
  REDIS_URL: z.string().url().default(DEFAULT_REDIS_URL),

  JWT_SECRET: z.string().min(32).default(DEFAULT_DEV_JWT_SECRET),
  SEED_ENCRYPTION_KEY: z.string().min(1).default(DEFAULT_DEV_SEED_ENCRYPTION_KEY),
  METRICS_TOKEN: z.string().min(32).optional(),

  CORS_ORIGIN: z.string().default('http://localhost:8081,http://localhost:19006'),
  JURISDICTION_MODE: JurisdictionSchema.default('SOCIAL_GLOBAL'),

  INITIAL_VIRTUAL_CHIPS: z.coerce.number().int().min(0).max(10_000_000).default(100_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info')
});

export type ParsedEnvironment = z.infer<typeof EnvSchema>;

function parseCorsOrigins(value: string): readonly string[] {
  const values = value.split(',').map((entry) => entry.trim()).filter(Boolean);
  if (values.length === 0) {
    throw new Error('CORS_ORIGIN must contain at least one explicit HTTP(S) origin.');
  }

  const origins = values.map((entry) => {
    if (entry === '*') {
      throw new Error('Wildcard CORS is forbidden.');
    }

    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new Error('CORS_ORIGIN contains an invalid URL origin.');
    }

    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.pathname !== '/' ||
      parsed.search.length > 0 ||
      parsed.hash.length > 0
    ) {
      throw new Error('CORS_ORIGIN values must be bare HTTP(S) origins without paths or credentials.');
    }

    return parsed.origin;
  });

  return Object.freeze([...new Set(origins)]);
}

function validateDatabaseUrl(value: string): void {
  const parsed = new URL(value);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
  }
  if (!parsed.hostname || parsed.pathname.replace(/^\/+/, '').length === 0) {
    throw new Error('DATABASE_URL must include a PostgreSQL host and database name.');
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new Error('DATABASE_URL query parameters and fragments are not supported; configure DATABASE_SSL separately.');
  }

  try {
    decodeURIComponent(parsed.username);
    decodeURIComponent(parsed.password);
    decodeURIComponent(parsed.pathname);
  } catch {
    throw new Error('DATABASE_URL contains invalid percent-encoding.');
  }

  if (parsed.port.length > 0) {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error('DATABASE_URL contains an invalid PostgreSQL port.');
    }
  }
}

function validateRedisUrl(value: string): URL {
  const parsed = new URL(value);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error('REDIS_URL must use the redis:// or rediss:// scheme.');
  }
  if (!parsed.hostname) {
    throw new Error('REDIS_URL must include a Redis host.');
  }

  const databasePath = parsed.pathname.replace(/^\/+/, '');
  if (
    databasePath.length > 0 &&
    (!/^\d+$/.test(databasePath) || !Number.isSafeInteger(Number(databasePath)))
  ) {
    throw new Error('REDIS_URL database path must be a non-negative integer.');
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new Error('REDIS_URL query parameters and fragments are not supported.');
  }
  if (parsed.port.length > 0) {
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error('REDIS_URL contains an invalid port.');
    }
  }

  return parsed;
}

export function parseEnvironment(source: NodeJS.ProcessEnv = process.env) {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => String(issue.path.join('.')) + ': ' + issue.message)
      .join('; ');
    throw new Error('Invalid API environment: ' + details);
  }

  const data = parsed.data;
  validateDatabaseUrl(data.DATABASE_URL);
  const redisUrl = validateRedisUrl(data.REDIS_URL);

  const seedEncryptionKey = Buffer.from(data.SEED_ENCRYPTION_KEY, 'base64');
  if (
    seedEncryptionKey.length !== 32 ||
    seedEncryptionKey.toString('base64').replace(/=+$/, '') !==
      data.SEED_ENCRYPTION_KEY.replace(/=+$/, '')
  ) {
    throw new Error('SEED_ENCRYPTION_KEY must be valid base64 encoding of exactly 32 bytes.');
  }

  const corsOrigins = parseCorsOrigins(data.CORS_ORIGIN);
  const isProduction = data.NODE_ENV === 'production';

  if (data.JWT_SECRET.startsWith('CHANGE_ME_')) {
    throw new Error('JWT_SECRET is a placeholder; configure a private value before starting the API.');
  }

  if (isProduction) {
    if (!source.DATABASE_URL?.trim()) {
      throw new Error('DATABASE_URL must be explicitly configured in production.');
    }
    if (!source.REDIS_URL?.trim() || redisUrl.protocol !== 'rediss:') {
      throw new Error('Production Redis connections must use an explicitly configured rediss:// URL.');
    }
    if (data.DATABASE_SSL !== 'true') {
      throw new Error('Production PostgreSQL connections must use verified TLS (DATABASE_SSL=true).');
    }
    if (corsOrigins.some((origin) => !origin.startsWith('https://'))) {
      throw new Error('Production CORS origins must use HTTPS.');
    }
    if (
      !source.JWT_SECRET ||
      data.JWT_SECRET.length < 48 ||
      data.JWT_SECRET === DEFAULT_DEV_JWT_SECRET
    ) {
      throw new Error('Production must use a private JWT_SECRET of at least 48 characters.');
    }
    if (
      !source.SEED_ENCRYPTION_KEY ||
      data.SEED_ENCRYPTION_KEY === DEFAULT_DEV_SEED_ENCRYPTION_KEY
    ) {
      throw new Error('Production must use a private, independently generated SEED_ENCRYPTION_KEY.');
    }
  }

  const compliancePolicy = getCompliancePolicy(data.JURISDICTION_MODE);
  if (compliancePolicy.realMoneyEnabled) {
    throw new Error(
      'Jurisdiction ' + compliancePolicy.mode +
      ' enables real-money play, but payment, KYC/AML, geolocation, exclusion and regulatory integrations are not implemented. API startup is blocked.'
    );
  }

  return Object.freeze({
    ...data,
    databaseSsl: data.DATABASE_SSL === 'true',
    seedEncryptionKey,
    corsOrigins,
    compliancePolicy,
    isProduction
  });
}

export const env = parseEnvironment();
export type ApiEnvironment = typeof env;
