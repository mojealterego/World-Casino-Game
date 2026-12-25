import { defineConfig } from 'drizzle-kit';
import { env } from './src/env.ts';

const databaseUrl = new URL(env.DATABASE_URL);
const database = decodeURIComponent(databaseUrl.pathname.replace(/^\/+/, ''));
const port = databaseUrl.port.length > 0 ? Number(databaseUrl.port) : 5432;
const host = databaseUrl.hostname.replace(/^\[|\]$/g, '');

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  strict: true,
  dbCredentials: {
    host,
    port,
    user: decodeURIComponent(databaseUrl.username),
    password: decodeURIComponent(databaseUrl.password),
    database,
    ssl: env.databaseSsl ? 'verify-full' : false
  }
});
