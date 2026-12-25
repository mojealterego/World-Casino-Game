import { redis } from './redis.ts';

export const SESSION_REVOCATION_CHANNEL = 'neuro:auth:session-revoked';

export async function publishSessionRevocations(sessionIds: readonly string[]): Promise<void> {
  const uniqueIds = [...new Set(sessionIds)].filter((id) => id.length > 0);
  if (uniqueIds.length === 0) return;

  const payload = JSON.stringify({ sessionIds: uniqueIds });
  await redis.publish(SESSION_REVOCATION_CHANNEL, payload);
}
