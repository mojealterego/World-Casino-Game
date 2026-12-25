import { DeterministicByteStream, sha256Hex } from './provablyFair.ts';

/**
 * Neuro-Cascade 6x5 deterministic slot engine.
 *
 * Outcome generation is pure with respect to the supplied server seed,
 * client seed, nonce and stake. This module does not own balances, account
 * authorization, jurisdiction resolution, KYC, self-exclusion or persistence.
 *
 * The server must validate the bet against the active CompliancePolicy and
 * persist its nonce/idempotency record transactionally before paying a result.
 */

export const CASCADE_ROWS = 5;
export const CASCADE_COLS = 6;
export const CASCADE_CELLS = CASCADE_ROWS * CASCADE_COLS;
export const CASCADE_MIN_BET_MINOR = 100;
export const CASCADE_MAX_BET_MINOR = 100_000;
export const CASCADE_MAX_TUMBLES = 25;
export const CASCADE_MAX_WIN_MULTIPLIER = 5_000;

/**
 * Product declaration only. This is not a mathematically verified RTP result.
 * An approved RTP claim requires a documented probability model, analytical
 * calculation where tractable, and reproducible high-volume simulation.
 */
export const CASCADE_DECLARED_RTP_PCT = 97.44;

export const CASCADE_SYMBOLS = Object.freeze([
  'NEON_ORB',
  'CYAN_HEX',
  'VIOLET_GEM',
  'AMBER_PULSE',
  'SYNAPSE_CORE',
  'QUANTUM_RING',
  'PLASMA_CROWN',
  'NEURO_STAR',
  'MULT_ORB',
] as const);

export type CascadeSymbol = (typeof CASCADE_SYMBOLS)[number];

export type EthicalOutcomeTier =
  | 'LOSS'
  | 'PARTIAL_RETURN'
  | 'WIN'
  | 'BIG_WIN'
  | 'MEGA_WIN'
  | 'SYNAPSE_JACKPOT';

const SYMBOL_WEIGHTS = Object.freeze([162, 158, 152, 146, 108, 96, 86, 68, 24] as const);
const CUM_SYMBOL_WEIGHTS = Object.freeze(
  SYMBOL_WEIGHTS.reduce<number[]>((cumulative, weight) => {
    cumulative.push((cumulative[cumulative.length - 1] ?? 0) + weight);
    return cumulative;
  }, []),
);

const ORB_VALUES = Object.freeze([2, 3, 5, 10, 25, 50] as const);
const ORB_WEIGHTS = Object.freeze([45, 25, 16, 9, 4, 1] as const);
const CUM_ORB_WEIGHTS = Object.freeze(
  ORB_WEIGHTS.reduce<number[]>((cumulative, weight) => {
    cumulative.push((cumulative[cumulative.length - 1] ?? 0) + weight);
    return cumulative;
  }, []),
);

const PAYTABLE_ROWS = [
  [0.15, 0.42, 1.15],
  [0.19, 0.52, 1.45],
  [0.25, 0.68, 1.90],
  [0.30, 0.82, 2.40],
  [0.54, 1.40, 4.35],
  [0.82, 2.20, 6.75],
  [1.12, 3.40, 11.25],
  [2.20, 6.75, 22.00],
] as const;

export const CASCADE_PAYTABLE: readonly (readonly [number, number, number])[] =
  Object.freeze(
    PAYTABLE_ROWS.map(
      (row) => Object.freeze([...row]) as readonly [number, number, number],
    ),
  );

export interface CascadeCell {
  readonly symbol: CascadeSymbol;
  readonly symbolIndex: number;
  readonly orbMultiplier: number;
}

export interface CascadeStep {
  /** One-based index of the successful clear/refill cycle. */
  readonly stepIndex: number;
  readonly gridBefore: readonly CascadeCell[];
  readonly winningSymbols: readonly CascadeSymbol[];
  readonly explodedIndices: readonly number[];
  readonly stepBaseMultiplier: number;
  readonly gridAfter: readonly CascadeCell[];
}

export interface CascadeSpinResult {
  readonly serverSeedHash: string;
  readonly clientSeed: string;
  readonly nonce: number;
  readonly betMinor: number;
  readonly initialGrid: readonly CascadeCell[];
  readonly finalGrid: readonly CascadeCell[];
  readonly steps: readonly CascadeStep[];
  readonly tumbles: number;
  /** True when a winning grid remains after the 25th refill and is not scored. */
  readonly tumbleLimitReached: boolean;
  /** Winning symbols left unresolved by the hard tumble cap; never included in the payout. */
  readonly unresolvedWinningSymbols: readonly CascadeSymbol[];
  readonly baseMultiplier: number;
  readonly orbMultiplierSum: number;
  readonly appliedMultiplier: number;
  readonly totalMultiplier: number;
  readonly payoutMinor: number;
  readonly netDeltaMinor: number;
  readonly outcomeTier: EthicalOutcomeTier;
  /** Economic win indicator only; UI must also enforce the active policy's ldwCelebrationAllowed flag. */
  readonly celebrationEligible: boolean;
  /** Product declaration only; not a verified mathematical RTP result. */
  readonly declaredRtpPct: number;
}

function cloneGrid(grid: readonly CascadeCell[]): CascadeCell[] {
  return grid.map((cell) => ({
    symbol: cell.symbol,
    symbolIndex: cell.symbolIndex,
    orbMultiplier: cell.orbMultiplier,
  }));
}

function drawWeightedIndex(
  stream: DeterministicByteStream,
  cumulativeWeights: readonly number[],
  totalWeight: number,
): number {
  const roll = stream.nextInt(totalWeight);

  for (let index = 0; index < cumulativeWeights.length; index += 1) {
    if (roll < (cumulativeWeights[index] ?? totalWeight)) {
      return index;
    }
  }

  // This is unreachable when the cumulative table is valid. Throwing rather
  // than silently substituting a symbol makes corrupted configuration fail closed.
  throw new Error('Invalid Cascade cumulative weight table.');
}

function drawCell(stream: DeterministicByteStream): CascadeCell {
  const symbolIndex = drawWeightedIndex(stream, CUM_SYMBOL_WEIGHTS, 1_000);
  const symbol = CASCADE_SYMBOLS[symbolIndex];

  if (symbol === undefined) {
    throw new Error('Cascade symbol table is inconsistent with its weights.');
  }

  let orbMultiplier = 0;
  if (symbolIndex === 8) {
    const orbIndex = drawWeightedIndex(stream, CUM_ORB_WEIGHTS, 100);
    const orbValue = ORB_VALUES[orbIndex];

    if (orbValue === undefined) {
      throw new Error('Cascade orb value table is inconsistent with its weights.');
    }

    orbMultiplier = orbValue;
  }

  return { symbol, symbolIndex, orbMultiplier };
}

function assertValidBet(betMinor: number): void {
  if (
    !Number.isSafeInteger(betMinor) ||
    betMinor < CASCADE_MIN_BET_MINOR ||
    betMinor > CASCADE_MAX_BET_MINOR
  ) {
    throw new RangeError(
      `betMinor must be an integer between ${CASCADE_MIN_BET_MINOR} and ${CASCADE_MAX_BET_MINOR}.`,
    );
  }
}

function assertValidOutcomeInputs(
  betMinor: number,
  payoutMinor: number,
  totalMultiplier: number,
): void {
  if (!Number.isSafeInteger(betMinor) || betMinor < 1) {
    throw new RangeError('betMinor must be a positive safe integer.');
  }
  if (!Number.isSafeInteger(payoutMinor) || payoutMinor < 0) {
    throw new RangeError('payoutMinor must be a non-negative safe integer.');
  }
  if (!Number.isFinite(totalMultiplier) || totalMultiplier < 0) {
    throw new RangeError('totalMultiplier must be a finite non-negative number.');
  }
}

export function classifyEthicalOutcome(
  betMinor: number,
  payoutMinor: number,
  totalMultiplier: number,
): EthicalOutcomeTier {
  assertValidOutcomeInputs(betMinor, payoutMinor, totalMultiplier);

  if (payoutMinor <= 0) return 'LOSS';
  if (payoutMinor <= betMinor) return 'PARTIAL_RETURN';
  if (totalMultiplier < 10) return 'WIN';
  if (totalMultiplier < 25) return 'BIG_WIN';
  if (totalMultiplier < 50) return 'MEGA_WIN';
  return 'SYNAPSE_JACKPOT';
}

/**
 * Runs one complete Cascade round.
 *
 * The game-specific domain prefix is part of the client-seed input to the
 * deterministic stream. This prevents accidental reuse of the same stream
 * between games that use the same server seed/client seed/nonce tuple.
 *
 * Each successful tumble scores the symbols on gridBefore, removes every cell
 * belonging to a winning symbol, applies gravity and fills the empty cells.
 * The 25th tumble is fully resolved (including its refill); no 26th win check
 * is performed. Therefore finalGrid always equals the last step's gridAfter.
 */
export function spinNeuroCascade(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  betMinor: number,
): CascadeSpinResult {
  assertValidBet(betMinor);

  const stream = new DeterministicByteStream(
    serverSeed,
    `NEURO_CASCADE_V1:${clientSeed}`,
    nonce,
  );

  let grid: CascadeCell[] = Array.from(
    { length: CASCADE_CELLS },
    () => drawCell(stream),
  );
  const initialGrid = cloneGrid(grid);
  const steps: CascadeStep[] = [];
  let baseMultiplierHundredths = 0;

  for (let stepIndex = 1; stepIndex <= CASCADE_MAX_TUMBLES; stepIndex += 1) {
    const counts = new Int32Array(CASCADE_SYMBOLS.length);

    for (const cell of grid) {
      counts[cell.symbolIndex] = (counts[cell.symbolIndex] ?? 0) + 1;
    }

    const winningSymbolIndices: number[] = [];
    for (let symbolIndex = 0; symbolIndex < CASCADE_SYMBOLS.length - 1; symbolIndex += 1) {
      if ((counts[symbolIndex] ?? 0) >= 8) {
        winningSymbolIndices.push(symbolIndex);
      }
    }

    if (winningSymbolIndices.length === 0) {
      break;
    }

    const gridBefore = cloneGrid(grid);
    const winningSymbolSet = new Set(winningSymbolIndices);
    const winningSymbols = winningSymbolIndices.map((symbolIndex) => {
      const symbol = CASCADE_SYMBOLS[symbolIndex];
      if (symbol === undefined) {
        throw new Error('Cascade winning symbol index is out of range.');
      }
      return symbol;
    });

    const explodedIndices: number[] = [];
    const explodedMask = new Uint8Array(CASCADE_CELLS);

    for (let cellIndex = 0; cellIndex < CASCADE_CELLS; cellIndex += 1) {
      const cell = grid[cellIndex];
      if (cell !== undefined && winningSymbolSet.has(cell.symbolIndex)) {
        explodedMask[cellIndex] = 1;
        explodedIndices.push(cellIndex);
      }
    }

    let stepMultiplierHundredths = 0;
    for (const symbolIndex of winningSymbolIndices) {
      const count = counts[symbolIndex] ?? 0;
      const paytableTier = count <= 9 ? 0 : count <= 11 ? 1 : 2;
      const paytableRow = CASCADE_PAYTABLE[symbolIndex];

      if (paytableRow === undefined) {
        throw new Error('Cascade paytable does not contain a winning symbol row.');
      }

      stepMultiplierHundredths += Math.round(paytableRow[paytableTier] * 100);
    }

    baseMultiplierHundredths += stepMultiplierHundredths;

    const nextGrid = new Array<CascadeCell>(CASCADE_CELLS);

    for (let column = 0; column < CASCADE_COLS; column += 1) {
      const kept: CascadeCell[] = [];

      // Keep surviving symbols in their original vertical order.
      for (let row = CASCADE_ROWS - 1; row >= 0; row -= 1) {
        const cellIndex = row * CASCADE_COLS + column;
        if (explodedMask[cellIndex] === 0) {
          const cell = grid[cellIndex];
          if (cell !== undefined) kept.push(cell);
        }
      }

      const refillCount = CASCADE_ROWS - kept.length;
      const merged: CascadeCell[] = [];

      // New symbols enter above survivors and then fall into the open cells.
      for (let refillIndex = 0; refillIndex < refillCount; refillIndex += 1) {
        merged.push(drawCell(stream));
      }
      merged.push(...kept);

      if (merged.length !== CASCADE_ROWS) {
        throw new Error('Cascade gravity produced an invalid column height.');
      }

      for (let row = 0; row < CASCADE_ROWS; row += 1) {
        const cell = merged[row];
        if (cell === undefined) {
          throw new Error('Cascade refill produced an empty cell.');
        }
        nextGrid[row * CASCADE_COLS + column] = cell;
      }
    }

    grid = nextGrid;

    steps.push({
      stepIndex,
      gridBefore,
      winningSymbols,
      explodedIndices,
      stepBaseMultiplier: stepMultiplierHundredths / 100,
      gridAfter: cloneGrid(grid),
    });
  }

  const finalSymbolCounts = new Int32Array(CASCADE_SYMBOLS.length);
  for (const cell of grid) {
    finalSymbolCounts[cell.symbolIndex] = (finalSymbolCounts[cell.symbolIndex] ?? 0) + 1;
  }
  const unresolvedWinningSymbols = CASCADE_SYMBOLS.slice(0, -1).filter(
    (_symbol, symbolIndex) => (finalSymbolCounts[symbolIndex] ?? 0) >= 8,
  );
  const tumbleLimitReached =
    steps.length === CASCADE_MAX_TUMBLES && unresolvedWinningSymbols.length > 0;

  const baseMultiplier = baseMultiplierHundredths / 100;
  const orbMultiplierSum =
    baseMultiplier > 0
      ? grid.reduce((total, cell) => total + cell.orbMultiplier, 0)
      : 0;
  const appliedMultiplier =
    baseMultiplier > 0 ? Math.max(1, orbMultiplierSum) : 0;
  const totalMultiplier =
    baseMultiplier > 0
      ? Math.min(
          CASCADE_MAX_WIN_MULTIPLIER,
          Number((baseMultiplier * appliedMultiplier).toFixed(4)),
        )
      : 0;

  const payoutMinor = Math.round(betMinor * totalMultiplier);
  const netDeltaMinor = payoutMinor - betMinor;
  const outcomeTier = classifyEthicalOutcome(
    betMinor,
    payoutMinor,
    totalMultiplier,
  );

  return {
    serverSeedHash: sha256Hex(serverSeed),
    clientSeed,
    nonce,
    betMinor,
    initialGrid,
    finalGrid: cloneGrid(grid),
    steps,
    tumbles: steps.length,
    tumbleLimitReached,
    unresolvedWinningSymbols,
    baseMultiplier,
    orbMultiplierSum,
    appliedMultiplier,
    totalMultiplier,
    payoutMinor,
    netDeltaMinor,
    outcomeTier,
    celebrationEligible: payoutMinor > betMinor,
    declaredRtpPct: CASCADE_DECLARED_RTP_PCT,
  };
}

/** Returns the immutable configured symbol weights in symbol order. */
export function getCascadeSymbolWeights(): readonly number[] {
  return SYMBOL_WEIGHTS;
}
