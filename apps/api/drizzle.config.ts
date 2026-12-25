import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

const isProduction = process.env.NODE_ENV === 'production';
const databaseUrl =
  process.env.DATABASE_URL ??
  (isProduction
    ? undefined
    : 'postgresql://neuro:neuro_dev_password@localhost:5432/neuro_synapse');

if (!databaseUrl) {
  throw new Error('DATABASE_URL is required in production.');
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  strict: true,
  dbCredentials: {
    url: databaseUrl
  }
});
