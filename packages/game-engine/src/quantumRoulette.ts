import { DeterministicByteStream, sha256Hex } from './provablyFair.ts';

/**
 * Quantum Roulette V1.
 *
 * The round is deterministic for (serverSeed, clientSeed, nonce). The game
 * domain is prefixed to the client seed before constructing the byte stream,
 * so the same seed tuple cannot accidentally reuse the Neuro-Cascade stream.
 *
 * This module calculates outcomes only. The API remains responsible for
 * authorization, jurisdiction, player protection, balance reservation,
 * nonce/idempotency persistence and atomic ledger settlement.
 */

export const QUANTUM_ROULETTE_PROTOCOL_VERSION = 'QUANTUM_ROULETTE_V1';
export const ROULETTE_MIN_BET_MINOR = 100;
export const ROULETTE_MAX_BET_MINOR = 100_000;
export const ROULETTE_MAX_BETS_PER_SPIN = 20;
export const ROULETTE_STRAIGHT_BASE_MULTIPLIER = 30;

/**
 * Expected theoretical RTP under the configured independent draw model.
 * This is a mathematical expectation, not a certification or empirical audit.
 */
export const QUANTUM_ROULETTE_THEORETICAL_RTP_PCT = (36 / 37) * 100;
export const QUANTUM_ROULETTE_DECLARED_RTP_PCT = Number(
  QUANTUM_ROULETTE_THEORETICAL_RTP_PCT.toFixed(1),
);

const MAX_SERVER_SEED_LENGTH = 512;
const CLIENT_SEED_PATTERN = /^[\x20-\x7e]+$/;
const VALID_BET_KINDS: ReadonlySet<string> = new Set([
  'STRAIGHT',
  'RED',
  'BLACK',
  'EVEN',
  'ODD',
  'LOW',
  'HIGH',
  'DOZEN_1',
  'DOZEN_2',
  'DOZEN_3',
]);

const RED_NUMBER_VALUES = Object.freeze([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
] as const);
const RED_NUMBER_SET = new Set<number>(RED_NUMBER_VALUES);

/**
 * A read-only Set view. Object.freeze(new Set()) does not prevent Set.add(),
 * so mutation methods are explicitly blocked at runtime as well as by types.
 */
export const RED_NUMBERS: ReadonlySet<number> = new Proxy(RED_NUMBER_SET, {
  get(target, property) {
    if (property === 'add' || property === 'delete' || property === 'clear') {
      return () => {
        throw new TypeError('RED_NUMBERS is immutable.');
      };
    }

    if (property === 'forEach') {
      return (
        callback: (value: number, value2: number, set: ReadonlySet<number>) => void,
        thisArg?: unknown,
      ): void => {
        target.forEach((value) => callback.call(thisArg, value, value, RED_NUMBERS));
      };
    }

    const value: unknown = Reflect.get(target, property, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

export type RouletteBetKind =
  | 'STRAIGHT'
  | 'RED'
  | 'BLACK'
  | 'EVEN'
  | 'ODD'
  | 'LOW'
  | 'HIGH'
  | 'DOZEN_1'
  | 'DOZEN_2'
  | 'DOZEN_3';

export interface RouletteBetSpec {
  readonly kind: RouletteBetKind;
  readonly number?: number;
  /** Integer currency/ledger minor units. The API validates policy limits. */
  readonly amountMinor: number;
}

export type SynapseMultiplier = 50 | 100 | 200 | 300 | 500;

export interface SynapsePocket {
  readonly number: number;
  readonly multiplier: SynapseMultiplier;
}

export interface RouletteBetSettlement {
  readonly bet: Readonly<RouletteBetSpec>;
  readonly won: boolean;
  /** Gross return multiplier, including the returned stake. Zero on a loss. */
  readonly multiplierApplied: number;
  readonly payoutMinor: number;
}

export interface QuantumRouletteResult {
  readonly serverSeedHash: string;
  readonly clientSeed: string;
  readonly nonce: number;
  readonly pocket: number;
  readonly color: 'GREEN' | 'RED' | 'BLACK';
  readonly synapseNumbers: readonly SynapsePocket[];
  readonly settlements: readonly RouletteBetSettlement[];
  readonly totalBetMinor: number;
  /** Gross payout, including returned stakes. */
  readonly totalPayoutMinor: number;
  /** Gross payout less the total amount wagered. */
  readonly netDeltaMinor: number;
  /** Economic indicator only; UI must also enforce the active compliance policy. */
  readonly celebrationEligible: boolean;
  /** Rounded theoretical declaration; not an independently audited RTP. */
  readonly declaredRtpPct: number;
}

function assertSeedInputs(serverSeed: string, clientSeed: string, nonce: number): void {
  if (typeof serverSeed !== 'string') {
    throw new TypeError('serverSeed must be a string.');
  }
  if (serverSeed.length === 0 || serverSeed.length > MAX_SERVER_SEED_LENGTH) {
    throw new RangeError(
      `serverSeed must contain between 1 and ${MAX_SERVER_SEED_LENGTH} characters.`,
    );
  }

  if (typeof clientSeed !== 'string') {
    throw new TypeError('clientSeed must be a string.');
  }
  if (
    clientSeed.length < 6 ||
    clientSeed.length > 64 ||
    !CLIENT_SEED_PATTERN.test(clientSeed)
  ) {
    throw new RangeError(
      'clientSeed must contain 6 to 64 printable ASCII characters.',
    );
  }

  if (!Number.isSafeInteger(nonce) || nonce < 0) {
    throw new RangeError('nonce must be a non-negative safe integer.');
  }
}

function assertPocket(pocket: number): void {
  if (!Number.isSafeInteger(pocket) || pocket < 0 || pocket > 36) {
    throw new RangeError('pocket must be an integer between 0 and 36.');
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readDataProperty(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined || !('value' in descriptor)) {
    throw new TypeError(`Bet field "${key}" must be an own data property.`);
  }
  return descriptor.value;
}

/** Validates and snapshots bets so later caller mutations cannot alter settlement. */
function validateAndCloneBets(bets: RouletteBetSpec[]): readonly RouletteBetSpec[] {
  if (!Array.isArray(bets)) {
    throw new TypeError('bets must be an array.');
  }
  if (bets.length < 1 || bets.length > ROULETTE_MAX_BETS_PER_SPIN) {
    throw new RangeError(
      `bets must contain between 1 and ${ROULETTE_MAX_BETS_PER_SPIN} entries.`,
    );
  }

  const cloned: RouletteBetSpec[] = [];

  for (let index = 0; index < bets.length; index += 1) {
    const candidate: unknown = bets[index];
    if (!isPlainRecord(candidate)) {
      throw new TypeError(`bets[${index}] must be a plain object.`);
    }

    for (const key of Reflect.ownKeys(candidate)) {
      if (typeof key !== 'string' || !['kind', 'number', 'amountMinor'].includes(key)) {
        throw new TypeError(`bets[${index}] contains an unsupported field.`);
      }
      // Reject getters/setters to keep validation and snapshotting predictable.
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (descriptor === undefined || !('value' in descriptor)) {
        throw new TypeError(`bets[${index}].${key} must be a data property.`);
      }
    }

    const kind = readDataProperty(candidate, 'kind');
    const amountMinor = readDataProperty(candidate, 'amountMinor');
    const number = Object.hasOwn(candidate, 'number')
      ? readDataProperty(candidate, 'number')
      : undefined;

    if (typeof kind !== 'string' || !VALID_BET_KINDS.has(kind)) {
      throw new TypeError(`bets[${index}].kind is not a supported roulette bet kind.`);
    }
    if (
      typeof amountMinor !== 'number' ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor < ROULETTE_MIN_BET_MINOR ||
      amountMinor > ROULETTE_MAX_BET_MINOR
    ) {
      throw new RangeError(
        `bets[${index}].amountMinor must be an integer between ${ROULETTE_MIN_BET_MINOR} and ${ROULETTE_MAX_BET_MINOR}.`,
      );
    }

    if (kind === 'STRAIGHT') {
      if (
        typeof number !== 'number' ||
        !Number.isSafeInteger(number) ||
        number < 0 ||
        number > 36
      ) {
        throw new RangeError(`bets[${index}].number must be an integer between 0 and 36 for STRAIGHT.`);
      }
    } else if (number !== undefined) {
      throw new TypeError(`bets[${index}].number is only valid for STRAIGHT bets.`);
    }

    const snapshot: RouletteBetSpec =
      kind === 'STRAIGHT'
        ? Object.freeze({
            kind: kind as RouletteBetKind,
            number: number as number,
            amountMinor,
          })
        : Object.freeze({
            kind: kind as RouletteBetKind,
            amountMinor,
          });

    cloned.push(snapshot);
  }

  return Object.freeze(cloned);
}

function getSynapseCount(roll: number): 1 | 2 | 3 | 4 | 5 {
  if (roll < 10) return 1;
  if (roll < 35) return 2;
  if (roll < 65) return 3;
  if (roll < 90) return 4;
  return 5;
}

function getSynapseMultiplier(roll: number): SynapseMultiplier {
  if (roll < 540) return 50;
  if (roll < 820) return 100;
  if (roll < 910) return 200;
  if (roll < 980) return 300;
  return 500;
}

/** Returns the canonical European single-zero pocket color. */
export function getPocketColor(pocket: number): 'GREEN' | 'RED' | 'BLACK' {
  assertPocket(pocket);
  if (pocket === 0) return 'GREEN';
  return RED_NUMBERS.has(pocket) ? 'RED' : 'BLACK';
}

/**
 * Draws a uniformly distributed pocket and 1–5 distinct Synapse pockets.
 *
 * The V1 domain prefix is part of the stream input. Do not remove or change it
 * without introducing a new protocol version: it changes every result vector.
 */
export function drawQuantumRouletteOutcome(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
): Readonly<{ pocket: number; synapseNumbers: readonly SynapsePocket[] }> {
  assertSeedInputs(serverSeed, clientSeed, nonce);

  const stream = new DeterministicByteStream(
    serverSeed,
    `${QUANTUM_ROULETTE_PROTOCOL_VERSION}:${clientSeed}`,
    nonce,
  );
  const pocket = stream.nextInt(37);

  const k = getSynapseCount(stream.nextInt(100));
  const pool: number[] = Array.from({ length: 37 }, (_, number) => number);
  const synapseNumbers: SynapsePocket[] = [];

  for (let index = 0; index < k; index += 1) {
    const selectedIndex = stream.nextInt(pool.length);
    const chosenNumber = pool.splice(selectedIndex, 1)[0];

    if (chosenNumber === undefined) {
      throw new Error('Synapse selection exhausted its unique pocket pool.');
    }

    const multiplier = getSynapseMultiplier(stream.nextInt(1_000));
    synapseNumbers.push(Object.freeze({ number: chosenNumber, multiplier }));
  }

  return Object.freeze({
    pocket,
    synapseNumbers: Object.freeze(synapseNumbers),
  });
}

function settleBet(
  bet: RouletteBetSpec,
  pocket: number,
  color: 'GREEN' | 'RED' | 'BLACK',
  synapseMultipliers: ReadonlyMap<number, SynapseMultiplier>,
): RouletteBetSettlement {
  let won = false;
  let multiplierApplied = 0;

  switch (bet.kind) {
    case 'STRAIGHT':
      if (bet.number === pocket) {
        won = true;
        multiplierApplied =
          synapseMultipliers.get(pocket) ?? ROULETTE_STRAIGHT_BASE_MULTIPLIER;
      }
      break;
    case 'RED':
      if (color === 'RED') {
        won = true;
        multiplierApplied = 2;
      }
      break;
    case 'BLACK':
      if (color === 'BLACK') {
        won = true;
        multiplierApplied = 2;
      }
      break;
    case 'EVEN':
      if (pocket !== 0 && pocket % 2 === 0) {
        won = true;
        multiplierApplied = 2;
      }
      break;
    case 'ODD':
      if (pocket % 2 === 1) {
        won = true;
        multiplierApplied = 2;
      }
      break;
    case 'LOW':
      if (pocket >= 1 && pocket <= 18) {
        won = true;
        multiplierApplied = 2;
      }
      break;
    case 'HIGH':
      if (pocket >= 19 && pocket <= 36) {
        won = true;
        multiplierApplied = 2;
      }
      break;
    case 'DOZEN_1':
      if (pocket >= 1 && pocket <= 12) {
        won = true;
        multiplierApplied = 3;
      }
      break;
    case 'DOZEN_2':
      if (pocket >= 13 && pocket <= 24) {
        won = true;
        multiplierApplied = 3;
      }
      break;
    case 'DOZEN_3':
      if (pocket >= 25 && pocket <= 36) {
        won = true;
        multiplierApplied = 3;
      }
      break;
    default: {
      const exhaustive: never = bet.kind;
      throw new TypeError(`Unsupported roulette bet kind: ${String(exhaustive)}`);
    }
  }

  const payoutMinor = won ? bet.amountMinor * multiplierApplied : 0;
  if (!Number.isSafeInteger(payoutMinor)) {
    throw new RangeError('Roulette bet payout exceeds the safe integer range.');
  }

  return Object.freeze({
    bet: bet as Readonly<RouletteBetSpec>,
    won,
    multiplierApplied,
    payoutMinor,
  });
}

/**
 * Resolves one roulette spin.
 *
 * All multipliers are gross-return multipliers (the stake is included in the
 * payout). The API must atomically debit stakes and credit totalPayoutMinor.
 */
export function spinQuantumRoulette(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  bets: RouletteBetSpec[],
): QuantumRouletteResult {
  assertSeedInputs(serverSeed, clientSeed, nonce);
  const betSnapshots = validateAndCloneBets(bets);
  const { pocket, synapseNumbers } = drawQuantumRouletteOutcome(
    serverSeed,
    clientSeed,
    nonce,
  );
  const color = getPocketColor(pocket);
  const synapseMultipliers = new Map<number, SynapseMultiplier>(
    synapseNumbers.map(({ number, multiplier }) => [number, multiplier] as const),
  );

  let totalBetMinor = 0;
  for (const bet of betSnapshots) {
    totalBetMinor += bet.amountMinor;
    if (!Number.isSafeInteger(totalBetMinor)) {
      throw new RangeError('Total roulette stake exceeds the safe integer range.');
    }
  }

  const settlements = betSnapshots.map((bet) =>
    settleBet(bet, pocket, color, synapseMultipliers),
  );

  const totalPayoutMinor = settlements.reduce(
    (total, settlement) => total + settlement.payoutMinor,
    0,
  );
  if (!Number.isSafeInteger(totalPayoutMinor)) {
    throw new RangeError('Total roulette payout exceeds the safe integer range.');
  }

  const netDeltaMinor = totalPayoutMinor - totalBetMinor;
  if (!Number.isSafeInteger(netDeltaMinor)) {
    throw new RangeError('Roulette net delta exceeds the safe integer range.');
  }

  return Object.freeze({
    serverSeedHash: sha256Hex(serverSeed),
    clientSeed,
    nonce,
    pocket,
    color,
    synapseNumbers,
    settlements: Object.freeze(settlements),
    totalBetMinor,
    totalPayoutMinor,
    netDeltaMinor,
    celebrationEligible: totalPayoutMinor > totalBetMinor,
    declaredRtpPct: QUANTUM_ROULETTE_DECLARED_RTP_PCT,
  });
}
