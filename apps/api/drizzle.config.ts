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

const parsedDatabaseUrl = new URL(databaseUrl);
if (
  parsedDatabaseUrl.protocol !== 'postgres:' &&
  parsedDatabaseUrl.protocol !== 'postgresql:'
) {
  throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
}
if (parsedDatabaseUrl.search.length > 0 || parsedDatabaseUrl.hash.length > 0) {
  throw new Error('DATABASE_URL query parameters and fragments are not supported by this Drizzle configuration.');
}

const database = decodeURIComponent(parsedDatabaseUrl.pathname.replace(/^\/+/, ''));
if (!parsedDatabaseUrl.hostname || !database) {
  throw new Error('DATABASE_URL must include a PostgreSQL host and database name.');
}

const port = parsedDatabaseUrl.port.length > 0
  ? Number(parsedDatabaseUrl.port)
  : 5432;
if (!Number.isInteger(port) || port < 1 || port > 65_535) {
  throw new Error('DATABASE_URL contains an invalid PostgreSQL port.');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  strict: true,
  dbCredentials: {
    host: parsedDatabaseUrl.hostname,
    port,
    user: decodeURIComponent(parsedDatabaseUrl.username),
    password: decodeURIComponent(parsedDatabaseUrl.password),
    database,
    ssl: useTls ? 'verify-full' : false
  }
});
