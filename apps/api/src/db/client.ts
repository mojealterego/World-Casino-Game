import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { config } from '../config.ts';
import { schema } from './schema.ts';

export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 10_000,
  application_name: 'neuro-synapse-api'
});

pool.on('error', (error) => {
  // Do not log SQL, credentials, or query parameters.
  console.error('Unexpected PostgreSQL pool error', {
    code: 'PG_POOL_ERROR',
    errorName: error.name
  });
});

export const db: NodePgDatabase<typeof schema> = drizzle(pool, { schema });

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
