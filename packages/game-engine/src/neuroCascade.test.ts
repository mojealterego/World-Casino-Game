import { describe, expect, it } from 'vitest';
import {
  CASCADE_CELLS,
  CASCADE_COLS,
  CASCADE_DECLARED_RTP_PCT,
  CASCADE_MAX_BET_MINOR,
  CASCADE_MAX_TUMBLES,
  CASCADE_MIN_BET_MINOR,
  CASCADE_PAYTABLE,
  CASCADE_ROWS,
  CASCADE_SYMBOLS,
  classifyEthicalOutcome,
  getCascadeSymbolWeights,
  spinNeuroCascade,
} from './neuroCascade';

const TEST_SERVER_SEED = 'neuro-cascade-test-server-seed';
const TEST_CLIENT_SEED = 'client-seed-cascade';

describe('Neuro-Cascade configuration', () => {
  it('defines a 6x5 grid and a complete paytable', () => {
    expect(CASCADE_ROWS).toBe(5);
    expect(CASCADE_COLS).toBe(6);
    expect(CASCADE_CELLS).toBe(30);
    expect(CASCADE_PAYTABLE).toHaveLength(CASCADE_SYMBOLS.length - 1);
    expect(CASCADE_PAYTABLE.every((row) => row.length === 3)).toBe(true);
  });

  it('uses immutable weights that sum to exactly 1000', () => {
    const weights = getCascadeSymbolWeights();

    expect(weights).toHaveLength(CASCADE_SYMBOLS.length);
    expect(weights.every((weight) => Number.isInteger(weight) && weight > 0)).toBe(true);
    expect(weights.reduce((sum, weight) => sum + weight, 0)).toBe(1_000);
    expect(Object.isFrozen(weights)).toBe(true);
  });

  it('keeps the declared RTP separate from verified RTP', () => {
    expect(CASCADE_DECLARED_RTP_PCT).toBe(97.44);
  });
});

describe('classifyEthicalOutcome', () => {
  it.each([
    [100, 0, 0, 'LOSS'],
    [100, 1, 0.01, 'PARTIAL_RETURN'],
    [100, 100, 1, 'PARTIAL_RETURN'],
    [100, 150, 1.5, 'WIN'],
    [100, 1_000, 10, 'BIG_WIN'],
    [100, 2_500, 25, 'MEGA_WIN'],
    [100, 5_000, 50, 'SYNAPSE_JACKPOT'],
  ] as const)('classifies payout=%i multiplier=%f as %s', (bet, payout, multiplier, expected) => {
    expect(classifyEthicalOutcome(bet, payout, multiplier)).toBe(expected);
  });

  it('rejects invalid classification inputs', () => {
    expect(() => classifyEthicalOutcome(0, 0, 0)).toThrow(RangeError);
    expect(() => classifyEthicalOutcome(100, -1, 1)).toThrow(RangeError);
    expect(() => classifyEthicalOutcome(100, 100, Number.NaN)).toThrow(RangeError);
    expect(() => classifyEthicalOutcome(100, 100, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('spinNeuroCascade', () => {
  it('produces a deterministic 30-cell result for identical inputs', () => {
    const first = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 1_000);
    const second = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 1_000);

    expect(first).toEqual(second);
    expect(first.initialGrid).toHaveLength(CASCADE_CELLS);
    expect(first.finalGrid).toHaveLength(CASCADE_CELLS);
    expect(first.serverSeedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(first.clientSeed).toBe(TEST_CLIENT_SEED);
    expect(first.nonce).toBe(7);
  });

  it('matches a pinned initial-grid vector for cross-runtime reproducibility', () => {
    const result = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 1_000);

    expect(result.initialGrid.map((cell) => cell.symbolIndex)).toEqual([
      2, 7, 7, 2, 0, 1, 7, 1, 2, 4,
      2, 0, 4, 8, 6, 3, 1, 2, 1, 4,
      3, 1, 7, 3, 1, 5, 6, 2, 7, 5,
    ]);
    expect(result.initialGrid.map((cell) => cell.orbMultiplier)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 10, 0, 0, 0, 0, 0, 0,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  it('changes the initial layout when the nonce changes', () => {
    const first = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 1_000);
    const second = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 8, 1_000);

    expect(first.initialGrid).not.toEqual(second.initialGrid);
  });

  it('maintains valid symbols and orb values in every cell', () => {
    const result = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 11, 1_000);

    for (const cell of [...result.initialGrid, ...result.finalGrid]) {
      expect(CASCADE_SYMBOLS[cell.symbolIndex]).toBe(cell.symbol);
      expect(cell.orbMultiplier).toBeGreaterThanOrEqual(0);
      if (cell.symbol === 'MULT_ORB') {
        expect([2, 3, 5, 10, 25, 50]).toContain(cell.orbMultiplier);
      } else {
        expect(cell.orbMultiplier).toBe(0);
      }
    }
  });

  it('fully resolves each recorded winning step and preserves gravity invariants', () => {
    const result = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 19, 1_000);

    expect(result.tumbles).toBe(result.steps.length);
    expect(result.tumbles).toBeLessThanOrEqual(CASCADE_MAX_TUMBLES);
    expect(result.tumbleLimitReached).toBe(
      result.tumbles === CASCADE_MAX_TUMBLES &&
      result.unresolvedWinningSymbols.length > 0,
    );

    for (const symbol of result.unresolvedWinningSymbols) {
      expect(result.finalGrid.filter((cell) => cell.symbol === symbol).length).toBeGreaterThanOrEqual(8);
    }

    for (const [stepOffset, step] of result.steps.entries()) {
      expect(step.stepIndex).toBe(stepOffset + 1);
      expect(step.gridBefore).toHaveLength(CASCADE_CELLS);
      expect(step.gridAfter).toHaveLength(CASCADE_CELLS);
      expect(step.winningSymbols.length).toBeGreaterThan(0);

      const winning = new Set(step.winningSymbols);
      const expectedExploded = step.gridBefore.flatMap((cell, index) =>
        winning.has(cell.symbol) ? [index] : [],
      );

      expect(step.explodedIndices).toEqual(expectedExploded);
      expect(new Set(step.explodedIndices).size).toBe(step.explodedIndices.length);
      expect(step.explodedIndices.every((index) => index >= 0 && index < CASCADE_CELLS)).toBe(true);

      for (const symbol of step.winningSymbols) {
        expect(step.gridBefore.filter((cell) => cell.symbol === symbol).length).toBeGreaterThanOrEqual(8);
      }
    }

    if (result.steps.length > 0) {
      expect(result.finalGrid).toEqual(result.steps[result.steps.length - 1]?.gridAfter);
    }
  });

  it('keeps multiplier and payout arithmetic internally consistent', () => {
    const result = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 23, 5_000);
    const expectedBase = result.steps.reduce(
      (total, step) => total + step.stepBaseMultiplier,
      0,
    );
    const expectedOrbSum =
      result.baseMultiplier > 0
        ? result.finalGrid.reduce((total, cell) => total + cell.orbMultiplier, 0)
        : 0;
    const expectedApplied =
      result.baseMultiplier > 0 ? Math.max(1, expectedOrbSum) : 0;
    const expectedTotal =
      result.baseMultiplier > 0
        ? Math.min(5_000, Number((result.baseMultiplier * expectedApplied).toFixed(4)))
        : 0;

    expect(result.baseMultiplier).toBeCloseTo(expectedBase, 8);
    expect(result.orbMultiplierSum).toBe(expectedOrbSum);
    expect(result.appliedMultiplier).toBe(expectedApplied);
    expect(result.totalMultiplier).toBe(expectedTotal);
    expect(result.payoutMinor).toBe(Math.round(result.betMinor * expectedTotal));
    expect(result.netDeltaMinor).toBe(result.payoutMinor - result.betMinor);
    expect(result.celebrationEligible).toBe(result.payoutMinor > result.betMinor);
  });

  it('caps the number of tumble cycles and the total multiplier', () => {
    for (let nonce = 0; nonce < 100; nonce += 1) {
      const result = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, nonce, CASCADE_MAX_BET_MINOR);

      expect(result.tumbles).toBeLessThanOrEqual(CASCADE_MAX_TUMBLES);
      expect(result.totalMultiplier).toBeLessThanOrEqual(5_000);
      expect(Number.isSafeInteger(result.payoutMinor)).toBe(true);
    }
  });

  it('accepts inclusive stake limits', () => {
    expect(() => spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 1, CASCADE_MIN_BET_MINOR)).not.toThrow();
    expect(() => spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 1, CASCADE_MAX_BET_MINOR)).not.toThrow();
  });

  it.each([0, -1, 99, 100_001, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid stake %s',
    (betMinor) => {
      expect(() => spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 1, betMinor)).toThrow(RangeError);
    },
  );

  it('rejects invalid seeds and nonce', () => {
    expect(() => spinNeuroCascade('', TEST_CLIENT_SEED, 1, 1_000)).toThrow(RangeError);
    expect(() => spinNeuroCascade(TEST_SERVER_SEED, '', 1, 1_000)).toThrow(RangeError);
    expect(() => spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, -1, 1_000)).toThrow(RangeError);
    expect(() => spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 1.5, 1_000)).toThrow(RangeError);
  });
});
