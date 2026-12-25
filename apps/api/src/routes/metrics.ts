import type { FastifyInstance } from 'fastify';
import { pool } from '../db/client.ts';
import { redis } from '../infra/redis.ts';
import { getRuntimeMetrics } from '../observability/metrics.ts';

export async function registerMetricsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/internal/metrics', {
    preHandler: app.authenticate
  }, async (_request, reply) => {
    return reply.send(getRuntimeMetrics({
      postgresPool: {
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount
      },
      redisStatus: redis.status
    }));
  });
}
