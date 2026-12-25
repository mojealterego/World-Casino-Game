import Redis from 'ioredis';
import { config } from '../config.ts';

export const redis = new Redis(config.REDIS_URL, {
  lazyConnect: true,
  maxRetriesPerRequest: 2,
  enableReadyCheck: true,
  connectTimeout: 5_000,
  retryStrategy: (attempt) => (attempt <= 3 ? Math.min(attempt * 250, 1_000) : null)
});

redis.on('error', (error) => {
  // Never log a Redis URL: it may contain a password.
  console.error('Redis connection error', {
    code: 'REDIS_CONNECTION_ERROR',
    errorName: error.name
  });
});

export async function connectRedis(): Promise<void> {
  if (redis.status === 'wait') {
    await redis.connect();
  }
  await redis.ping();
}

export async function closeRedis(): Promise<void> {
  if (redis.status !== 'end') {
    await redis.quit();
  }
}
