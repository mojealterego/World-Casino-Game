import type { FastifyInstance } from 'fastify';
import { pool } from '../db/client.ts';
import { redis } from '../infra/redis.ts';

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get('/health/live', async (_request, reply) => {
    return reply.send({ status: 'ok', service: 'neuro-api' });
  });

  app.get('/health/ready', async (_request, reply) => {
    const checks: Record<string, 'ok' | 'error'> = {
      postgres: 'error',
      redis: 'error'
    };

    try {
      await pool.query('SELECT 1');
      checks.postgres = 'ok';
    } catch {
      checks.postgres = 'error';
    }

    try {
      if (redis.status === 'wait') await redis.connect();
      await redis.ping();
      checks.redis = 'ok';
    } catch {
      checks.redis = 'error';
    }

    const ready = checks.postgres === 'ok' && checks.redis === 'ok';
    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      checks
    });
  });
}
