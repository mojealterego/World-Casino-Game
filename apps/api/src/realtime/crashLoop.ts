import { randomBytes, randomUUID } from 'node:crypto';
import {
  and,
  count,
  desc,
  eq,
  isNull,
  lt,
  lte
} from 'drizzle-orm';
import {
  calculateCrashPayoutMinor,
  computeCrashPoint,
  multiplierAtElapsedMs,
  sha256Hex
} from '@neuro/game-engine';
import {
  getMaxSlotStakeForAge,
  isAgeEligible
} from '@neuro/shared';
import { ApiError } from '../core/errors.ts';
import { calculateCompletedAge } from '../core/age.ts';
import { calculateVirtualSettlement } from '../core/settlement.ts';
import { createRequestHash } from '../core/request-hash.ts';
import { resolvePlaySession } from '../core/play-session.ts';
import { config } from '../config.ts';
import { db } from '../db/client.ts';
import {
  authSessions,
  crashBets,
  crashGameState,
  crashRounds,
  ledgerEntries,
  playerControls,
  playerDailyMetrics,
  users,
  wallets
} from '../db/schema.ts';
import { encryptServerSeed, decryptServerSeed } from '../security/seed-vault.ts';

export type CrashPhase = 'BETTING' | 'FLYING' | 'CRASHED';

export interface CrashPublicState {
  protocolVersion: string;
  roundNumber: number;
  phase: CrashPhase;
  multiplier: number;
  countdownMs: number;
  committedHash: string;
  publicSalt: string;
  revealedServerSeed?: string;
  crashPoint?: number;
  activeBets: Array<{
    username: string;
    betMinor: number;
    cashedOutAt?: number;
    payoutMinor?: number;
  }>;
  history: Array<{
    protocolVersion: string;
    roundNumber: number;
    crashPoint: number;
    serverSeed: string;
    commitmentHash: string;
    publicSalt: string;
  }>;
}

export interface CrashBetInput {
  userId: string;
  sessionId: string;
  betMinor: number;
  idempotencyKey: string;
  autoCashoutMultiplier?: number;
}

export interface CrashBetResult {
  betId: string;
  roundNumber: number;
  balanceMinor: number;
  betMinor: number;
  status: 'PLACED' | 'CASHED_OUT' | 'LOST';
}

export interface CrashCashoutResult {
  betId: string;
  roundNumber: number;
  cashedOutAt: number;
  payoutMinor: number;
  balanceMinor: number;
  alreadySettled: boolean;
}

export function toPublicCrashBetEntries(
  rows: ReadonlyArray<{
    betMinor: number;
    cashoutCents: number | null;
    payoutMinor: number;
    status: string;
  }>
): CrashPublicState['activeBets'] {
  return rows.map((bet, index) => {
    const item: CrashPublicState['activeBets'][number] = {
      username: 'Gracz ' + String(index + 1).padStart(2, '0'),
      betMinor: bet.betMinor
    };
    if (bet.cashoutCents !== null) item.cashedOutAt = toPublicMultiplier(bet.cashoutCents);
    if (bet.status === 'CASHED_OUT') item.payoutMinor = bet.payoutMinor;
    return item;
  });
}

interface CrashStateEmitter {
  to(room: string): {
    emit(event: 'crash:state', payload: CrashPublicState): unknown;
  };
}

const GLOBAL_STATE_ID = 1;
const BETTING_DURATION_MS = 6_000;
const POST_CRASH_PAUSE_MS = 3_500;
const TICK_INTERVAL_MS = 100;
const COORDINATOR_LEASE_MS = 30_000;
const MAX_BETS_PER_ROUND = 500;
const MAX_CRASH_CENTS = 1_000_000;
const CRASH_ROOM = 'game:synapse-crash';
const LIVE_CRASH_PROTOCOL = 'SYNAPSE_CRASH_LIVE_V1';
const SERVER_SEED_PATTERN = /^[0-9a-f]{64}$/;
const PUBLIC_SALT_PATTERN = /^[0-9a-f]{32}$/;

export function computeLiveCrashCommitmentHash(
  serverSeed: string,
  publicSalt: string,
  protocolVersion = LIVE_CRASH_PROTOCOL
): string {
  if (
    protocolVersion !== LIVE_CRASH_PROTOCOL ||
    typeof serverSeed !== 'string' ||
    !SERVER_SEED_PATTERN.test(serverSeed) ||
    typeof publicSalt !== 'string' ||
    !PUBLIC_SALT_PATTERN.test(publicSalt)
  ) {
    throw new TypeError('Live Crash commitment inputs or protocol version are unsupported.');
  }
  return sha256Hex(protocolVersion + ':' + serverSeed + ':' + publicSalt);
}


export function normalizeCrashMultiplierCents(value: number, field = 'multiplier'): number {
  if (!Number.isFinite(value) || value < 1 || value > 10_000) {
    throw new ApiError(400, 'INVALID_CRASH_MULTIPLIER', 'Nieprawidłowy mnożnik ' + field + '.');
  }
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents) || cents < 100 || cents > MAX_CRASH_CENTS) {
    throw new ApiError(400, 'INVALID_CRASH_MULTIPLIER', 'Mnożnik wykracza poza obsługiwany zakres.');
  }
  return cents;
}

export function getCrashMultiplierCents(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new RangeError('elapsedMs must be a finite non-negative number.');
  }
  return Math.max(100, Math.floor(multiplierAtElapsedMs(elapsedMs) * 100 + 1e-8));
}

function assertSafeBalance(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(500, 'INVALID_WALLET_BALANCE', 'Saldo portfela przekracza bezpieczny zakres.');
  }
}

function toPublicMultiplier(cents: number): number {
  return cents / 100;
}

export function resolveCrashCashoutCents(input: {
  automatic: boolean;
  configuredAutoCashoutCents: number | null;
  automaticMultiplierCents?: number;
  currentMultiplierCents: number;
  crashPointCents: number;
}): number {
  const {
    automatic,
    configuredAutoCashoutCents,
    automaticMultiplierCents,
    currentMultiplierCents,
    crashPointCents
  } = input;

  if (
    !Number.isSafeInteger(currentMultiplierCents) ||
    !Number.isSafeInteger(crashPointCents) ||
    currentMultiplierCents < 100 ||
    crashPointCents < 100 ||
    crashPointCents > MAX_CRASH_CENTS
  ) {
    throw new ApiError(500, 'INVALID_CRASH_SETTLEMENT_STATE', 'Nieprawidłowy stan rozliczenia Crash.');
  }

  if (automatic) {
    if (
      automaticMultiplierCents === undefined ||
      !Number.isSafeInteger(automaticMultiplierCents) ||
      configuredAutoCashoutCents !== automaticMultiplierCents ||
      automaticMultiplierCents < 101 ||
      automaticMultiplierCents >= crashPointCents ||
      automaticMultiplierCents > currentMultiplierCents
    ) {
      throw new ApiError(409, 'CRASH_AUTO_CASHOUT_NOT_READY', 'Automatyczny cashout nie osiągnął jeszcze progu.');
    }
    return automaticMultiplierCents;
  }

  if (currentMultiplierCents >= crashPointCents) {
    throw new ApiError(409, 'CRASH_ALREADY_CRASHED', 'Runda właśnie uległa krachowi.');
  }

  return configuredAutoCashoutCents !== null &&
    configuredAutoCashoutCents <= currentMultiplierCents &&
    configuredAutoCashoutCents < crashPointCents
    ? configuredAutoCashoutCents
    : currentMultiplierCents;
}

export class CrashGameLoop {
  private readonly coordinatorId = randomUUID();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private tickInFlight: Promise<void> | null = null;
  private io: CrashStateEmitter | null = null;

  public async start(io: CrashStateEmitter): Promise<void> {
    if (this.running) return;
    this.io = io;
    this.running = true;

    await db.insert(crashGameState)
      .values({ id: GLOBAL_STATE_ID, nextRoundNumber: 1 })
      .onConflictDoNothing();

    await this.runTick();
    this.schedule(0);
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.tickInFlight) await this.tickInFlight;

    await db.update(crashGameState)
      .set({ coordinatorId: null, leaseUntil: new Date(), updatedAt: new Date() })
      .where(and(
        eq(crashGameState.id, GLOBAL_STATE_ID),
        eq(crashGameState.coordinatorId, this.coordinatorId)
      ));

    this.io = null;
  }

  public async getPublicState(): Promise<CrashPublicState> {
    const [state] = await db.select()
      .from(crashGameState)
      .where(eq(crashGameState.id, GLOBAL_STATE_ID))
      .limit(1);

    if (!state?.activeRoundId) {
      throw new ApiError(503, 'CRASH_ROUND_UNAVAILABLE', 'Runda Synapse Crash nie jest jeszcze gotowa.');
    }

    const [round] = await db.select()
      .from(crashRounds)
      .where(eq(crashRounds.id, state.activeRoundId))
      .limit(1);

    if (!round) {
      throw new ApiError(503, 'CRASH_ROUND_UNAVAILABLE', 'Nie znaleziono aktywnej rundy Synapse Crash.');
    }

    const now = Date.now();
    const elapsed = Math.max(0, now - round.phaseStartedAt.getTime());
    let multiplier = 1;
    let countdownMs = 0;
    let crashPoint: number | undefined;

    if (round.phase === 'BETTING') {
      countdownMs = Math.max(0, BETTING_DURATION_MS - elapsed);
    } else if (round.phase === 'FLYING') {
      const seed = decryptServerSeed(round.serverSeedCiphertext);
      if (computeLiveCrashCommitmentHash(seed, round.publicSalt, round.protocolVersion) !== round.commitmentHash) {
        throw new ApiError(503, 'CRASH_COMMITMENT_MISMATCH', 'Nie można potwierdzić zobowiązania rundy Crash.');
      }
      const point = computeCrashPoint(seed, round.publicSalt);
      multiplier = Math.min(multiplierAtElapsedMs(elapsed), point);
    } else {
      const revealedSeed = round.revealedServerSeed;
      if (
        !revealedSeed ||
        computeLiveCrashCommitmentHash(revealedSeed, round.publicSalt) !== round.commitmentHash
      ) {
        throw new ApiError(503, 'CRASH_REVEAL_COMMITMENT_MISMATCH', 'Ujawniony seed rundy nie pasuje do commitmentu.');
      }

      const verifiedCrashPointCents = normalizeCrashMultiplierCents(
        computeCrashPoint(revealedSeed, round.publicSalt),
        'crashPoint'
      );
      if (verifiedCrashPointCents !== round.crashPointCents) {
        throw new ApiError(503, 'CRASH_REVEAL_RESULT_MISMATCH', 'Zapisany punkt krachu nie zgadza się z wynikiem Provably Fair.');
      }

      multiplier = verifiedCrashPointCents / 100;
      crashPoint = multiplier;
    }

    const activeBets = await db.select({
      betMinor: crashBets.betMinor,
      cashoutCents: crashBets.cashoutCents,
      payoutMinor: crashBets.payoutMinor,
      status: crashBets.status
    })
      .from(crashBets)
      .where(eq(crashBets.roundId, round.id))
      .orderBy(crashBets.placedAt)
      .limit(MAX_BETS_PER_ROUND);

    const historyRows = await db.select({
      protocolVersion: crashRounds.protocolVersion,
      roundNumber: crashRounds.roundNumber,
      crashPointCents: crashRounds.crashPointCents,
      revealedServerSeed: crashRounds.revealedServerSeed,
      commitmentHash: crashRounds.commitmentHash,
      publicSalt: crashRounds.publicSalt
    })
      .from(crashRounds)
      .where(eq(crashRounds.phase, 'CRASHED'))
      .orderBy(desc(crashRounds.roundNumber))
      .limit(12);

    const history = historyRows.map((entry) => ({
      protocolVersion: entry.protocolVersion,
      roundNumber: entry.roundNumber,
      crashPoint: (entry.crashPointCents ?? 100) / 100,
      serverSeed: entry.revealedServerSeed ?? '',
      commitmentHash: entry.commitmentHash,
      publicSalt: entry.publicSalt
    }));

    const result: CrashPublicState = {
      protocolVersion: round.protocolVersion,
      roundNumber: round.roundNumber,
      phase: round.phase as CrashPhase,
      multiplier,
      countdownMs,
      committedHash: round.commitmentHash,
      publicSalt: round.publicSalt,
      // Never publish account usernames in the global game room.
      activeBets: toPublicCrashBetEntries(activeBets),
      history
    };

    if (round.phase === 'CRASHED') {
      if (round.revealedServerSeed) result.revealedServerSeed = round.revealedServerSeed;
      if (crashPoint !== undefined) result.crashPoint = crashPoint;
    }

    return result;
  }

  public async placeBet(input: CrashBetInput): Promise<CrashBetResult> {
    if (
      !Number.isSafeInteger(input.betMinor) ||
      input.betMinor < 100 ||
      input.betMinor > 100_000 ||
      typeof input.idempotencyKey !== 'string' ||
      input.idempotencyKey.length < 16 ||
      input.idempotencyKey.length > 128 ||
      !/^[A-Za-z0-9._:-]+$/.test(input.idempotencyKey)
    ) {
      throw new ApiError(400, 'INVALID_CRASH_BET', 'Parametry zakładu Synapse Crash są nieprawidłowe.');
    }

    const autoCashoutCents = input.autoCashoutMultiplier === undefined
      ? null
      : normalizeCrashMultiplierCents(input.autoCashoutMultiplier, 'autoCashoutMultiplier');

    if (autoCashoutCents !== null && autoCashoutCents < 101) {
      throw new ApiError(400, 'INVALID_CRASH_MULTIPLIER', 'Automatyczny cashout musi wynosić co najmniej 1,01x.');
    }

    const requestHash = createRequestHash('SYNAPSE_CRASH_LIVE_BET', {
      betMinor: input.betMinor,
      autoCashoutCents
    });

    return db.transaction(async (tx) => {
      const [user] = await tx.select()
        .from(users)
        .where(eq(users.id, input.userId))
        .for('update')
        .limit(1);

      if (!user || user.disabledAt) {
        throw new ApiError(403, 'ACCOUNT_UNAVAILABLE', 'Konto jest niedostępne.');
      }

      const [session] = await tx.select()
        .from(authSessions)
        .where(and(
          eq(authSessions.id, input.sessionId),
          eq(authSessions.userId, input.userId),
          isNull(authSessions.endedAt)
        ))
        .for('update')
        .limit(1);

      const sessionCheckedAt = new Date();
      if (!session || session.expiresAt.getTime() <= sessionCheckedAt.getTime()) {
        throw new ApiError(401, 'SESSION_EXPIRED', 'Sesja wygasła lub została unieważniona.');
      }

      const [previousRequest] = await tx.select()
        .from(crashBets)
        .where(and(
          eq(crashBets.userId, input.userId),
          eq(crashBets.idempotencyKey, input.idempotencyKey)
        ))
        .for('update')
        .limit(1);

      if (previousRequest) {
        if (previousRequest.requestHash !== requestHash) {
          throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'Klucz idempotencji został użyty dla innego zakładu.');
        }
        const [previousRound] = await tx.select({ roundNumber: crashRounds.roundNumber })
          .from(crashRounds)
          .where(eq(crashRounds.id, previousRequest.roundId))
          .limit(1);
        return {
          betId: previousRequest.id,
          roundNumber: previousRound?.roundNumber ?? 0,
          balanceMinor: previousRequest.balanceAfterBetMinor,
          betMinor: previousRequest.betMinor,
          status: previousRequest.status as CrashBetResult['status']
        };
      }

      const [controls] = await tx.select()
        .from(playerControls)
        .where(eq(playerControls.userId, input.userId))
        .for('update')
        .limit(1);

      if (!controls) {
        throw new ApiError(403, 'PLAYER_CONTROLS_MISSING', 'Nie można potwierdzić ustawień ochrony gracza.');
      }

      const [wallet] = await tx.select()
        .from(wallets)
        .where(eq(wallets.userId, input.userId))
        .for('update')
        .limit(1);

      if (!wallet || wallet.currencyCode !== 'CHIPS') {
        throw new ApiError(500, 'VIRTUAL_WALLET_UNAVAILABLE', 'Portfel wirtualny jest niedostępny.');
      }

      const [state] = await tx.select()
        .from(crashGameState)
        .where(eq(crashGameState.id, GLOBAL_STATE_ID))
        .for('update')
        .limit(1);

      if (!state?.activeRoundId) {
        throw new ApiError(503, 'CRASH_ROUND_UNAVAILABLE', 'Nie ma aktywnej rundy Synapse Crash.');
      }

      const [round] = await tx.select()
        .from(crashRounds)
        .where(eq(crashRounds.id, state.activeRoundId))
        .for('update')
        .limit(1);

      // Make the wager decision only after all rows that serialize gameplay
      // and the global round have been locked.
      const now = new Date();
      if (session.expiresAt.getTime() <= now.getTime()) {
        throw new ApiError(401, 'SESSION_EXPIRED', 'Sesja wygasła lub została unieważniona.');
      }
      if (!round || round.phase !== 'BETTING' ||
          now.getTime() - round.phaseStartedAt.getTime() >= BETTING_DURATION_MS) {
        throw new ApiError(409, 'CRASH_BETTING_CLOSED', 'Zakłady w tej rundzie są już zamknięte.');
      }

      const age = calculateCompletedAge(user.birthDate, now);
      if (!isAgeEligible(config.compliancePolicy, age)) {
        throw new ApiError(403, 'AGE_RESTRICTED', 'Konto nie spełnia minimalnego wymogu wieku.');
      }
      if (controls.selfExcludedUntil && controls.selfExcludedUntil.getTime() > now.getTime()) {
        throw new ApiError(403, 'SELF_EXCLUDED', 'Konto jest objęte samowykluczeniem.');
      }

      let sessionLimitMinutes = controls.sessionLimitMinutes;
      let requestedSessionLimitMinutes = controls.requestedSessionLimitMinutes;
      let sessionLimitIncreaseAvailableAt = controls.sessionLimitIncreaseAvailableAt;
      if (
        requestedSessionLimitMinutes !== null &&
        sessionLimitIncreaseAvailableAt !== null &&
        sessionLimitIncreaseAvailableAt.getTime() <= now.getTime()
      ) {
        sessionLimitMinutes = requestedSessionLimitMinutes;
        requestedSessionLimitMinutes = null;
        sessionLimitIncreaseAvailableAt = null;
      }

      let dailyLossLimitMinor = controls.dailyLossLimitMinor;
      let requestedDailyLossLimitMinor = controls.requestedDailyLossLimitMinor;
      let limitIncreaseAvailableAt = controls.limitIncreaseAvailableAt;
      if (
        requestedDailyLossLimitMinor !== null &&
        limitIncreaseAvailableAt !== null &&
        limitIncreaseAvailableAt.getTime() <= now.getTime()
      ) {
        dailyLossLimitMinor = requestedDailyLossLimitMinor;
        requestedDailyLossLimitMinor = null;
        limitIncreaseAvailableAt = null;
      }

      const playSession = resolvePlaySession({
        startedAt: controls.playSessionStartedAt,
        lastActivityAt: controls.lastActivityAt,
        now,
        limitMinutes: sessionLimitMinutes
      });
      if (playSession.expired) {
        throw new ApiError(403, 'SESSION_LIMIT_REACHED', 'Osiągnięto limit czasu gry. Przerwa jest wymagana.');
      }
      if (
        now.getTime() - controls.lastActivityAt.getTime() <
        config.compliancePolicy.minSpinIntervalMs
      ) {
        throw new ApiError(429, 'GAME_COOLDOWN', 'Odczekaj przed rozpoczęciem kolejnej rundy.');
      }

      const [sameRoundBet] = await tx.select({ id: crashBets.id })
        .from(crashBets)
        .where(and(
          eq(crashBets.roundId, round.id),
          eq(crashBets.userId, input.userId)
        ))
        .for('update')
        .limit(1);

      if (sameRoundBet) {
        throw new ApiError(409, 'CRASH_BET_ALREADY_PLACED', 'Masz już zakład w tej rundzie Synapse Crash.');
      }

      const [countRow] = await tx.select({ value: count() })
        .from(crashBets)
        .where(eq(crashBets.roundId, round.id));
      if ((countRow?.value ?? 0) >= MAX_BETS_PER_ROUND) {
        throw new ApiError(409, 'CRASH_ROUND_FULL', 'Limit zakładów w tej rundzie został osiągnięty.');
      }

      const metricDate = now.toISOString().slice(0, 10);
      const [dailyMetric] = await tx.select()
        .from(playerDailyMetrics)
        .where(and(
          eq(playerDailyMetrics.userId, input.userId),
          eq(playerDailyMetrics.metricDate, metricDate)
        ))
        .for('update')
        .limit(1);

      const settlement = calculateVirtualSettlement({
        balanceMinor: wallet.balanceMinor,
        betMinor: input.betMinor,
        payoutMinor: 0,
        maxStakeMinor: getMaxSlotStakeForAge(config.compliancePolicy, age),
        dailyLossUsedMinor: dailyMetric?.lossMinor ?? 0,
        playerDailyLossLimitMinor: dailyLossLimitMinor,
        productDailyLossLimitMinor: config.compliancePolicy.defaultDailyLossLimitMinor
      });

      // The maximum engine payout is bounded at 10,000x. Reject stakes that
      // could make a later valid cashout exceed PostgreSQL's safe JS integer.
      const maximumPossibleBalance = settlement.balanceAfterRoundMinor + input.betMinor * 10_000;
      if (!Number.isSafeInteger(maximumPossibleBalance)) {
        throw new ApiError(409, 'CRASH_PAYOUT_RANGE_EXCEEDED', 'Saldo nie pozwala bezpiecznie obsłużyć maksymalnej wypłaty Crash.');
      }

      const betId = randomUUID();

      await tx.update(wallets)
        .set({ balanceMinor: settlement.balanceAfterRoundMinor, updatedAt: now })
        .where(eq(wallets.userId, input.userId));

      await tx.insert(ledgerEntries).values({
        userId: input.userId,
        roundId: null,
        entryType: 'CRASH_BET',
        referenceId: 'CRASH_BET:' + betId,
        amountMinor: -input.betMinor,
        balanceAfterMinor: settlement.balanceAfterRoundMinor
      });

      if (dailyMetric) {
        await tx.update(playerDailyMetrics)
          .set({ lossMinor: settlement.dailyLossAfterMinor, updatedAt: now })
          .where(eq(playerDailyMetrics.id, dailyMetric.id));
      } else {
        await tx.insert(playerDailyMetrics).values({
          userId: input.userId,
          metricDate,
          lossMinor: settlement.dailyLossAfterMinor
        });
      }

      await tx.update(playerControls)
        .set({
          dailyLossLimitMinor,
          requestedDailyLossLimitMinor,
          limitIncreaseAvailableAt,
          sessionLimitMinutes,
          requestedSessionLimitMinutes,
          sessionLimitIncreaseAvailableAt,
          playSessionStartedAt: playSession.startedAt,
          lastActivityAt: now,
          updatedAt: now
        })
        .where(eq(playerControls.userId, input.userId));

      const [bet] = await tx.insert(crashBets).values({
        id: betId,
        roundId: round.id,
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        metricDate,
        betMinor: input.betMinor,
        autoCashoutCents,
        payoutMinor: 0,
        balanceAfterBetMinor: settlement.balanceAfterRoundMinor,
        status: 'PLACED',
        placedAt: now
      }).returning({ id: crashBets.id });

      if (!bet) {
        throw new ApiError(500, 'CRASH_BET_PERSISTENCE_FAILED', 'Nie udało się zapisać zakładu.');
      }

      return {
        betId: bet.id,
        roundNumber: round.roundNumber,
        balanceMinor: settlement.balanceAfterRoundMinor,
        betMinor: input.betMinor,
        status: 'PLACED'
      };
    });
  }

  public async cashout(
    userId: string,
    betId: string
  ): Promise<CrashCashoutResult> {
    return this.settleBet({
      userId,
      betId,
      automatic: false
    });
  }

  private async settleBet(input: {
    userId: string;
    betId: string;
    automatic: boolean;
    automaticMultiplierCents?: number;
  }): Promise<CrashCashoutResult> {
    return db.transaction(async (tx) => {
      // A placed wager is a committed obligation. Account disablement,
      // logout and self-exclusion after placement must not erase its outcome.
      const [user] = await tx.select({ id: users.id })
        .from(users)
        .where(eq(users.id, input.userId))
        .for('update')
        .limit(1);

      if (!user) {
        throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Nie znaleziono właściciela zakładu.');
      }

      const [wallet] = await tx.select()
        .from(wallets)
        .where(eq(wallets.userId, input.userId))
        .for('update')
        .limit(1);

      if (!wallet || wallet.currencyCode !== 'CHIPS') {
        throw new ApiError(500, 'VIRTUAL_WALLET_UNAVAILABLE', 'Portfel wirtualny jest niedostępny.');
      }

      const [betLookup] = await tx.select()
        .from(crashBets)
        .where(and(
          eq(crashBets.id, input.betId),
          eq(crashBets.userId, input.userId)
        ))
        .limit(1);

      if (!betLookup) {
        throw new ApiError(404, 'CRASH_BET_NOT_FOUND', 'Nie znaleziono zakładu do wypłaty.');
      }

      if (betLookup.status === 'CASHED_OUT') {
        return {
          betId: betLookup.id,
          roundNumber: (await tx.select({ roundNumber: crashRounds.roundNumber })
            .from(crashRounds).where(eq(crashRounds.id, betLookup.roundId)).limit(1))[0]?.roundNumber ?? 0,
          cashedOutAt: toPublicMultiplier(betLookup.cashoutCents ?? 100),
          payoutMinor: betLookup.payoutMinor,
          balanceMinor: betLookup.balanceAfterSettlementMinor ?? wallet.balanceMinor,
          alreadySettled: true
        };
      }

      if (betLookup.status !== 'PLACED') {
        throw new ApiError(409, 'CRASH_BET_NOT_ACTIVE', 'Zakład nie jest już aktywny.');
      }

      const [round] = await tx.select()
        .from(crashRounds)
        .where(eq(crashRounds.id, betLookup.roundId))
        .for('update')
        .limit(1);

      if (!round || round.phase !== 'FLYING') {
        throw new ApiError(409, 'CRASH_ROUND_NOT_FLYING', 'Wypłata jest możliwa wyłącznie w trakcie lotu.');
      }

      const [bet] = await tx.select()
        .from(crashBets)
        .where(eq(crashBets.id, betLookup.id))
        .for('update')
        .limit(1);

      if (!bet || bet.status !== 'PLACED') {
        if (bet?.status === 'CASHED_OUT') {
          return {
            betId: bet.id,
            roundNumber: round.roundNumber,
            cashedOutAt: toPublicMultiplier(bet.cashoutCents ?? 100),
            payoutMinor: bet.payoutMinor,
            balanceMinor: bet.balanceAfterSettlementMinor ?? wallet.balanceMinor,
            alreadySettled: true
          };
        }
        throw new ApiError(409, 'CRASH_BET_NOT_ACTIVE', 'Zakład nie jest już aktywny.');
      }

      const now = new Date();
      const elapsedMs = Math.max(0, now.getTime() - round.phaseStartedAt.getTime());
      const multiplierNowCents = getCrashMultiplierCents(elapsedMs);
      const serverSeed = decryptServerSeed(round.serverSeedCiphertext);
      if (computeLiveCrashCommitmentHash(serverSeed, round.publicSalt, round.protocolVersion) !== round.commitmentHash) {
        throw new ApiError(503, 'CRASH_COMMITMENT_MISMATCH', 'Nie można potwierdzić zobowiązania rundy Crash.');
      }
      const crashPointCents = normalizeCrashMultiplierCents(
        computeCrashPoint(serverSeed, round.publicSalt),
        'crashPoint'
      );

      const cashoutCents = resolveCrashCashoutCents({
        automatic: input.automatic,
        configuredAutoCashoutCents: bet.autoCashoutCents,
        currentMultiplierCents: multiplierNowCents,
        crashPointCents,
        ...(input.automaticMultiplierCents === undefined
          ? {}
          : { automaticMultiplierCents: input.automaticMultiplierCents })
      });

      const cashedOutAt = toPublicMultiplier(cashoutCents);
      const payoutMinor = calculateCrashPayoutMinor(bet.betMinor, cashedOutAt);
      const balanceAfter = wallet.balanceMinor + payoutMinor;
      assertSafeBalance(balanceAfter);

      await tx.update(wallets)
        .set({ balanceMinor: balanceAfter, updatedAt: now })
        .where(eq(wallets.userId, input.userId));

      await tx.insert(ledgerEntries).values({
        userId: input.userId,
        roundId: null,
        entryType: 'CRASH_PAYOUT',
        referenceId: 'CRASH_BET:' + bet.id,
        amountMinor: payoutMinor,
        balanceAfterMinor: balanceAfter
      });

      const [dailyMetric] = await tx.select()
        .from(playerDailyMetrics)
        .where(and(
          eq(playerDailyMetrics.userId, input.userId),
          eq(playerDailyMetrics.metricDate, bet.metricDate)
        ))
        .for('update')
        .limit(1);

      if (!dailyMetric) {
        throw new ApiError(503, 'CRASH_DAILY_METRIC_MISSING', 'Nie można bezpiecznie zaktualizować dziennego limitu strat.');
      }

      await tx.update(playerDailyMetrics)
        .set({
          lossMinor: Math.max(0, dailyMetric.lossMinor - payoutMinor),
          updatedAt: now
        })
        .where(eq(playerDailyMetrics.id, dailyMetric.id));

      await tx.update(crashBets)
        .set({
          status: 'CASHED_OUT',
          cashoutCents,
          payoutMinor,
          balanceAfterSettlementMinor: balanceAfter,
          settledAt: now
        })
        .where(and(
          eq(crashBets.id, bet.id),
          eq(crashBets.status, 'PLACED')
        ));

      return {
        betId: bet.id,
        roundNumber: round.roundNumber,
        cashedOutAt,
        payoutMinor,
        balanceMinor: balanceAfter,
        alreadySettled: false
      };
    });
  }

  private schedule(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.tickInFlight = this.runTick()
        .catch((error: unknown) => {
          console.error('Crash coordinator tick failed', {
            errorName: error instanceof Error ? error.name : 'UnknownError'
          });
        })
        .finally(() => {
          this.tickInFlight = null;
          this.schedule(TICK_INTERVAL_MS);
        });
    }, delayMs);
    this.timer.unref();
  }

  private async runTick(): Promise<void> {
    const transition = await db.transaction(async (tx) => {
      const now = new Date();
      const [state] = await tx.select()
        .from(crashGameState)
        .where(eq(crashGameState.id, GLOBAL_STATE_ID))
        .for('update')
        .limit(1);

      if (!state) return null;
      if (
        state.coordinatorId !== this.coordinatorId &&
        state.leaseUntil !== null &&
        state.leaseUntil.getTime() > now.getTime()
      ) {
        return null;
      }

      await tx.update(crashGameState)
        .set({
          coordinatorId: this.coordinatorId,
          leaseUntil: new Date(now.getTime() + COORDINATOR_LEASE_MS),
          updatedAt: now
        })
        .where(eq(crashGameState.id, GLOBAL_STATE_ID));

      let round = state.activeRoundId
        ? (await tx.select().from(crashRounds)
            .where(eq(crashRounds.id, state.activeRoundId))
            .for('update').limit(1))[0]
        : undefined;

      if (!round) {
        const created = await this.createNextRound(tx, state.nextRoundNumber, now);
        await tx.update(crashGameState)
          .set({
            activeRoundId: created.id,
            nextRoundNumber: state.nextRoundNumber + 1,
            updatedAt: now
          })
          .where(eq(crashGameState.id, GLOBAL_STATE_ID));
        round = created;
      } else if (
        round.phase === 'CRASHED' &&
        round.crashedAt !== null &&
        now.getTime() - round.crashedAt.getTime() >= POST_CRASH_PAUSE_MS
      ) {
        const created = await this.createNextRound(tx, state.nextRoundNumber, now);
        await tx.update(crashGameState)
          .set({
            activeRoundId: created.id,
            nextRoundNumber: state.nextRoundNumber + 1,
            updatedAt: now
          })
          .where(eq(crashGameState.id, GLOBAL_STATE_ID));
        round = created;
      } else if (
        round.phase === 'BETTING' &&
        now.getTime() - round.phaseStartedAt.getTime() >= BETTING_DURATION_MS
      ) {
        const [updated] = await tx.update(crashRounds)
          .set({ phase: 'FLYING', phaseStartedAt: now })
          .where(and(
            eq(crashRounds.id, round.id),
            eq(crashRounds.phase, 'BETTING')
          ))
          .returning();
        if (updated) round = updated;
      }

      if (round.phase !== 'FLYING') {
        return { roundId: round.id, autoCashouts: [] as Array<{ userId: string; betId: string; target: number }>, shouldCrash: false };
      }

      const serverSeed = decryptServerSeed(round.serverSeedCiphertext);
      if (computeLiveCrashCommitmentHash(serverSeed, round.publicSalt, round.protocolVersion) !== round.commitmentHash) {
        throw new ApiError(503, 'CRASH_COMMITMENT_MISMATCH', 'Nie można potwierdzić zobowiązania rundy Crash.');
      }

      const crashPointCents = normalizeCrashMultiplierCents(
        computeCrashPoint(serverSeed, round.publicSalt),
        'crashPoint'
      );
      const elapsedMs = Math.max(0, now.getTime() - round.phaseStartedAt.getTime());
      const multiplierNowCents = getCrashMultiplierCents(elapsedMs);
      const eligible = await tx.select({
        id: crashBets.id,
        userId: crashBets.userId,
        autoCashoutCents: crashBets.autoCashoutCents
      })
        .from(crashBets)
        .where(and(
          eq(crashBets.roundId, round.id),
          eq(crashBets.status, 'PLACED'),
          lte(crashBets.autoCashoutCents, multiplierNowCents),
          lt(crashBets.autoCashoutCents, crashPointCents)
        ))
        .limit(MAX_BETS_PER_ROUND);

      return {
        roundId: round.id,
        autoCashouts: eligible
          .filter((bet) => bet.autoCashoutCents !== null)
          .map((bet) => ({
            userId: bet.userId,
            betId: bet.id,
            target: bet.autoCashoutCents as number
          })),
        shouldCrash: multiplierNowCents >= crashPointCents
      };
    });

    if (!transition) return;

    const settled = await Promise.allSettled(
      transition.autoCashouts.map((bet) => this.settleBet({
        userId: bet.userId,
        betId: bet.betId,
        automatic: true,
        automaticMultiplierCents: bet.target
      }))
    );

    const failedSettlement = settled.some((result) => result.status === 'rejected');
    if (transition.shouldCrash && !failedSettlement) {
      await this.finalizeRound(transition.roundId);
    }

    const publicState = await this.getPublicState();
    this.io?.to(CRASH_ROOM).emit('crash:state', publicState);
  }

  private async finalizeRound(roundId: string): Promise<void> {
    await db.transaction(async (tx) => {
      const now = new Date();
      const [state] = await tx.select()
        .from(crashGameState)
        .where(eq(crashGameState.id, GLOBAL_STATE_ID))
        .for('update')
        .limit(1);

      if (!state || state.activeRoundId !== roundId) return;

      const [round] = await tx.select()
        .from(crashRounds)
        .where(eq(crashRounds.id, roundId))
        .for('update')
        .limit(1);

      if (!round || round.phase !== 'FLYING') return;

      const serverSeed = decryptServerSeed(round.serverSeedCiphertext);
      if (computeLiveCrashCommitmentHash(serverSeed, round.publicSalt, round.protocolVersion) !== round.commitmentHash) {
        throw new ApiError(503, 'CRASH_COMMITMENT_MISMATCH', 'Nie można potwierdzić zobowiązania rundy Crash.');
      }

      const crashPoint = computeCrashPoint(serverSeed, round.publicSalt);
      const crashPointCents = normalizeCrashMultiplierCents(crashPoint, 'crashPoint');
      const elapsedMs = Math.max(0, now.getTime() - round.phaseStartedAt.getTime());
      if (getCrashMultiplierCents(elapsedMs) < crashPointCents) return;

      // A coordinator takeover may race with a delayed automatic settlement.
      // Do not close the round while an eligible pre-crash auto-cashout remains.
      const pendingAutoCashout = await tx.select({ id: crashBets.id })
        .from(crashBets)
        .where(and(
          eq(crashBets.roundId, round.id),
          eq(crashBets.status, 'PLACED'),
          lt(crashBets.autoCashoutCents, crashPointCents)
        ))
        .limit(1);
      if (pendingAutoCashout.length > 0) return;

      await tx.update(crashRounds)
        .set({
          phase: 'CRASHED',
          crashPointCents,
          revealedServerSeed: serverSeed,
          crashedAt: now
        })
        .where(and(
          eq(crashRounds.id, round.id),
          eq(crashRounds.phase, 'FLYING')
        ));

      await tx.update(crashBets)
        .set({ status: 'LOST', settledAt: now })
        .where(and(
          eq(crashBets.roundId, round.id),
          eq(crashBets.status, 'PLACED')
        ));
    });
  }

  private async createNextRound(
    tx: Pick<typeof db, 'insert'>,
    roundNumber: number,
    now: Date
  ) {
    if (!Number.isSafeInteger(roundNumber) || roundNumber < 1 || roundNumber >= Number.MAX_SAFE_INTEGER) {
      throw new ApiError(503, 'CRASH_ROUND_COUNTER_INVALID', 'Licznik rund Crash wymaga naprawy.');
    }

    const serverSeed = randomBytes(32).toString('hex');
    const publicSalt = randomBytes(16).toString('hex');
    const [round] = await tx.insert(crashRounds).values({
      roundNumber,
      phase: 'BETTING',
      protocolVersion: LIVE_CRASH_PROTOCOL,
      serverSeedCiphertext: encryptServerSeed(serverSeed),
      commitmentHash: computeLiveCrashCommitmentHash(serverSeed, publicSalt, LIVE_CRASH_PROTOCOL),
      publicSalt,
      phaseStartedAt: now,
      createdAt: now
    }).returning();

    if (!round) {
      throw new ApiError(500, 'CRASH_ROUND_CREATE_FAILED', 'Nie udało się utworzyć rundy Crash.');
    }
    return round;
  }
}

export const crashGameLoop = new CrashGameLoop();
