import { createHash } from 'node:crypto';
import { and, desc, eq, isNull } from 'drizzle-orm';
import {
  getMaxSlotStakeForAge,
  isAgeEligible
} from '@neuro/shared';
import { sha256Hex } from '@neuro/game-engine';
import { ApiError } from '../core/errors.ts';
import { config } from '../config.ts';
import { db } from '../db/client.ts';
import {
  gameRounds,
  idempotencyRecords,
  ledgerEntries,
  authSessions,
  playerControls,
  playerDailyMetrics,
  playerInventory,
  realtimeOutbox,
  seedSessions,
  users,
  wallets
} from '../db/schema.ts';
import { decryptServerSeed } from '../security/seed-vault.ts';

type InventoryAward = {
  caseId: string;
  itemId: string;
  shardId: string;
  rarity: string;
};

type EngineExecution = {
  protocolVersion: string;
  betMinor: number;
  payoutMinor: number;
  result: Record<string, unknown>;
  inventory?: InventoryAward;
};

type GameRequest = {
  userId: string;
  sessionId: string;
  operation: string;
  gameType: string;
  idempotencyKey: string;
  request: unknown;
  execute: (context: {
    serverSeed: string;
    serverSeedHash: string;
    clientSeed: string;
    nonce: number;
  }) => EngineExecution;
};

export type GameResponse = {
  roundId: string;
  gameType: string;
  protocolVersion: string;
  nonce: number;
  serverSeedHash: string;
  clientSeed: string;
  betMinor: number;
  payoutMinor: number;
  netDeltaMinor: number;
  currencyCode: 'CHIPS';
  walletBalanceMinor: number;
  result: Record<string, unknown>;
};

function stableJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);

  if (Array.isArray(value)) {
    return '[' + value.map((entry) => stableJson(entry)).join(',') + ']';
  }

  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return '{' + keys.map((key) => {
      const entry = record[key];
      if (entry === undefined) {
        throw new ApiError(400, 'INVALID_REQUEST_BODY', 'Żądanie zawiera nieobsługiwane wartości.');
      }
      return JSON.stringify(key) + ':' + stableJson(entry);
    }).join(',') + '}';
  }

  throw new ApiError(400, 'INVALID_REQUEST_BODY', 'Żądanie zawiera nieobsługiwane wartości.');
}

function hashRequest(operation: string, request: unknown): string {
  return createHash('sha256').update(operation + ':' + stableJson(request), 'utf8').digest('hex');
}

function completedAge(birthDate: string, now: Date): number {
  const birth = new Date(birthDate + 'T00:00:00.000Z');
  if (Number.isNaN(birth.getTime()) || birth.getTime() > now.getTime()) {
    throw new ApiError(400, 'INVALID_BIRTH_DATE', 'Nieprawidłowa data urodzenia.');
  }

  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const birthdayHasPassed =
    now.getUTCMonth() > birth.getUTCMonth() ||
    (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() >= birth.getUTCDate());
  if (!birthdayHasPassed) age -= 1;
  return age;
}

function toJsonRecord(value: Record<string, unknown>): Record<string, unknown> {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new ApiError(500, 'INVALID_ENGINE_RESULT', 'Silnik zwrócił nieprawidłowy wynik.');
  }
  const parsed: unknown = JSON.parse(serialized);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError(500, 'INVALID_ENGINE_RESULT', 'Silnik zwrócił nieprawidłowy wynik.');
  }
  return parsed as Record<string, unknown>;
}

function assertSafeAmount(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(500, 'INVALID_ENGINE_AMOUNT', 'Silnik zwrócił nieprawidłowe rozliczenie: ' + field + '.');
  }
}

/**
 * Executes a virtual-chip game as one database transaction.
 * The player-controls row serializes each account's wallet, nonce, daily-limit
 * and minimum-spin-interval checks. Idempotency and ledger writes commit with
 * the round or not at all.
 */
export async function executeGameRound(input: GameRequest): Promise<GameResponse> {
  const requestHash = hashRequest(input.operation, input.request);
  const now = new Date();
  const metricDate = now.toISOString().slice(0, 10);

  return db.transaction(async (tx) => {
    const claimed = await tx
      .insert(idempotencyRecords)
      .values({
        userId: input.userId,
        key: input.idempotencyKey,
        operation: input.operation,
        requestHash,
        state: 'PROCESSING',
        response: null
      })
      .onConflictDoNothing()
      .returning({ id: idempotencyRecords.id });

    if (claimed.length === 0) {
      const [existing] = await tx
        .select()
        .from(idempotencyRecords)
        .where(and(
          eq(idempotencyRecords.userId, input.userId),
          eq(idempotencyRecords.key, input.idempotencyKey)
        ))
        .for('update')
        .limit(1);

      if (!existing) {
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Nie można rozstrzygnąć stanu żądania.');
      }
      if (existing.operation !== input.operation || existing.requestHash !== requestHash) {
        throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'Klucz idempotencji został użyty dla innego żądania.');
      }
      if (existing.state !== 'COMPLETED' || !existing.response) {
        throw new ApiError(409, 'REQUEST_IN_PROGRESS', 'Żądanie o tym kluczu jest nadal przetwarzane.');
      }
      return existing.response as GameResponse;
    }

    // Lock order is user -> auth session -> player controls -> wallet -> seed.
    // Login and protection updates use the same order to avoid row-lock deadlocks.
    const [user] = await tx
      .select()
      .from(users)
      .where(eq(users.id, input.userId))
      .for('update')
      .limit(1);
    if (!user || user.disabledAt) {
      throw new ApiError(403, 'ACCOUNT_UNAVAILABLE', 'Konto jest niedostępne.');
    }

    const [session] = await tx
      .select()
      .from(authSessions)
      .where(and(
        eq(authSessions.id, input.sessionId),
        eq(authSessions.userId, input.userId),
        isNull(authSessions.endedAt)
      ))
      .for('update')
      .limit(1);
    if (!session || session.endedAt || session.expiresAt.getTime() <= now.getTime()) {
      throw new ApiError(401, 'SESSION_EXPIRED', 'Sesja wygasła lub została unieważniona.');
    }
    const ageYears = completedAge(user.birthDate, now);
    if (!isAgeEligible(config.compliancePolicy, ageYears)) {
      throw new ApiError(403, 'AGE_RESTRICTED', 'Konto nie spełnia minimalnego wymogu wieku.');
    }

    const [controls] = await tx
      .select()
      .from(playerControls)
      .where(eq(playerControls.userId, input.userId))
      .for('update')
      .limit(1);
    if (!controls) {
      throw new ApiError(403, 'PLAYER_CONTROLS_MISSING', 'Nie można potwierdzić ustawień ochrony gracza.');
    }
    if (controls.selfExcludedUntil && controls.selfExcludedUntil.getTime() > now.getTime()) {
      throw new ApiError(403, 'SELF_EXCLUDED', 'Konto jest objęte samowykluczeniem.');
    }
    let effectiveDailyLossLimit = controls.dailyLossLimitMinor;
    if (
      controls.requestedDailyLossLimitMinor !== null &&
      controls.requestedDailyLossLimitMinor !== undefined &&
      controls.limitIncreaseAvailableAt !== null &&
      controls.limitIncreaseAvailableAt !== undefined &&
      controls.limitIncreaseAvailableAt.getTime() <= now.getTime()
    ) {
      effectiveDailyLossLimit = controls.requestedDailyLossLimitMinor;
      await tx
        .update(playerControls)
        .set({
          dailyLossLimitMinor: effectiveDailyLossLimit,
          requestedDailyLossLimitMinor: null,
          limitIncreaseAvailableAt: null,
          updatedAt: now
        })
        .where(eq(playerControls.userId, input.userId));
    }

    const [wallet] = await tx
      .select()
      .from(wallets)
      .where(eq(wallets.userId, input.userId))
      .for('update')
      .limit(1);
    if (!wallet || wallet.currencyCode !== 'CHIPS') {
      throw new ApiError(500, 'VIRTUAL_WALLET_UNAVAILABLE', 'Portfel wirtualny jest niedostępny.');
    }

    const [activeSeed] = await tx
      .select()
      .from(seedSessions)
      .where(and(eq(seedSessions.userId, input.userId), eq(seedSessions.active, true)))
      .for('update')
      .limit(1);
    if (!activeSeed) {
      throw new ApiError(503, 'FAIRNESS_SESSION_UNAVAILABLE', 'Sesja Provably Fair jest niedostępna.');
    }
    if (!Number.isSafeInteger(activeSeed.nextNonce) || activeSeed.nextNonce < 0 ||
        activeSeed.nextNonce >= Number.MAX_SAFE_INTEGER) {
      throw new ApiError(503, 'FAIRNESS_NONCE_EXHAUSTED', 'Sesja Provably Fair wymaga rotacji.');
    }

    const [lastRound] = await tx
      .select({ createdAt: gameRounds.createdAt })
      .from(gameRounds)
      .where(eq(gameRounds.userId, input.userId))
      .orderBy(desc(gameRounds.createdAt))
      .limit(1);

    if (
      lastRound &&
      now.getTime() - lastRound.createdAt.getTime() < config.compliancePolicy.minSpinIntervalMs
    ) {
      throw new ApiError(429, 'GAME_COOLDOWN', 'Odczekaj przed rozpoczęciem kolejnej rundy.');
    }

    const [dailyMetric] = await tx
      .select()
      .from(playerDailyMetrics)
      .where(and(
        eq(playerDailyMetrics.userId, input.userId),
        eq(playerDailyMetrics.metricDate, metricDate)
      ))
      .for('update')
      .limit(1);

    const lossSoFar = dailyMetric?.lossMinor ?? 0;
    const dailyRemaining = Math.max(0, Math.min(
      effectiveDailyLossLimit,
      config.compliancePolicy.defaultDailyLossLimitMinor
    ) - lossSoFar);

    const serverSeed = decryptServerSeed(activeSeed.serverSeedCiphertext);
    if (sha256Hex(serverSeed) !== activeSeed.serverSeedHash) {
      throw new ApiError(503, 'FAIRNESS_COMMITMENT_MISMATCH', 'Nie można potwierdzić zobowiązania Provably Fair.');
    }

    const nonce = activeSeed.nextNonce;
    const execution = input.execute({
      serverSeed,
      serverSeedHash: activeSeed.serverSeedHash,
      clientSeed: activeSeed.clientSeed,
      nonce
    });

    assertSafeAmount(execution.betMinor, 'betMinor');
    assertSafeAmount(execution.payoutMinor, 'payoutMinor');
    if (execution.betMinor < 1) {
      throw new ApiError(500, 'INVALID_ENGINE_AMOUNT', 'Stawka musi być dodatnią liczbą całkowitą.');
    }

    const policyStakeLimit = getMaxSlotStakeForAge(config.compliancePolicy, ageYears);
    if (execution.betMinor > policyStakeLimit) {
      throw new ApiError(400, 'STAKE_LIMIT_EXCEEDED', 'Łączna stawka przekracza limit konta.');
    }
    if (execution.betMinor > dailyRemaining) {
      throw new ApiError(403, 'DAILY_LOSS_LIMIT', 'Stawka przekracza pozostały dzienny limit ochronny.');
    }
    if (wallet.balanceMinor < execution.betMinor) {
      throw new ApiError(409, 'INSUFFICIENT_VIRTUAL_CHIPS', 'Niewystarczające saldo NeuroChips.');
    }

    const netDeltaMinor = execution.payoutMinor - execution.betMinor;
    if (!Number.isSafeInteger(netDeltaMinor)) {
      throw new ApiError(500, 'INVALID_ENGINE_AMOUNT', 'Wynik przekracza bezpieczny zakres rozliczenia.');
    }
    const balanceAfterStake = wallet.balanceMinor - execution.betMinor;
    const balanceAfterRound = balanceAfterStake + execution.payoutMinor;
    if (!Number.isSafeInteger(balanceAfterRound) || balanceAfterRound < 0) {
      throw new ApiError(500, 'INVALID_WALLET_BALANCE', 'Silnik wygenerował nieprawidłowe saldo.');
    }

    const lossDelta = Math.max(0, -netDeltaMinor);
    if (lossSoFar + lossDelta > Math.min(
      effectiveDailyLossLimit,
      config.compliancePolicy.defaultDailyLossLimitMinor
    )) {
      throw new ApiError(403, 'DAILY_LOSS_LIMIT', 'Runda przekroczyłaby dzienny limit ochronny.');
    }

    const [round] = await tx
      .insert(gameRounds)
      .values({
        userId: input.userId,
        gameType: input.gameType,
        protocolVersion: execution.protocolVersion,
        seedSessionId: activeSeed.id,
        nonce,
        serverSeedHash: activeSeed.serverSeedHash,
        clientSeed: activeSeed.clientSeed,
        betMinor: execution.betMinor,
        payoutMinor: execution.payoutMinor,
        netDeltaMinor,
        result: toJsonRecord(execution.result)
      })
      .returning({ id: gameRounds.id });

    if (!round) {
      throw new ApiError(500, 'ROUND_PERSISTENCE_FAILED', 'Nie udało się zapisać rundy.');
    }

    await tx
      .update(wallets)
      .set({ balanceMinor: balanceAfterRound, updatedAt: now })
      .where(eq(wallets.userId, input.userId));

    await tx.insert(ledgerEntries).values({
      userId: input.userId,
      roundId: round.id,
      entryType: 'GAME_STAKE',
      amountMinor: -execution.betMinor,
      balanceAfterMinor: balanceAfterStake
    });

    if (execution.payoutMinor > 0) {
      await tx.insert(ledgerEntries).values({
        userId: input.userId,
        roundId: round.id,
        entryType: 'GAME_PAYOUT',
        amountMinor: execution.payoutMinor,
        balanceAfterMinor: balanceAfterRound
      });
    }

    if (execution.inventory) {
      await tx.insert(playerInventory).values({
        userId: input.userId,
        roundId: round.id,
        caseId: execution.inventory.caseId,
        itemId: execution.inventory.itemId,
        shardId: execution.inventory.shardId,
        rarity: execution.inventory.rarity
      });
    }

    if (dailyMetric) {
      await tx
        .update(playerDailyMetrics)
        .set({ lossMinor: lossSoFar + lossDelta, updatedAt: now })
        .where(eq(playerDailyMetrics.id, dailyMetric.id));
    } else {
      await tx.insert(playerDailyMetrics).values({
        userId: input.userId,
        metricDate,
        lossMinor: lossDelta
      });
    }

    await tx
      .update(seedSessions)
      .set({ nextNonce: nonce + 1 })
      .where(eq(seedSessions.id, activeSeed.id));

    const response: GameResponse = {
      roundId: round.id,
      gameType: input.gameType,
      protocolVersion: execution.protocolVersion,
      nonce,
      serverSeedHash: activeSeed.serverSeedHash,
      clientSeed: activeSeed.clientSeed,
      betMinor: execution.betMinor,
      payoutMinor: execution.payoutMinor,
      netDeltaMinor,
      currencyCode: 'CHIPS',
      walletBalanceMinor: balanceAfterRound,
      result: toJsonRecord(execution.result)
    };

    await tx.insert(realtimeOutbox).values({
      userId: input.userId,
      eventType: 'game:result',
      payload: toJsonRecord({
        roundId: response.roundId,
        gameType: response.gameType,
        protocolVersion: response.protocolVersion,
        nonce: response.nonce,
        serverSeedHash: response.serverSeedHash,
        clientSeed: response.clientSeed,
        betMinor: response.betMinor,
        payoutMinor: response.payoutMinor,
        netDeltaMinor: response.netDeltaMinor,
        currencyCode: response.currencyCode,
        walletBalanceMinor: response.walletBalanceMinor,
        result: response.result
      })
    });

    await tx
      .update(idempotencyRecords)
      .set({ state: 'COMPLETED', response: response as unknown as Record<string, unknown> })
      .where(and(
        eq(idempotencyRecords.userId, input.userId),
        eq(idempotencyRecords.key, input.idempotencyKey)
      ));

    return response;
  });
}
