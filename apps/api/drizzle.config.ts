import { resolve } from 'node:path';
import { config as loadDotenv } from 'dotenv';
import { defineConfig } from 'drizzle-kit';

loadDotenv({ path: resolve(process.cwd(), '.env') });
loadDotenv({ path: resolve(process.cwd(), '../../.env') });

const isProduction = process.env.NODE_ENV === 'production';
const useTls = process.env.DATABASE_SSL === 'true';
const databaseUrl =
  process.env.DATABASE_URL ??
  (isProduction
    ? undefined
    : 'postgresql://neuro:neuro_dev_password@localhost:5432/neuro_synapse');

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required in production.');
}
if (isProduction && !useTls) {
  throw new Error('Production Drizzle connections must use verified TLS (DATABASE_SSL=true).');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  strict: true,
  dbCredentials: {
    url: databaseUrl,
    ssl: useTls ? 'verify-full' : false
  }
});
