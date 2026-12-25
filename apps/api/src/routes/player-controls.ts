import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import { UpdateLimitsSchema } from '@neuro/shared';
import { ApiError } from '../core/errors.ts';
import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { authSessions, playerControls, users } from '../db/schema.ts';
import { publishSessionRevocations } from '../infra/session-revocation.ts';

export async function registerPlayerControlRoutes(app: FastifyInstance): Promise<void> {
  app.get('/v1/player-controls', {
    preHandler: app.authenticate
  }, async (request, reply) => {
    const [controls] = await db
      .select()
      .from(playerControls)
      .where(eq(playerControls.userId, request.user.sub))
      .limit(1);

    if (!controls) {
      throw new ApiError(404, 'PLAYER_CONTROLS_NOT_FOUND', 'Nie znaleziono ustawień ochrony gracza.');
    }

    return reply.send({
      dailyLossLimitMinor: controls.dailyLossLimitMinor,
      requestedDailyLossLimitMinor: controls.requestedDailyLossLimitMinor,
      limitIncreaseAvailableAt: controls.limitIncreaseAvailableAt,
      sessionLimitMinutes: controls.sessionLimitMinutes,
      requestedSessionLimitMinutes: controls.requestedSessionLimitMinutes,
      sessionLimitIncreaseAvailableAt: controls.sessionLimitIncreaseAvailableAt,
      selfExcludedUntil: controls.selfExcludedUntil
    });
  });

  app.patch('/v1/player-controls', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 5, timeWindow: '1 hour' } }
  }, async (request, reply) => {
    const parsed = UpdateLimitsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Ustawienia ochrony gracza są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const input = parsed.data;
    const now = new Date();

    const updateResult = await db.transaction(async (tx) => {
      const revokedSessionIds: string[] = [];

      // Keep the global lock order consistent with login and game settlement:
      // user -> auth sessions -> player controls.
      const [lockedUser] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, request.user.sub))
        .for('update')
        .limit(1);
      if (!lockedUser) {
        throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Konto nie istnieje.');
      }

      const activeSessions = await tx
        .select({
          id: authSessions.id,
          createdAt: authSessions.createdAt,
          expiresAt: authSessions.expiresAt
        })
        .from(authSessions)
        .where(and(
          eq(authSessions.userId, request.user.sub),
          isNull(authSessions.endedAt)
        ))
        .for('update');

      const [current] = await tx
        .select()
        .from(playerControls)
        .where(eq(playerControls.userId, request.user.sub))
        .for('update')
        .limit(1);

      if (!current) {
        throw new ApiError(404, 'PLAYER_CONTROLS_NOT_FOUND', 'Nie znaleziono ustawień ochrony gracza.');
      }

      let dailyLossLimitMinor = current.dailyLossLimitMinor;
      let requestedDailyLossLimitMinor = current.requestedDailyLossLimitMinor;
      let limitIncreaseAvailableAt = current.limitIncreaseAvailableAt;

      if (input.dailyLossLimitMinor !== undefined) {
        if (input.dailyLossLimitMinor > config.compliancePolicy.defaultDailyLossLimitMinor) {
          throw new ApiError(400, 'LIMIT_ABOVE_POLICY', 'Limit przekracza maksymalny limit tej konfiguracji.');
        }
        if (input.dailyLossLimitMinor < current.dailyLossLimitMinor) {
          dailyLossLimitMinor = input.dailyLossLimitMinor;
          requestedDailyLossLimitMinor = null;
          limitIncreaseAvailableAt = null;
        } else if (input.dailyLossLimitMinor > current.dailyLossLimitMinor) {
          requestedDailyLossLimitMinor = input.dailyLossLimitMinor;
          limitIncreaseAvailableAt = new Date(
            now.getTime() + config.compliancePolicy.limitIncreaseCooldownHours * 60 * 60_000
          );
        } else {
          requestedDailyLossLimitMinor = null;
          limitIncreaseAvailableAt = null;
        }
      }

      let sessionLimitMinutes = current.sessionLimitMinutes;
      let requestedSessionLimitMinutes = current.requestedSessionLimitMinutes;
      let sessionLimitIncreaseAvailableAt = current.sessionLimitIncreaseAvailableAt;

      if (input.sessionLimitMinutes !== undefined) {
        if (input.sessionLimitMinutes < current.sessionLimitMinutes) {
          // A lower time limit takes effect immediately and can shorten tokens.
          sessionLimitMinutes = input.sessionLimitMinutes;
          requestedSessionLimitMinutes = null;
          sessionLimitIncreaseAvailableAt = null;

          const requestedExpiry = new Date(
            current.playSessionStartedAt.getTime() + sessionLimitMinutes * 60_000
          );
          for (const session of activeSessions) {
            const expiresAt = new Date(Math.min(session.expiresAt.getTime(), requestedExpiry.getTime()));
            if (expiresAt.getTime() <= now.getTime()) {
              await tx.update(authSessions)
                .set({ endedAt: now })
                .where(eq(authSessions.id, session.id));
              revokedSessionIds.push(session.id);
            } else {
              await tx.update(authSessions)
                .set({ expiresAt })
                .where(eq(authSessions.id, session.id));
            }
          }
        } else if (input.sessionLimitMinutes > current.sessionLimitMinutes) {
          // An increase is delayed. Current JWT expiries are never extended.
          requestedSessionLimitMinutes = input.sessionLimitMinutes;
          sessionLimitIncreaseAvailableAt = new Date(
            now.getTime() + config.compliancePolicy.limitIncreaseCooldownHours * 60 * 60_000
          );
        } else {
          // Re-sending the current value cancels a pending increase.
          requestedSessionLimitMinutes = null;
          sessionLimitIncreaseAvailableAt = null;
        }
      }

      let selfExcludedUntil = current.selfExcludedUntil;
      if (input.selfExcludeMinutes !== undefined) {
        const requestedEnd = new Date(now.getTime() + input.selfExcludeMinutes * 60_000);
        if (!selfExcludedUntil || requestedEnd.getTime() > selfExcludedUntil.getTime()) {
          selfExcludedUntil = requestedEnd;
        }

        for (const session of activeSessions) {
          await tx.update(authSessions)
            .set({ endedAt: now })
            .where(eq(authSessions.id, session.id));
          revokedSessionIds.push(session.id);
        }
      }

      await tx
        .update(playerControls)
        .set({
          dailyLossLimitMinor,
          requestedDailyLossLimitMinor,
          limitIncreaseAvailableAt,
          sessionLimitMinutes,
          requestedSessionLimitMinutes,
          sessionLimitIncreaseAvailableAt,
          selfExcludedUntil,
          updatedAt: now
        })
        .where(eq(playerControls.userId, request.user.sub));

      return {
        controls: {
          dailyLossLimitMinor,
          requestedDailyLossLimitMinor,
          limitIncreaseAvailableAt,
          sessionLimitMinutes,
          selfExcludedUntil
        },
        revokedSessionIds
      };
    });

    await publishSessionRevocations(updateResult.revokedSessionIds);
    request.log.info({ event: 'player_controls_updated', userId: request.user.sub });
    return reply.send(updateResult.controls);
  });
}
