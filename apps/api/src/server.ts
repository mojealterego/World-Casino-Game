import { buildApp } from './app.ts';
import { closeDatabase, pool } from './db/client.ts';
import { closeRedis, connectRedis } from './infra/redis.ts';
import { createRealtimeHub } from './realtime/hub.ts';

async function main(): Promise<void> {
  await connectRedis();
  await pool.query('SELECT 1');

  const app = await buildApp();
  const realtime = await createRealtimeHub(app);

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ event: 'shutdown_started', signal });

    try {
      await realtime.close();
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
    host: process.env.HOST ?? '127.0.0.1',
    port: Number(process.env.PORT ?? 4000)
  });

  app.log.info({
    event: 'api_started',
    host: process.env.HOST ?? '127.0.0.1',
    port: Number(process.env.PORT ?? 4000),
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
