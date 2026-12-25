import { hmacSha256Hex } from './provablyFair.ts';

export const CRASH_DEFAULT_HOUSE_EDGE = 0.02;
export const CRASH_MAX_MULTIPLIER = 10_000;
export const CRASH_GROWTH_RATE_PER_SEC = 0.065;
export const CRASH_DECLARED_RTP_PCT = (1 - CRASH_DEFAULT_HOUSE_EDGE) * 100;
export const CRASH_MAX_BET_MINOR = 100_000;

const HMAC_HEX_LENGTH = 64;
const H52_RANGE = 2 ** 52;
const MULTIPLIER_DECIMALS = 100;

export interface CrashVerification {
  readonly roundHash: string;
  readonly publicSalt: string;
  readonly hmacHex: string;
  readonly crashPoint: number;
  /** RTP implied by the configured house edge; not an independent audit result. */
  readonly declaredRtpPct: number;
}

function assertNonEmptyString(value: string, fieldName: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
    throw new TypeError(`${fieldName} must be a non-empty string of at most 512 characters.`);
  }
}

function assertHouseEdge(houseEdge: number): void {
  if (!Number.isFinite(houseEdge) || houseEdge < 0 || houseEdge >= 1) {
    throw new RangeError('houseEdge must be a finite number in the range [0, 1).');
  }
}

function assertElapsedMs(elapsedMs: number): void {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new RangeError('elapsedMs must be a finite non-negative number.');
  }
}

function assertMultiplier(multiplier: number, fieldName: string): void {
  if (
    !Number.isFinite(multiplier) ||
    multiplier < 1 ||
    multiplier > CRASH_MAX_MULTIPLIER
  ) {
    throw new RangeError(
      `${fieldName} must be a finite number between 1 and ${CRASH_MAX_MULTIPLIER}.`,
    );
  }
}

function computeCrashPointFromHmac(hmacHex: string, houseEdge: number): number {
  // 13 hex characters contain 52 uniformly distributed bits. The denominator
  // is exactly representable in IEEE-754 binary64, as are all 52-bit integers.
  const h52 = Number.parseInt(hmacHex.slice(0, 13), 16);
  const uniform = h52 / H52_RANGE;
  const raw = Math.floor(((1 - houseEdge) * MULTIPLIER_DECIMALS) / (1 - uniform)) /
    MULTIPLIER_DECIMALS;

  return Math.max(
    1,
    Math.min(CRASH_MAX_MULTIPLIER, raw),
  );
}

/**
 * Derives a reproducible crash point from HMAC-SHA256(roundHash, publicSalt).
 *
 * Protocol compatibility note: roundHash is the HMAC key and publicSalt is
 * the HMAC message. Changing their order changes every historical result.
 * Publish the exact algorithm/version and input encoding to verifiers.
 */
export function computeCrashPoint(
  roundHash: string,
  publicSalt: string,
  houseEdge = CRASH_DEFAULT_HOUSE_EDGE,
): number {
  assertNonEmptyString(roundHash, 'roundHash');
  assertNonEmptyString(publicSalt, 'publicSalt');
  assertHouseEdge(houseEdge);

  const hmacHex = hmacSha256Hex(roundHash, publicSalt);
  return computeCrashPointFromHmac(hmacHex, houseEdge);
}

export function verifyCrashRound(
  roundHash: string,
  publicSalt: string,
  houseEdge = CRASH_DEFAULT_HOUSE_EDGE,
): CrashVerification {
  assertNonEmptyString(roundHash, 'roundHash');
  assertNonEmptyString(publicSalt, 'publicSalt');
  assertHouseEdge(houseEdge);

  const hmacHex = hmacSha256Hex(roundHash, publicSalt);
  const crashPoint = computeCrashPointFromHmac(hmacHex, houseEdge);

  return Object.freeze({
    roundHash,
    publicSalt,
    hmacHex,
    crashPoint,
    declaredRtpPct: Number(((1 - houseEdge) * 100).toFixed(2)),
  });
}

/**
 * Calculates the displayed multiplier from a server-authoritative elapsed
 * duration. Clients must not use their local wall clock to settle a wager.
 */
export function multiplierAtElapsedMs(elapsedMs: number): number {
  assertElapsedMs(elapsedMs);

  if (elapsedMs === 0) return 1;

  const seconds = elapsedMs / 1_000;
  const raw = Math.exp(CRASH_GROWTH_RATE_PER_SEC * seconds);

  if (!Number.isFinite(raw) || raw >= CRASH_MAX_MULTIPLIER) {
    return CRASH_MAX_MULTIPLIER;
  }

  return Math.min(
    CRASH_MAX_MULTIPLIER,
    Math.floor(raw * MULTIPLIER_DECIMALS) / MULTIPLIER_DECIMALS,
  );
}

/**
 * Returns the theoretical elapsed time at which the continuous curve reaches
 * targetMultiplier. The displayed multiplier is quantized to 0.01, so callers
 * should treat this as a scheduling estimate, not a settlement timestamp.
 */
export function elapsedMsForMultiplier(targetMultiplier: number): number {
  if (!Number.isFinite(targetMultiplier) || targetMultiplier < 1) {
    throw new RangeError('targetMultiplier must be a finite number greater than or equal to 1.');
  }
  if (targetMultiplier > CRASH_MAX_MULTIPLIER) {
    throw new RangeError(`targetMultiplier cannot exceed ${CRASH_MAX_MULTIPLIER}.`);
  }
  if (targetMultiplier === 1) return 0;

  return Math.round(
    (Math.log(targetMultiplier) / CRASH_GROWTH_RATE_PER_SEC) * 1_000,
  );
}

/**
 * Calculates a gross payout in minor currency units. The API must separately
 * verify that cashout happened strictly before the authoritative crash event.
 */
export function calculateCrashPayoutMinor(
  betMinor: number,
  cashoutMultiplier: number,
): number {
  if (
    !Number.isSafeInteger(betMinor) ||
    betMinor < 1 ||
    betMinor > CRASH_MAX_BET_MINOR
  ) {
    throw new RangeError(
      `betMinor must be a positive safe integer not greater than ${CRASH_MAX_BET_MINOR}.`,
    );
  }
  assertMultiplier(cashoutMultiplier, 'cashoutMultiplier');

  const payout = Math.round(betMinor * cashoutMultiplier);
  if (!Number.isSafeInteger(payout)) {
    throw new RangeError('Calculated payout exceeds the safe integer range.');
  }

  return payout;
}

/** Net player delta after subtracting the original stake from gross payout. */
export function calculateCrashNetDeltaMinor(
  betMinor: number,
  cashoutMultiplier: number,
): number {
  return calculateCrashPayoutMinor(betMinor, cashoutMultiplier) - betMinor;
}

/** Exposes the configured edge as a percentage without implying certification. */
export function getCrashDeclaredRtpPct(houseEdge = CRASH_DEFAULT_HOUSE_EDGE): number {
  assertHouseEdge(houseEdge);
  return Number(((1 - houseEdge) * 100).toFixed(2));
}

/** Runtime invariant for the expected HMAC output format. */
export function isValidCrashHmac(value: string): boolean {
  return value.length === HMAC_HEX_LENGTH && /^[a-f0-9]{64}$/i.test(value);
}
