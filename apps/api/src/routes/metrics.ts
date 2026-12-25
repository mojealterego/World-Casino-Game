import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.ts';
import { pool } from '../db/client.ts';
import { redis } from '../infra/redis.ts';
import { getRuntimeMetrics } from '../observability/metrics.ts';

export async function registerMetricsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/internal/metrics', async (request, reply) => {
    const expectedToken = config.METRICS_TOKEN;
    const suppliedToken = request.headers['x-metrics-token'];

    if (!expectedToken) {
      return reply.code(404).send({
        error: {
          code: 'NOT_FOUND',
          message: 'Nie znaleziono zasobu.'
        }
      });
    }

    if (
      typeof suppliedToken !== 'string' ||
      suppliedToken.length > 256
    ) {
      return reply.code(401).send({
        error: {
          code: 'METRICS_UNAUTHORIZED',
          message: 'Wymagany jest prawidłowy token metryk.'
        }
      });
    }

    const expectedBytes = Buffer.from(expectedToken, 'utf8');
    const suppliedBytes = Buffer.from(suppliedToken, 'utf8');
    if (
      expectedBytes.length !== suppliedBytes.length ||
      !timingSafeEqual(expectedBytes, suppliedBytes)
    ) {
      return reply.code(401).send({
        error: {
          code: 'METRICS_UNAUTHORIZED',
          message: 'Wymagany jest prawidłowy token metryk.'
        }
      });
    }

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
