import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.ts';
import { config } from './config.ts';
import { closeDatabase, pool } from './db/client.ts';
import { closeRedis, connectRedis } from './infra/redis.ts';
import { createRealtimeHub, type RealtimeHub } from './realtime/hub.ts';
import { crashGameLoop } from './realtime/crashLoop.ts';
import {
  startEventLoopMonitoring,
  stopEventLoopMonitoring
} from './observability/metrics.ts';

async function main(): Promise<void> {
  let app: FastifyInstance | undefined;
  let realtime: RealtimeHub | undefined;
  let redisInitialized = false;
  let databaseInitialized = false;
  let metricsStarted = false;
  let crashLoopStarted = false;
  let shuttingDown = false;

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;

    app?.log.info({ event: 'shutdown_started', reason });
    const failures: string[] = [];

    if (crashLoopStarted) {
      try {
        await crashGameLoop.stop();
        crashLoopStarted = false;
      } catch (error) {
        failures.push(error instanceof Error ? error.name : 'CrashLoopCloseError');
      }
    }

    if (realtime) {
      try {
        await realtime.close();
      } catch (error) {
        failures.push(error instanceof Error ? error.name : 'RealtimeCloseError');
      }
    }

    if (metricsStarted) {
      stopEventLoopMonitoring();
      metricsStarted = false;
    }

    if (app) {
      try {
        await app.close();
      } catch (error) {
        failures.push(error instanceof Error ? error.name : 'FastifyCloseError');
      }
    }

    if (databaseInitialized) {
      try {
        await closeDatabase();
        databaseInitialized = false;
      } catch (error) {
        failures.push(error instanceof Error ? error.name : 'PostgresCloseError');
      }
    }

    if (redisInitialized) {
      try {
        await closeRedis();
        redisInitialized = false;
      } catch (error) {
        failures.push(error instanceof Error ? error.name : 'RedisCloseError');
      }
    }

    if (failures.length > 0) {
      app?.log.error({ event: 'shutdown_incomplete', failures });
      process.exitCode = 1;
    } else {
      app?.log.info({ event: 'shutdown_completed', reason });
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    // Mark resources for cleanup before connecting: a failed connection can
    // still leave a partially initialized client or pool behind.
    redisInitialized = true;
    await connectRedis();

    databaseInitialized = true;
    await pool.query('SELECT 1');

    startEventLoopMonitoring();
    metricsStarted = true;

    app = await buildApp();
    realtime = await createRealtimeHub(app);
    await crashGameLoop.start(realtime.io);
    crashLoopStarted = true;

    await app.listen({
      host: config.HOST,
      port: config.PORT
    });

    app.log.info({
      event: 'api_started',
      host: config.HOST,
      port: config.PORT,
      realtime: true,
      walletCurrency: 'CHIPS',
      realMoneyEnabled: false
    });
  } catch (error) {
    await shutdown('STARTUP_FAILURE');
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error('API startup failed', {
    errorName: error instanceof Error ? error.name : 'UnknownError'
  });
  process.exitCode = 1;
});
