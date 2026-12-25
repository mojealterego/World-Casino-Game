import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import {
  LoginSchema,
  RegisterSchema
} from '@neuro/shared';
import { sha256Hex } from '@neuro/game-engine';
import { ApiError } from '../core/errors.ts';
import { config } from '../config.ts';
import { db } from '../db/client.ts';
import {
  ledgerEntries,
  authSessions,
  playerControls,
  seedSessions,
  users,
  wallets
} from '../db/schema.ts';
import { hashPassword, verifyPassword } from '../security/password.ts';
import { encryptServerSeed } from '../security/seed-vault.ts';
import { publishSessionRevocations } from '../infra/session-revocation.ts';
import { resolvePlaySession } from '../core/play-session.ts';

function completedAge(birthDate: string, now: Date): number {
  const birth = new Date(birthDate + 'T00:00:00.000Z');
  if (Number.isNaN(birth.getTime()) || birth.getTime() > now.getTime()) {
    throw new ApiError(400, 'INVALID_BIRTH_DATE', 'Nieprawidłowa data urodzenia.');
  }

  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  if (
    now.getUTCMonth() < birth.getUTCMonth() ||
    (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() < birth.getUTCDate())
  ) {
    age -= 1;
  }
  return age;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === '23505';
}

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post('/v1/auth/register', {
    config: { rateLimit: { max: 3, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = RegisterSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Dane rejestracyjne są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const input = parsed.data;
    const now = new Date();
    if (completedAge(input.birthDate, now) < config.compliancePolicy.minAgeYears) {
      throw new ApiError(403, 'AGE_RESTRICTED', 'Rejestracja wymaga ukończonych 18 lat.');
    }

    const passwordHash = await hashPassword(input.password);
    const serverSeed = randomBytes(32).toString('hex');
    const clientSeed = randomBytes(16).toString('hex');
    const serverSeedHash = sha256Hex(serverSeed);
    const seedCiphertext = encryptServerSeed(serverSeed);

    try {
      const account = await db.transaction(async (tx) => {
        const [createdUser] = await tx.insert(users).values({
          email: input.email,
          username: input.username,
          passwordHash,
          birthDate: input.birthDate,
          clientSeed
        }).returning({
          id: users.id,
          email: users.email,
          username: users.username
        });

        if (!createdUser) throw new Error('User insert did not return a row.');

        await tx.insert(wallets).values({
          userId: createdUser.id,
          currencyCode: 'CHIPS',
          balanceMinor: config.INITIAL_VIRTUAL_CHIPS
        });

        await tx.insert(playerControls).values({
          userId: createdUser.id,
          dailyLossLimitMinor: config.compliancePolicy.defaultDailyLossLimitMinor,
          sessionLimitMinutes: 240,
          playSessionStartedAt: now,
          lastActivityAt: now
        });

        const sessionExpiresAt = new Date(now.getTime() + 240 * 60_000);
        const [createdSession] = await tx.insert(authSessions).values({
          userId: createdUser.id,
          expiresAt: sessionExpiresAt
        }).returning({ id: authSessions.id });

        if (!createdSession) throw new Error('Auth session insert did not return a row.');

        await tx.insert(seedSessions).values({
          userId: createdUser.id,
          serverSeedCiphertext: seedCiphertext,
          serverSeedHash,
          clientSeed,
          nextNonce: 0,
          active: true
        });

        if (config.INITIAL_VIRTUAL_CHIPS > 0) {
          await tx.insert(ledgerEntries).values({
            userId: createdUser.id,
            entryType: 'WELCOME_GRANT',
            amountMinor: config.INITIAL_VIRTUAL_CHIPS,
            balanceAfterMinor: config.INITIAL_VIRTUAL_CHIPS
          });
        }

        return {
          ...createdUser,
          sessionId: createdSession.id,
          sessionExpiresAt
        };
      });

      const expiresInSeconds = Math.floor((account.sessionExpiresAt.getTime() - now.getTime()) / 1_000);
      const token = app.jwt.sign(
        { sub: account.id, sid: account.sessionId },
        { expiresIn: expiresInSeconds }
      );
      request.log.info({ event: 'account_registered', userId: account.id });
      return reply.code(201).send({
        user: { id: account.id, email: account.email, username: account.username },
        token,
        tokenType: 'Bearer',
        expiresInSeconds,
        wallet: {
          currencyCode: 'CHIPS',
          balanceMinor: config.INITIAL_VIRTUAL_CHIPS
        },
        fairness: { serverSeedHash, clientSeed }
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiError(409, 'ACCOUNT_ALREADY_EXISTS', 'E-mail lub nazwa użytkownika są już zajęte.');
      }
      throw error;
    }
  });

  app.post('/v1/auth/login', {
    config: { rateLimit: { max: 5, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = LoginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Dane logowania są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const [account] = await db
      .select()
      .from(users)
      .where(eq(users.email, parsed.data.email))
      .limit(1);

    const validPassword = await verifyPassword(
      parsed.data.password,
      account?.passwordHash ?? ''
    );

    if (!account || !validPassword || account.disabledAt) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Nieprawidłowy e-mail lub hasło.');
    }

    const sessionState = await db.transaction(async (tx) => {
      // Account lock serializes concurrent login, gameplay and control updates.
      const [lockedUser] = await tx
        .select({ id: users.id, disabledAt: users.disabledAt })
        .from(users)
        .where(eq(users.id, account.id))
        .for('update')
        .limit(1);
      if (!lockedUser || lockedUser.disabledAt) {
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Nieprawidłowy e-mail lub hasło.');
      }

      const now = new Date();
      const revokedSessions = await tx
        .update(authSessions)
        .set({ endedAt: now })
        .where(and(
          eq(authSessions.userId, account.id),
          isNull(authSessions.endedAt)
        ))
        .returning({ id: authSessions.id });

      const [controls] = await tx
        .select({
          sessionLimitMinutes: playerControls.sessionLimitMinutes,
          requestedSessionLimitMinutes: playerControls.requestedSessionLimitMinutes,
          sessionLimitIncreaseAvailableAt: playerControls.sessionLimitIncreaseAvailableAt,
          playSessionStartedAt: playerControls.playSessionStartedAt,
          lastActivityAt: playerControls.lastActivityAt
        })
        .from(playerControls)
        .where(eq(playerControls.userId, account.id))
        .for('update')
        .limit(1);

      if (!controls) {
        throw new ApiError(403, 'PLAYER_CONTROLS_MISSING', 'Nie można potwierdzić ustawień ochrony gracza.');
      }

      let sessionLimitMinutes = controls.sessionLimitMinutes;
      if (
        controls.requestedSessionLimitMinutes !== null &&
        controls.requestedSessionLimitMinutes !== undefined &&
        controls.sessionLimitIncreaseAvailableAt !== null &&
        controls.sessionLimitIncreaseAvailableAt !== undefined &&
        controls.sessionLimitIncreaseAvailableAt.getTime() <= now.getTime()
      ) {
        sessionLimitMinutes = controls.requestedSessionLimitMinutes;
        await tx
          .update(playerControls)
          .set({
            sessionLimitMinutes,
            requestedSessionLimitMinutes: null,
            sessionLimitIncreaseAvailableAt: null,
            updatedAt: now
          })
          .where(eq(playerControls.userId, account.id));
      }

      const playSession = resolvePlaySession({
        startedAt: controls.playSessionStartedAt,
        lastActivityAt: controls.lastActivityAt,
        now,
        limitMinutes: sessionLimitMinutes
      });
      if (playSession.expired) {
        throw new ApiError(403, 'SESSION_LIMIT_REACHED', 'Osiągnięto limit czasu gry. Przerwa jest wymagana przed kolejną sesją.');
      }

      if (playSession.idleResetApplied) {
        await tx
          .update(playerControls)
          .set({
            playSessionStartedAt: playSession.startedAt,
            lastActivityAt: now,
            updatedAt: now
          })
          .where(eq(playerControls.userId, account.id));
      }

      const sessionExpiresAt = playSession.expiresAt;

      const [createdSession] = await tx.insert(authSessions).values({
        userId: account.id,
        expiresAt: sessionExpiresAt
      }).returning({ id: authSessions.id });

      if (!createdSession) throw new Error('Auth session insert did not return a row.');
      return {
        session: createdSession,
        sessionExpiresAt,
        revokedSessionIds: revokedSessions.map((row) => row.id)
      };
    });

    await publishSessionRevocations(sessionState.revokedSessionIds);

    const sessionExpiresAt = sessionState.sessionExpiresAt;
    const expiresInSeconds = Math.floor((sessionExpiresAt.getTime() - Date.now()) / 1_000);
    if (expiresInSeconds <= 0) {
      await db
        .update(authSessions)
        .set({ endedAt: new Date() })
        .where(and(
          eq(authSessions.id, sessionState.session.id),
          eq(authSessions.userId, account.id),
          isNull(authSessions.endedAt)
        ));
      throw new ApiError(403, 'SESSION_LIMIT_REACHED', 'Osiągnięto limit czasu gry. Przerwa jest wymagana.');
    }
    const token = app.jwt.sign(
      { sub: account.id, sid: sessionState.session.id },
      { expiresIn: expiresInSeconds }
    );
    request.log.info({ event: 'account_login', userId: account.id });
    return reply.send({
      user: { id: account.id, email: account.email, username: account.username },
      token,
      tokenType: 'Bearer',
      expiresInSeconds
    });
  });

  app.post('/v1/auth/logout', {
    preHandler: app.authenticate
  }, async (request, reply) => {
    const now = new Date();
    const revoked = await db
      .update(authSessions)
      .set({ endedAt: now })
      .where(and(
        eq(authSessions.id, request.user.sid),
        eq(authSessions.userId, request.user.sub),
        isNull(authSessions.endedAt)
      ))
      .returning({ id: authSessions.id });
    await publishSessionRevocations(revoked.map((row) => row.id));
    return reply.code(204).send();
  });

  app.get('/v1/me', {
    preHandler: app.authenticate
  }, async (request, reply) => {
    const [account] = await db
      .select({
        id: users.id,
        email: users.email,
        username: users.username,
        birthDate: users.birthDate,
        createdAt: users.createdAt
      })
      .from(users)
      .where(eq(users.id, request.user.sub))
      .limit(1);

    if (!account) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Konto nie istnieje.');

    const [wallet] = await db
      .select({
        currencyCode: wallets.currencyCode,
        balanceMinor: wallets.balanceMinor
      })
      .from(wallets)
      .where(eq(wallets.userId, account.id))
      .limit(1);

    return reply.send({
      user: {
        id: account.id,
        email: account.email,
        username: account.username,
        birthDate: account.birthDate,
        createdAt: account.createdAt
      },
      wallet: wallet ?? null
    });
  });
}
