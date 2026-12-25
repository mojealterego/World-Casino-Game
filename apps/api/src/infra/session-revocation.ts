import { redis } from './redis.ts';

export const SESSION_REVOCATION_CHANNEL = 'neuro:auth:session-revoked';

/**
 * PostgreSQL revocation is authoritative. Redis Pub/Sub only accelerates
 * socket disconnection, so publication failure must not make a committed
 * logout/login look like a failed transaction to the caller.
 */
export async function publishSessionRevocations(sessionIds: readonly string[]): Promise<boolean> {
  const uniqueIds = [...new Set(sessionIds)].filter((id) => id.length > 0);
  if (uniqueIds.length === 0) return true;

  try {
    await redis.publish(
      SESSION_REVOCATION_CHANNEL,
      JSON.stringify({ sessionIds: uniqueIds })
    );
    return true;
  } catch (error) {
    console.error('Session revocation notification deferred to database checks', {
      code: 'SESSION_REVOCATION_PUBLISH_FAILED',
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return false;
  }
}
