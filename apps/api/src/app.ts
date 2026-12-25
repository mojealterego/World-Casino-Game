import { performance } from 'node:perf_hooks';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { ApiError } from './core/errors.ts';
import { config } from './config.ts';
import { db } from './db/client.ts';
import { authSessions } from './db/schema.ts';
import { redis } from './infra/redis.ts';
import { registerAuthRoutes } from './routes/auth.routes.ts';
import { registerFairnessRoutes } from './routes/fairness.ts';
import { registerGameRoutes } from './routes/games.ts';
import { registerHealthRoutes } from './routes/health.ts';
import { registerHistoryRoutes } from './routes/history.ts';
import { registerPlayerControlRoutes } from './routes/player-controls.ts';
import { registerMetricsRoutes } from './routes/metrics.ts';
import { apiMetrics } from './observability/metrics.ts';

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: {
        paths: [
          'req.headers.authorization',
          'req.headers.cookie',
          'req.body.password',
          'req.body.token',
          'req.body.cashoutToken',
          'req.body.serverSeed',
          'req.headers.x-metrics-token',
          'res.headers.set-cookie'
        ],
        censor: '[REDACTED]'
      }
    },
    bodyLimit: 64 * 1024,
    trustProxy: false,
    requestTimeout: 30_000,
    connectionTimeout: 10_000,
    keepAliveTimeout: 5_000
  });

  await app.register(helmet, {
    global: true,
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false
  });

  await app.register(cors, {
    origin: [...config.corsOrigins],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key']
  });

  await app.register(jwt, {
    secret: config.JWT_SECRET,
    sign: {
      algorithm: 'HS256',
      expiresIn: '15m',
      iss: 'neuro-synapse-api'
    },
    verify: {
      allowedIss: 'neuro-synapse-api',
      requiredClaims: ['sub']
    }
  });

  const requestStartTimes = new WeakMap<object, number>();
  app.addHook('onRequest', async (request) => {
    requestStartTimes.set(request, performance.now());
  });
  app.addHook('onResponse', async (request, reply) => {
    const startedAt = requestStartTimes.get(request);
    if (startedAt === undefined) return;

    const route = request.routeOptions.url ?? 'unmatched';
    apiMetrics.record(route, reply.statusCode, Math.max(0, performance.now() - startedAt));
    requestStartTimes.delete(request);
  });

  await app.register(rateLimit, {
    global: true,
    max: 120,
    timeWindow: '1 minute',
    redis,
    skipOnError: false,
    nameSpace: 'neuro-api-rate-limit:',
    errorResponseBuilder: () => ({
      error: {
        code: 'RATE_LIMITED',
        message: 'Zbyt wiele żądań. Spróbuj ponownie później.'
      }
    })
  });

  app.decorate('authenticate', async (request, reply) => {
    try {
      await request.jwtVerify();
    } catch {
      reply.code(401).send({
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Wymagane jest poprawne uwierzytelnienie.'
        }
      });
      return;
    }

    const sessionId = request.user.sid;
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      reply.code(401).send({
        error: {
          code: 'UNAUTHENTICATED',
          message: 'Token nie zawiera identyfikatora sesji.'
        }
      });
      return;
    }

    // Database errors deliberately propagate to Fastify's error handler.
    // A DB outage must never be disguised as an invalid token.
    const [session] = await db
      .select({ id: authSessions.id })
      .from(authSessions)
      .where(and(
        eq(authSessions.id, sessionId),
        eq(authSessions.userId, request.user.sub),
        isNull(authSessions.endedAt),
        gt(authSessions.expiresAt, new Date())
      ))
      .limit(1);

    if (!session) {
      reply.code(401).send({
        error: {
          code: 'SESSION_EXPIRED',
          message: 'Sesja wygasła lub została unieważniona.'
        }
      });
    }
  });

  app.setErrorHandler((error: FastifyError | ApiError, request, reply) => {
    if (error instanceof ApiError) {
      const body: {
        error: { code: string; message: string; details?: unknown };
      } = {
        error: {
          code: error.code,
          message: error.message
        }
      };
      if (error.details !== undefined) body.error.details = error.details;
      return reply.code(error.statusCode).send(body);
    }

    if ('validation' in error && error.validation) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Żądanie ma nieprawidłowy format.'
        }
      });
    }

    const statusCode =
      typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500
        ? error.statusCode
        : 500;

    const errorName = error.name || 'Error';
    request.log.error({
      event: 'request_failed',
      errorName,
      statusCode
    });

    return reply.code(statusCode).send({
      error: {
        code: statusCode === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
        message: statusCode === 500
          ? 'Wystąpił wewnętrzny błąd serwera.'
          : 'Żądanie nie może zostać przetworzone.'
      }
    });
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send({
      error: {
        code: 'NOT_FOUND',
        message: 'Nie znaleziono zasobu.'
      }
    });
  });

  await registerHealthRoutes(app);
  await registerAuthRoutes(app);
  await registerFairnessRoutes(app);
  await registerGameRoutes(app);
  await registerHistoryRoutes(app);
  await registerPlayerControlRoutes(app);
  await registerMetricsRoutes(app);

  return app;
}
