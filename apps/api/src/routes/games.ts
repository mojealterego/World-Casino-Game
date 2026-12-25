import type { FastifyInstance } from 'fastify';
import { desc, eq } from 'drizzle-orm';
import {
  CrashBetSchema,
  CrashCashoutSchema,
  OpenCaseSchema,
  SpinCascadeSchema,
  SpinRouletteSchema
} from '@neuro/shared';
import {
  calculateCrashPayoutMinor,
  computeCrashPoint,
  openNeuralCase,
  spinNeuroCascade,
  spinQuantumRoulette
} from '@neuro/game-engine';
import { executeGameRound } from '../services/game-service.ts';
import { crashGameLoop } from '../realtime/crashLoop.ts';
import { db } from '../db/client.ts';
import { crashBets, crashRounds } from '../db/schema.ts';

export async function registerGameRoutes(app: FastifyInstance): Promise<void> {
  app.get('/v1/games/synapse-crash/history', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const rows = await db.select({
      betId: crashBets.id,
      protocolVersion: crashRounds.protocolVersion,
      roundNumber: crashRounds.roundNumber,
      phase: crashRounds.phase,
      committedHash: crashRounds.commitmentHash,
      revealedServerSeed: crashRounds.revealedServerSeed,
      publicSalt: crashRounds.publicSalt,
      crashPointCents: crashRounds.crashPointCents,
      betMinor: crashBets.betMinor,
      autoCashoutCents: crashBets.autoCashoutCents,
      cashoutCents: crashBets.cashoutCents,
      payoutMinor: crashBets.payoutMinor,
      status: crashBets.status,
      balanceAfterBetMinor: crashBets.balanceAfterBetMinor,
      balanceAfterSettlementMinor: crashBets.balanceAfterSettlementMinor,
      placedAt: crashBets.placedAt,
      settledAt: crashBets.settledAt
    })
      .from(crashBets)
      .innerJoin(crashRounds, eq(crashRounds.id, crashBets.roundId))
      .where(eq(crashBets.userId, request.user.sub))
      .orderBy(desc(crashBets.placedAt))
      .limit(50);

    return reply.send({
      bets: rows.map((row) => ({
        ...row,
        crashPoint: row.crashPointCents === null ? null : row.crashPointCents / 100,
        autoCashoutMultiplier: row.autoCashoutCents === null ? null : row.autoCashoutCents / 100,
        cashoutMultiplier: row.cashoutCents === null ? null : row.cashoutCents / 100
      }))
    });
  });

  app.get('/v1/games/synapse-crash/live', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 60, timeWindow: '1 minute' } }
  }, async (_request, reply) => {
    return reply.send(await crashGameLoop.getPublicState());
  });

  app.post('/v1/games/synapse-crash/live/bet', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = CrashBetSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Parametry zakładu Live Synapse Crash są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const result = await crashGameLoop.placeBet({
      userId: request.user.sub,
      sessionId: request.user.sid,
      betMinor: parsed.data.betMinor,
      idempotencyKey: parsed.data.idempotencyKey,
      ...(parsed.data.autoCashoutMultiplier === undefined
        ? {}
        : { autoCashoutMultiplier: parsed.data.autoCashoutMultiplier })
    });
    // This signed capability only authorizes settlement of this single bet.
    // It remains usable if the gameplay session expires or is revoked.
    const cashoutToken = app.jwt.sign({
      sub: request.user.sub,
      scope: 'synapse-crash:cashout',
      betId: result.betId
    }, { expiresIn: '10m' });
    return reply.code(201).send({ ...result, cashoutToken });
  });

  app.post('/v1/games/synapse-crash/live/cashout', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = CrashCashoutSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Dane tokenu cashout są nieprawidłowe.'
        }
      });
    }

    let claims: { sub: string; scope: string; betId: string };
    try {
      claims = app.jwt.verify<{ sub: string; scope: string; betId: string }>(
        parsed.data.cashoutToken
      );
    } catch {
      return reply.code(401).send({
        error: { code: 'INVALID_CRASH_CASHOUT_TOKEN', message: 'Token wypłaty jest nieprawidłowy lub wygasł.' }
      });
    }

    if (
      claims.scope !== 'synapse-crash:cashout' ||
      claims.betId !== parsed.data.betId ||
      typeof claims.sub !== 'string' ||
      claims.sub.length === 0
    ) {
      return reply.code(401).send({
        error: { code: 'INVALID_CRASH_CASHOUT_TOKEN', message: 'Token nie uprawnia do wypłaty tego zakładu.' }
      });
    }

    return reply.send(await crashGameLoop.cashout(claims.sub, claims.betId));
  });

  app.post('/v1/games/synapse-crash/auto-bet', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = CrashBetSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Parametry Synapse Crash są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }
    const autoCashoutMultiplier = parsed.data.autoCashoutMultiplier;
    if (autoCashoutMultiplier === undefined) {
      return reply.code(400).send({
        error: {
          code: 'AUTO_CASHOUT_REQUIRED',
          message: 'Ten endpoint obsługuje wyłącznie automatyczne wyjście z rundy.'
        }
      });
    }

    const input = parsed.data;
    const response = await executeGameRound({
      userId: request.user.sub,
      sessionId: request.user.sid,
      operation: 'SYNAPSE_CRASH_AUTO_BET',
      gameType: 'SYNAPSE_CRASH',
      idempotencyKey: input.idempotencyKey,
      request: {
        betMinor: input.betMinor,
        autoCashoutMultiplier
      },
      execute: ({ serverSeed, serverSeedHash, clientSeed, nonce }) => {
        const publicSalt = clientSeed + ':' + nonce;
        const crashPoint = computeCrashPoint(serverSeed, publicSalt);
        const cashedOut = autoCashoutMultiplier < crashPoint;
        const payoutMinor = cashedOut
          ? calculateCrashPayoutMinor(input.betMinor, autoCashoutMultiplier)
          : 0;

        return {
          protocolVersion: 'SYNAPSE_CRASH_V1_AUTO',
          betMinor: input.betMinor,
          payoutMinor,
          result: {
            protocolVersion: 'SYNAPSE_CRASH_V1_AUTO',
            serverSeedHash,
            clientSeed,
            nonce,
            publicSalt,
            crashPoint,
            autoCashoutMultiplier,
            cashedOut,
            declaredRtpPct: 98
          }
        };
      }
    });

    return reply.send(response);
  });

  app.post('/v1/games/neuro-cascade/spin', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = SpinCascadeSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Parametry Neuro-Cascade są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const input = parsed.data;
    const response = await executeGameRound({
      userId: request.user.sub,
      sessionId: request.user.sid,
      operation: 'NEURO_CASCADE_SPIN',
      gameType: 'NEURO_CASCADE',
      idempotencyKey: input.idempotencyKey,
      request: { betMinor: input.betMinor },
      execute: ({ serverSeed, clientSeed, nonce }) => {
        const result = spinNeuroCascade(serverSeed, clientSeed, nonce, input.betMinor);
        return {
          protocolVersion: 'NEURO_CASCADE_V1',
          betMinor: input.betMinor,
          payoutMinor: result.payoutMinor,
          result: result as unknown as Record<string, unknown>
        };
      }
    });

    return reply.send(response);
  });

  app.post('/v1/games/quantum-roulette/spin', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = SpinRouletteSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Zakłady Quantum Roulette są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const input = parsed.data;
    const response = await executeGameRound({
      userId: request.user.sub,
      sessionId: request.user.sid,
      operation: 'QUANTUM_ROULETTE_SPIN',
      gameType: 'QUANTUM_ROULETTE',
      idempotencyKey: input.idempotencyKey,
      request: { bets: input.bets },
      execute: ({ serverSeed, clientSeed, nonce }) => {
        const result = spinQuantumRoulette(serverSeed, clientSeed, nonce, input.bets);
        return {
          protocolVersion: 'QUANTUM_ROULETTE_V1',
          betMinor: result.totalBetMinor,
          payoutMinor: result.totalPayoutMinor,
          result: result as unknown as Record<string, unknown>
        };
      }
    });

    return reply.send(response);
  });

  app.post('/v1/games/neural-cases/open', {
    preHandler: app.authenticate,
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } }
  }, async (request, reply) => {
    const parsed = OpenCaseSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Parametry Neural Cases są nieprawidłowe.',
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message
          }))
        }
      });
    }

    const input = parsed.data;
    const response = await executeGameRound({
      userId: request.user.sub,
      sessionId: request.user.sid,
      operation: 'NEURAL_CASE_OPEN',
      gameType: 'NEURAL_CASES',
      idempotencyKey: input.idempotencyKey,
      request: { caseId: input.caseId },
      execute: ({ serverSeed, clientSeed, nonce }) => {
        const result = openNeuralCase(serverSeed, clientSeed, nonce, input.caseId);
        return {
          protocolVersion: result.protocolVersion,
          betMinor: result.priceMinor,
          payoutMinor: result.chipRewardMinor,
          result: result as unknown as Record<string, unknown>,
          inventory: {
            caseId: result.caseId,
            itemId: result.wonItem.itemId,
            shardId: result.wonItem.shardId,
            rarity: result.wonItem.rarity
          }
        };
      }
    });

    return reply.send(response);
  });
}
