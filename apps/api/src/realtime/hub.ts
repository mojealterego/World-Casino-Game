import { performance } from 'node:perf_hooks';
import { createAdapter } from '@socket.io/redis-adapter';
import type { FastifyInstance } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { Server } from 'socket.io';
import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { authSessions } from '../db/schema.ts';
import { redis } from '../infra/redis.ts';
import { SESSION_REVOCATION_CHANNEL } from '../infra/session-revocation.ts';

type ClientToServerEvents = {
  'client:ping': (ack: (payload: { serverTimeMs: number; sequence: number }) => void) => void;
  'game:subscribe': (
    game: string,
    ack: (payload: { ok: boolean; code?: string }) => void
  ) => void;
};

type ServerToClientEvents = {
  'server:clock': (payload: {
    serverTimeMs: number;
    monotonicElapsedMs: number;
    sequence: number;
  }) => void;
  'session:ready': (payload: { userId: string; connectedAt: number }) => void;
};

type InterServerEvents = Record<string, never>;
type SocketData = {
  userId: string;
  sessionId: string;
  sessionExpiresAt: number;
  connectedAt: number;
};

const ALLOWED_GAMES = new Set([
  'neuro-cascade',
  'synapse-crash',
  'quantum-roulette',
  'neural-cases'
]);

async function allowRealtimeEvent(userId: string, event: string): Promise<boolean> {
  const minuteBucket = Math.floor(Date.now() / 60_000);
  const key = 'neuro:rt-limit:' + userId + ':' + event + ':' + minuteBucket;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 70);
  return count <= 60;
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
 * Authenticated Socket.IO transport. It exposes presence, room subscription
 * and a server clock only; clients cannot submit bets or settlement commands
 * over an untrusted real-time channel.
 */
export async function createRealtimeHub(app: FastifyInstance): Promise<RealtimeHub> {
  const pubClient = redis.duplicate();
  const subClient = redis.duplicate();
  const revocationSubscriber = redis.duplicate();

  await Promise.all([
    pubClient.connect(),
    subClient.connect(),
    revocationSubscriber.connect()
  ]);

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

  await revocationSubscriber.subscribe(SESSION_REVOCATION_CHANNEL);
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
        ack({ ok: true });
      } catch {
        ack({ ok: false, code: 'SUBSCRIPTION_FAILED' });
      }
    });
  });

  let nextTick = startedAt + 1_000;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;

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

  return {
    io,
    close: async () => {
      if (closed) return;
      closed = true;
      if (timer) clearTimeout(timer);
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
