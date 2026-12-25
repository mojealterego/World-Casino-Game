import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { getCompliancePolicy } from '@neuro/shared';
import { z } from 'zod';

loadDotenv({ path: resolve(process.cwd(), '.env') });
loadDotenv({ path: resolve(process.cwd(), '../../.env') });

const EnvironmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  DATABASE_URL: z.string().url(),
  DATABASE_SSL: z.enum(['true', 'false']).default('false'),
  REDIS_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  SEED_ENCRYPTION_KEY: z.string().min(1),
  METRICS_TOKEN: z.string().min(32).optional(),
  CORS_ORIGIN: z.string().default('http://localhost:8081,http://localhost:19006'),
  JURISDICTION_MODE: z.enum(['SOCIAL_GLOBAL', 'UKGC_2026', 'GGL_DE', 'MGA_EU']).default('SOCIAL_GLOBAL'),
  INITIAL_VIRTUAL_CHIPS: z.coerce.number().int().min(0).max(10_000_000).default(100_000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info')
});

const parsed = EnvironmentSchema.safeParse(process.env);
if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => String(issue.path.join('.')) + ': ' + issue.message)
    .join('; ');
  throw new Error('Invalid API environment: ' + details);
}

const seedEncryptionKey = Buffer.from(parsed.data.SEED_ENCRYPTION_KEY, 'base64');
if (
  seedEncryptionKey.length !== 32 ||
  seedEncryptionKey.toString('base64').replace(/=+$/, '') !== parsed.data.SEED_ENCRYPTION_KEY.replace(/=+$/, '')
) {
  throw new Error('SEED_ENCRYPTION_KEY must be valid base64 encoding of exactly 32 bytes.');
}

const DEFAULT_DEV_JWT_SECRET =
  'neuro-synapse-local-development-jwt-secret-2026-not-for-production';
const DEFAULT_DEV_SEED_ENCRYPTION_KEY =
  'QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI=';

if (parsed.data.JWT_SECRET.startsWith('CHANGE_ME_')) {
  throw new Error('JWT_SECRET is a placeholder; configure a local development secret before starting the API.');
}

if (parsed.data.NODE_ENV === 'production') {
  if (parsed.data.DATABASE_SSL !== 'true') {
    throw new Error('Production PostgreSQL connections must use verified TLS (DATABASE_SSL=true).');
  }
  if (!parsed.data.REDIS_URL.startsWith('rediss://')) {
    throw new Error('Production Redis connections must use TLS (rediss://).');
  }
  if (corsOrigins.some((origin) => !origin.startsWith('https://'))) {
    throw new Error('Production CORS origins must use HTTPS.');
  }
  if (parsed.data.JWT_SECRET.length < 48) {
    throw new Error('Production JWT_SECRET must contain at least 48 characters.');
  }
  if (parsed.data.JWT_SECRET === DEFAULT_DEV_JWT_SECRET) {
    throw new Error('Production must use a private, independently generated JWT_SECRET.');
  }
  if (parsed.data.SEED_ENCRYPTION_KEY === DEFAULT_DEV_SEED_ENCRYPTION_KEY) {
    throw new Error('Production must use a private, independently generated SEED_ENCRYPTION_KEY.');
  }
}

const corsOrigins = parsed.data.CORS_ORIGIN
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

if (
  corsOrigins.length === 0 ||
  corsOrigins.some((origin) => origin === '*' || !/^https?:\/\//i.test(origin))
) {
  throw new Error('CORS_ORIGIN must contain explicit HTTP(S) origins; wildcard CORS is forbidden.');
}

const policy = getCompliancePolicy(parsed.data.JURISDICTION_MODE);
if (policy.realMoneyEnabled) {
  throw new Error(
    'Jurisdiction ' + policy.mode +
    ' enables real-money play, but payment, KYC/AML, geolocation, exclusion and regulatory integrations are not implemented. API startup is blocked.'
  );
}

export const config = Object.freeze({
  ...parsed.data,
  databaseSsl: parsed.data.DATABASE_SSL === 'true',
  seedEncryptionKey,
  corsOrigins: Object.freeze(corsOrigins),
  compliancePolicy: policy,
  isProduction: parsed.data.NODE_ENV === 'production'
});

export type ApiConfig = typeof config;
