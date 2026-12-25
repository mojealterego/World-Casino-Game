import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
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
  playerControls,
  seedSessions,
  users,
  wallets
} from '../db/schema.ts';
import { hashPassword, verifyPassword } from '../security/password.ts';
import { encryptServerSeed } from '../security/seed-vault.ts';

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
          dailyLossLimitMinor: config.compliancePolicy.defaultDailyLossLimitMinor
        });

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

        return createdUser;
      });

      const token = app.jwt.sign({ sub: account.id });
      request.log.info({ event: 'account_registered', userId: account.id });
      return reply.code(201).send({
        user: { id: account.id, email: account.email, username: account.username },
        token,
        tokenType: 'Bearer',
        expiresInSeconds: 900,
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

    const token = app.jwt.sign({ sub: account.id });
    request.log.info({ event: 'account_login', userId: account.id });
    return reply.send({
      user: { id: account.id, email: account.email, username: account.username },
      token,
      tokenType: 'Bearer',
      expiresInSeconds: 900
    });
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
