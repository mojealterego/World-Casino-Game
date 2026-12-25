import { buildApp } from './app.ts';
import { config } from './config.ts';
import { closeDatabase, pool } from './db/client.ts';
import { closeRedis, connectRedis } from './infra/redis.ts';
import { createRealtimeHub } from './realtime/hub.ts';
import { startEventLoopMonitoring, stopEventLoopMonitoring } from './observability/metrics.ts';

async function main(): Promise<void> {
  await connectRedis();
  await pool.query('SELECT 1');
  startEventLoopMonitoring();

  const app = await buildApp();
  const realtime = await createRealtimeHub(app);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ event: 'shutdown_started', signal });

    try {
      await realtime.close();
      stopEventLoopMonitoring();
      await app.close();
      await closeDatabase();
      await closeRedis();
      app.log.info({ event: 'shutdown_completed', signal });
    } catch (error) {
      app.log.error({
        event: 'shutdown_failed',
        errorName: error instanceof Error ? error.name : 'UnknownError'
      });
      process.exitCode = 1;
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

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
}

main().catch((error: unknown) => {
  console.error('API startup failed', {
    errorName: error instanceof Error ? error.name : 'UnknownError'
  });
  process.exitCode = 1;
});
