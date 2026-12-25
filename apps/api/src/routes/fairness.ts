import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq } from 'drizzle-orm';
import { RotateSeedSchema } from '@neuro/shared';
import { sha256Hex } from '@neuro/game-engine';
import { ApiError } from '../core/errors.ts';
import { db } from '../db/client.ts';
import { seedSessions, users } from '../db/schema.ts';
import { encryptServerSeed, decryptServerSeed } from '../security/seed-vault.ts';

export async function registerFairnessRoutes(app: FastifyInstance): Promise<void> {
  app.get('/v1/fairness', {
    preHandler: app.authenticate
  }, async (request, reply) => {
    const [active] = await db
      .select({
        id: seedSessions.id,
        serverSeedHash: seedSessions.serverSeedHash,
        clientSeed: seedSessions.clientSeed,
        nextNonce: seedSessions.nextNonce,
        createdAt: seedSessions.createdAt
      })
      .from(seedSessions)
      .where(and(
        eq(seedSessions.userId, request.user.sub),
        eq(seedSessions.active, true)
      ))
      .limit(1);

    const revealed = await db
      .select({
        id: seedSessions.id,
        serverSeedHash: seedSessions.serverSeedHash,
        revealedServerSeed: seedSessions.revealedServerSeed,
        revealedAt: seedSessions.revealedAt
      })
      .from(seedSessions)
      .where(and(
        eq(seedSessions.userId, request.user.sub),
        eq(seedSessions.active, false)
      ))
      .orderBy(desc(seedSessions.revealedAt))
      .limit(10);

    return reply.send({
      active: active ?? null,
      revealed: revealed.map((session) => ({
        id: session.id,
        serverSeedHash: session.serverSeedHash,
        serverSeed: session.revealedServerSeed,
        revealedAt: session.revealedAt
      }))
    });
  });

  app.post('/v1/fairness/client-seed', {
    preHandler: app.authenticate
  }, async (request, reply) => {
    const parsed = RotateSeedSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Client seed jest nieprawidłowy.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const nextServerSeed = randomBytes(32).toString('hex');
    const nextServerSeedHash = sha256Hex(nextServerSeed);
    const ciphertext = encryptServerSeed(nextServerSeed);
    const now = new Date();

    const rotation = await db.transaction(async (tx) => {
      // Match the global lock order used by game settlement and auth:
      // lock the account row before the active fairness-session row.
      const [account] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, request.user.sub))
        .for('update')
        .limit(1);

      if (!account) {
        throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Konto nie istnieje.');
      }

      const [oldSession] = await tx
        .select()
        .from(seedSessions)
        .where(and(
          eq(seedSessions.userId, request.user.sub),
          eq(seedSessions.active, true)
        ))
        .for('update')
        .limit(1);

      if (!oldSession) {
        throw new ApiError(503, 'FAIRNESS_SESSION_UNAVAILABLE', 'Aktywna sesja Provably Fair jest niedostępna.');
      }

      if (oldSession.clientSeed === parsed.data.clientSeed) {
        const [previousSession] = await tx
          .select({
            serverSeedHash: seedSessions.serverSeedHash,
            revealedServerSeed: seedSessions.revealedServerSeed
          })
          .from(seedSessions)
          .where(and(
            eq(seedSessions.userId, request.user.sub),
            eq(seedSessions.active, false)
          ))
          .orderBy(desc(seedSessions.revealedAt))
          .limit(1);

        return {
          oldServerSeed: previousSession?.revealedServerSeed ?? null,
          oldServerSeedHash: previousSession?.serverSeedHash ?? null,
          newSession: {
            id: oldSession.id,
            serverSeedHash: oldSession.serverSeedHash,
            clientSeed: oldSession.clientSeed,
            nextNonce: oldSession.nextNonce
          },
          unchanged: true
        };
      }

      const oldServerSeed = decryptServerSeed(oldSession.serverSeedCiphertext);
      if (sha256Hex(oldServerSeed) !== oldSession.serverSeedHash) {
        throw new ApiError(503, 'FAIRNESS_COMMITMENT_MISMATCH', 'Nie można potwierdzić poprzedniego zobowiązania.');
      }

      await tx
        .update(seedSessions)
        .set({
          active: false,
          revealedServerSeed: oldServerSeed,
          revealedAt: now
        })
        .where(eq(seedSessions.id, oldSession.id));

      const [newSession] = await tx
        .insert(seedSessions)
        .values({
          userId: request.user.sub,
          serverSeedCiphertext: ciphertext,
          serverSeedHash: nextServerSeedHash,
          clientSeed: parsed.data.clientSeed,
          nextNonce: 0,
          active: true
        })
        .returning({
          id: seedSessions.id,
          serverSeedHash: seedSessions.serverSeedHash,
          clientSeed: seedSessions.clientSeed,
          nextNonce: seedSessions.nextNonce
        });

      if (!newSession) throw new Error('New fairness session was not created.');

      await tx
        .update(users)
        .set({ clientSeed: parsed.data.clientSeed, updatedAt: now })
        .where(eq(users.id, request.user.sub));

      return {
        oldServerSeed,
        oldServerSeedHash: oldSession.serverSeedHash,
        newSession,
        unchanged: false
      };
    });

    if (!rotation.unchanged) {
      request.log.info({ event: 'fairness_seed_rotated', userId: request.user.sub });
    }
    return reply.send({
      previous: rotation.oldServerSeedHash && rotation.oldServerSeed !== null
        ? {
            serverSeedHash: rotation.oldServerSeedHash,
            serverSeed: rotation.oldServerSeed
          }
        : null,
      unchanged: rotation.unchanged,
      active: rotation.newSession
    });
  });
}
