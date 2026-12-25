import { performance } from 'node:perf_hooks';
import { createAdapter } from '@socket.io/redis-adapter';
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gt, isNull, lt, or } from 'drizzle-orm';
import { Server } from 'socket.io';
import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { authSessions, realtimeOutbox } from '../db/schema.ts';
import { redis } from '../infra/redis.ts';
import { SESSION_REVOCATION_CHANNEL } from '../infra/session-revocation.ts';
import type { CrashPublicState } from './crashLoop.ts';

type ClientToServerEvents = {
  'client:ping': (ack: (payload: { serverTimeMs: number; sequence: number }) => void) => void;
  'game:subscribe': (
    game: string,
    ack: (payload: { ok: boolean; code?: string }) => void
  ) => void;
};

type ServerToClientEvents = {
  'crash:state': (payload: CrashPublicState) => void;
  'server:clock': (payload: {
    serverTimeMs: number;
    monotonicElapsedMs: number;
    sequence: number;
  }) => void;
  'session:ready': (payload: { userId: string; connectedAt: number }) => void;
  /**
   * The client must acknowledge only after persisting the event locally.
   * Duplicate eventIds are expected and must be deduplicated by the receiver.
   */
  'game:result': (
    payload: {
      eventId: string;
      result: Record<string, unknown>;
      delivery: 'at-least-once';
    },
    acknowledge: (ack: { eventId: string; persisted: boolean }) => void
  ) => void;
};

type InterServerEvents = Record<string, never>;
type SocketData = {
  userId: string;
  sessionId: string;
  sessionExpiresAt: number;
  connectedAt: number;
};

const GAME_ROOM_BY_TYPE: Readonly<Record<string, string>> = Object.freeze({
  NEURO_CASCADE: 'neuro-cascade',
  SYNAPSE_CRASH: 'synapse-crash',
  QUANTUM_ROULETTE: 'quantum-roulette',
  NEURAL_CASES: 'neural-cases'
});
const ALLOWED_GAMES: ReadonlySet<string> = new Set(Object.values(GAME_ROOM_BY_TYPE));

async function allowRealtimeEvent(userId: string, event: string): Promise<boolean> {
  const minuteBucket = Math.floor(Date.now() / 60_000);
  const key = 'neuro:rt-limit:' + userId + ':' + event + ':' + minuteBucket;
  const result: unknown = await redis.eval(
    "local count = redis.call('INCR', KEYS[1]); " +
      "if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]); end; " +
      "return count;",
    1,
    key,
    '70'
  );

  if (typeof result !== 'number' || !Number.isSafeInteger(result)) {
    throw new Error('RealtimeRateLimitUnavailable');
  }
  return result <= 60;
}

async function isActiveSocketSession(
  socket: { data: SocketData }
): Promise<boolean> {
  if (socket.data.sessionExpiresAt <= Date.now()) return false;
  const [session] = await db
    .select({ id: authSessions.id })
    .from(authSessions)
    .where(and(
      eq(authSessions.id, socket.data.sessionId),
      eq(authSessions.userId, socket.data.userId),
      isNull(authSessions.endedAt),
      gt(authSessions.expiresAt, new Date())
    ))
    .limit(1);
  return session !== undefined;
}

export type RealtimeHub = {
  io: Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
  close: () => Promise<void>;
};

/**
 * Authenticated Socket.IO transport. It exposes presence, public live-game
 * state, result delivery and a server clock. Wagers and settlements remain
 * authenticated HTTP commands; clients cannot settle through Socket.IO.
 */
export async function createRealtimeHub(app: FastifyInstance): Promise<RealtimeHub> {
  const pubClient = redis.duplicate();
  const subClient = redis.duplicate();
  const revocationSubscriber = redis.duplicate();

  try {
    await Promise.all([
      pubClient.connect(),
      subClient.connect(),
      revocationSubscriber.connect()
    ]);
  } catch (error) {
    await Promise.allSettled([
      pubClient.quit(),
      subClient.quit(),
      revocationSubscriber.quit()
    ]);
    throw error;
  }

  const io = new Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>(
    app.server,
    {
      cors: {
        origin: [...config.corsOrigins],
        credentials: true
      },
      transports: ['websocket', 'polling'],
      maxHttpBufferSize: 64 * 1024,
      pingInterval: 25_000,
      pingTimeout: 20_000,
      connectTimeout: 10_000,
      allowRequest: (request, callback) => {
        const origin = request.headers.origin;
        if (!origin || config.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback('Origin is not allowed.', false);
      }
    }
  );

  io.adapter(createAdapter(pubClient, subClient, {
    key: 'neuro-synapse-socket'
  }));

  const startedAt = performance.now();
  let sequence = 0;

  io.use(async (socket, next) => {
    const auth = socket.handshake.auth as { token?: unknown };
    const token = auth.token;
    if (typeof token !== 'string' || token.length < 20 || token.length > 4_096) {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    try {
      const payload = app.jwt.verify<{ sub: string; sid: string }>(token);
      if (
        typeof payload.sub !== 'string' || payload.sub.length === 0 ||
        typeof payload.sid !== 'string' || payload.sid.length === 0
      ) {
        next(new Error('UNAUTHORIZED'));
        return;
      }

      const [session] = await db
        .select({
          id: authSessions.id,
          expiresAt: authSessions.expiresAt
        })
        .from(authSessions)
        .where(and(
          eq(authSessions.id, payload.sid),
          eq(authSessions.userId, payload.sub),
          isNull(authSessions.endedAt),
          gt(authSessions.expiresAt, new Date())
        ))
        .limit(1);

      if (!session) {
        next(new Error('SESSION_EXPIRED'));
        return;
      }

      socket.data.userId = payload.sub;
      socket.data.sessionId = payload.sid;
      socket.data.sessionExpiresAt = session.expiresAt.getTime();
      socket.data.connectedAt = Date.now();
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  // Attach the handler before SUBSCRIBE to avoid a lost-message window.
  revocationSubscriber.on('message', (channel, rawMessage) => {
    if (channel !== SESSION_REVOCATION_CHANNEL || rawMessage.length > 16_384) return;
    try {
      const payload: unknown = JSON.parse(rawMessage);
      if (
        payload === null ||
        typeof payload !== 'object' ||
        !('sessionIds' in payload) ||
        !Array.isArray(payload.sessionIds) ||
        payload.sessionIds.length > 100
      ) {
        return;
      }

      for (const sessionId of payload.sessionIds) {
        if (typeof sessionId === 'string' && /^[0-9a-f-]{36}$/i.test(sessionId)) {
          io.in('session:' + sessionId).disconnectSockets(true);
        }
      }
    } catch {
      // Ignore malformed internal pub/sub payloads; request-time validation remains authoritative.
    }
  });

  try {
    await revocationSubscriber.subscribe(SESSION_REVOCATION_CHANNEL);
  } catch (error) {
    io.disconnectSockets(true);
    io.engine.close();
    await Promise.allSettled([
      pubClient.quit(),
      subClient.quit(),
      revocationSubscriber.quit()
    ]);
    throw error;
  }

  io.on('connection', (socket) => {
    socket.join('user:' + socket.data.userId);
    socket.join('session:' + socket.data.sessionId);
    const expiresInMs = socket.data.sessionExpiresAt - Date.now();
    const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(0, expiresInMs));
    expiryTimer.unref();
    socket.once('disconnect', () => clearTimeout(expiryTimer));
    socket.emit('session:ready', {
      userId: socket.data.userId,
      connectedAt: socket.data.connectedAt
    });

    socket.on('client:ping', async (ack) => {
      try {
        if (!(await isActiveSocketSession(socket))) {
          socket.disconnect(true);
          return;
        }
        if (!(await allowRealtimeEvent(socket.data.userId, 'ping'))) {
          ack({ serverTimeMs: Date.now(), sequence });
          return;
        }
        ack({ serverTimeMs: Date.now(), sequence });
      } catch {
        socket.disconnect(true);
      }
    });

    socket.on('game:subscribe', async (game, ack) => {
      if (typeof game !== 'string' || !ALLOWED_GAMES.has(game)) {
        ack({ ok: false, code: 'UNSUPPORTED_GAME' });
        return;
      }
      try {
        if (!(await isActiveSocketSession(socket))) {
          ack({ ok: false, code: 'SESSION_EXPIRED' });
          socket.disconnect(true);
          return;
        }
        if (!(await allowRealtimeEvent(socket.data.userId, 'subscribe'))) {
          ack({ ok: false, code: 'RATE_LIMITED' });
          return;
        }
        await socket.join('game:' + game);
        await socket.join('session:' + socket.data.sessionId + ':game:' + game);
        ack({ ok: true });
      } catch {
        ack({ ok: false, code: 'SUBSCRIPTION_FAILED' });
      }
    });
  });

  let nextTick = startedAt + 1_000;
  let timer: NodeJS.Timeout | undefined;
  let outboxTimer: NodeJS.Timeout | undefined;
  let closed = false;
  let dispatchRunning = false;

  const dispatchOutbox = async (): Promise<void> => {
    if (closed || dispatchRunning) return;
    dispatchRunning = true;

    try {
      const now = new Date();
      const staleLockBefore = new Date(now.getTime() - 30_000);
      const pending = await db.transaction(async (tx) => {
        const rows = await tx
          .select()
          .from(realtimeOutbox)
          .where(and(
            isNull(realtimeOutbox.processedAt),
            lt(realtimeOutbox.availableAt, new Date(now.getTime() + 1)),
            or(
              isNull(realtimeOutbox.lockedAt),
              lt(realtimeOutbox.lockedAt, staleLockBefore)
            )
          ))
          .orderBy(asc(realtimeOutbox.createdAt))
          .for('update', { skipLocked: true })
          .limit(50);

        for (const row of rows) {
          await tx
            .update(realtimeOutbox)
            .set({
              lockedAt: now,
              attempts: row.attempts + 1
            })
            .where(eq(realtimeOutbox.id, row.id));
        }

        return rows.map((row) => ({
          id: row.id,
          userId: row.userId,
          eventType: row.eventType,
          payload: row.payload,
          attempts: row.attempts + 1
        }));
      });

      for (const message of pending) {
        try {
          if (message.eventType !== 'game:result') {
            throw new Error('UnsupportedOutboxEvent');
          }

          const payloadGameType = message.payload.gameType;
          const roomSlug =
            typeof payloadGameType === 'string'
              ? GAME_ROOM_BY_TYPE[payloadGameType]
              : undefined;
          if (!roomSlug) {
            throw new Error('UnsupportedGameResultType');
          }

          // Route only to sockets whose persisted auth session is still
          // active. Redis Pub/Sub is an acceleration for revocation, not the
          // authorization source of truth.
          const activeSessions = await db
            .select({ id: authSessions.id })
            .from(authSessions)
            .where(and(
              eq(authSessions.userId, message.userId),
              isNull(authSessions.endedAt),
              gt(authSessions.expiresAt, new Date())
            ));

          const activeAcknowledgements = await Promise.all(
            activeSessions.map(async (activeSession) => {
              try {
                return await io
                  .to('session:' + activeSession.id + ':game:' + roomSlug)
                  .timeout(5_000)
                  .emitWithAck('game:result', {
                    eventId: message.id,
                    result: message.payload,
                    delivery: 'at-least-once'
                  });
              } catch {
                return [];
              }
            })
          );

          const acknowledgements = activeAcknowledgements.flat();
          const durablyStored = acknowledgements.some(
            (ack) => ack.eventId === message.id && ack.persisted === true
          );
          if (!durablyStored) {
            throw new Error('RealtimeDeliveryNotAcknowledged');
          }

          await db
            .update(realtimeOutbox)
            .set({
              processedAt: new Date(),
              lockedAt: null,
              lastError: null
            })
            .where(eq(realtimeOutbox.id, message.id));
        } catch (error) {
          const delayMs = Math.min(60_000, 500 * (2 ** Math.min(message.attempts, 7)));
          const errorCode = error instanceof Error ? error.name.slice(0, 96) : 'UnknownError';
          await db
            .update(realtimeOutbox)
            .set({
              lockedAt: null,
              availableAt: new Date(Date.now() + delayMs),
              lastError: errorCode
            })
            .where(eq(realtimeOutbox.id, message.id));
        }
      }
    } catch (error) {
      // The next poll retries; redact the event payload and infrastructure URLs.
      app.log.error({
        event: 'realtime_outbox_poll_failed',
        errorName: error instanceof Error ? error.name : 'UnknownError'
      });
    } finally {
      dispatchRunning = false;
    }
  };

  const tick = (): void => {
    if (closed) return;
    const monotonicNow = performance.now();
    sequence += 1;
    io.emit('server:clock', {
      serverTimeMs: Date.now(),
      monotonicElapsedMs: Math.max(0, Math.round(monotonicNow - startedAt)),
      sequence
    });
    nextTick += 1_000;
    const delay = Math.max(0, nextTick - performance.now());
    timer = setTimeout(tick, delay);
    timer.unref();
  };

  timer = setTimeout(tick, 1_000);
  timer.unref();
  outboxTimer = setInterval(() => {
    void dispatchOutbox();
  }, 250);
  outboxTimer.unref();
  void dispatchOutbox();

  return {
    io,
    close: async () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
      if (outboxTimer) clearInterval(outboxTimer);
      io.disconnectSockets(true);
      io.engine.close();
      await Promise.allSettled([
        pubClient.quit(),
        subClient.quit(),
        revocationSubscriber.quit()
      ]);
    }
  };
}
