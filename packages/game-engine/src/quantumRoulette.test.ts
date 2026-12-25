import { describe, expect, it } from 'vitest';
import {
  QUANTUM_ROULETTE_DECLARED_RTP_PCT,
  QUANTUM_ROULETTE_PROTOCOL_VERSION,
  QUANTUM_ROULETTE_THEORETICAL_RTP_PCT,
  RED_NUMBERS,
  ROULETTE_MAX_BETS_PER_SPIN,
  ROULETTE_MAX_BET_MINOR,
  ROULETTE_MIN_BET_MINOR,
  drawQuantumRouletteOutcome,
  getPocketColor,
  spinQuantumRoulette,
} from './quantumRoulette';

const SERVER_SEED = 'quantum-roulette-test-server-seed';
const CLIENT_SEED = 'client-seed-roulette';

describe('Quantum Roulette configuration', () => {
  it('pins the V1 protocol and theoretical RTP declaration', () => {
    expect(QUANTUM_ROULETTE_PROTOCOL_VERSION).toBe('QUANTUM_ROULETTE_V1');
    expect(QUANTUM_ROULETTE_THEORETICAL_RTP_PCT).toBeCloseTo((36 / 37) * 100, 12);
    expect(QUANTUM_ROULETTE_DECLARED_RTP_PCT).toBe(97.3);
  });

  it('derives 97.3% RTP from the configured Synapse draw weights', () => {
    const expectedSynapseCount =
      0.10 * 1 + 0.25 * 2 + 0.30 * 3 + 0.25 * 4 + 0.10 * 5;
    const expectedSynapseMultiplier =
      0.54 * 50 + 0.28 * 100 + 0.09 * 200 + 0.07 * 300 + 0.02 * 500;
    const expectedStraightGrossMultiplier =
      ((37 - expectedSynapseCount) * 30 +
        expectedSynapseCount * expectedSynapseMultiplier) /
      37;

    expect(expectedSynapseCount).toBe(3);
    expect(expectedSynapseMultiplier).toBe(104);
    expect(expectedStraightGrossMultiplier).toBe(36);
    expect((expectedStraightGrossMultiplier / 37) * 100).toBeCloseTo(
      QUANTUM_ROULETTE_THEORETICAL_RTP_PCT,
      12,
    );
  });

  it('uses the canonical red pocket set and prevents runtime mutation', () => {
    expect(RED_NUMBERS.size).toBe(18);
    expect([...RED_NUMBERS]).toEqual([
      1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
    ]);
    expect(() => (RED_NUMBERS as unknown as Set<number>).add(2)).toThrow(TypeError);
    expect(RED_NUMBERS.has(2)).toBe(false);
  });

  it.each([
    [0, 'GREEN'],
    [1, 'RED'],
    [2, 'BLACK'],
    [19, 'RED'],
    [36, 'RED'],
  ] as const)('maps pocket %i to %s', (pocket, color) => {
    expect(getPocketColor(pocket)).toBe(color);
  });

  it.each([-1, 37, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid pocket %s',
    (pocket) => {
      expect(() => getPocketColor(pocket)).toThrow(RangeError);
    },
  );
});

describe('Quantum Roulette deterministic outcome', () => {
  it('matches a pinned V1 outcome vector', () => {
    const result = drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, 17);

    expect(result.pocket).toBe(19);
    expect(result.synapseNumbers).toEqual([
      { number: 19, multiplier: 50 },
      { number: 17, multiplier: 50 },
      { number: 33, multiplier: 50 },
      { number: 10, multiplier: 50 },
    ]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.synapseNumbers)).toBe(true);
    expect(result.synapseNumbers.every((item) => Object.isFrozen(item))).toBe(true);
  });

  it('matches the non-Synapse straight-pocket vector', () => {
    const result = drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, 0);

    expect(result.pocket).toBe(7);
    expect(result.synapseNumbers).toEqual([{ number: 26, multiplier: 300 }]);
  });

  it('is deterministic and changes when the nonce changes', () => {
    const first = drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, 17);
    const repeated = drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, 17);
    const next = drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, 18);

    expect(first).toEqual(repeated);
    expect(next).not.toEqual(first);
  });

  it('draws every supported Synapse count and multiplier without duplicate pockets', () => {
    const observedCounts = new Set<number>();
    const observedMultipliers = new Set<number>();
    const observedPockets = new Set<number>();

    for (let nonce = 0; nonce < 500; nonce += 1) {
      const result = drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, nonce);
      const numbers = result.synapseNumbers.map((entry) => entry.number);

      expect(result.pocket).toBeGreaterThanOrEqual(0);
      expect(result.pocket).toBeLessThanOrEqual(36);
      expect(numbers.length).toBeGreaterThanOrEqual(1);
      expect(numbers.length).toBeLessThanOrEqual(5);
      expect(new Set(numbers).size).toBe(numbers.length);
      expect(numbers.every((number) => Number.isInteger(number) && number >= 0 && number <= 36)).toBe(true);
      expect(result.synapseNumbers.every((entry) => [50, 100, 200, 300, 500].includes(entry.multiplier))).toBe(true);

      observedCounts.add(numbers.length);
      observedPockets.add(result.pocket);
      for (const entry of result.synapseNumbers) observedMultipliers.add(entry.multiplier);
    }

    expect([...observedCounts].sort()).toEqual([1, 2, 3, 4, 5]);
    expect([...observedMultipliers].sort((a, b) => a - b)).toEqual([50, 100, 200, 300, 500]);
    expect(observedPockets.size).toBe(37);
  });
});

describe('Quantum Roulette bet settlement', () => {
  it('settles all bet types with gross-return multipliers', () => {
    const kinds = [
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
    ] as const;
    const bets = kinds.map((kind) =>
      kind === 'STRAIGHT'
        ? { kind, number: 19, amountMinor: 100 }
        : { kind, amountMinor: 100 },
    );
    const result = spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 17, bets);

    expect(result.pocket).toBe(19);
    expect(result.color).toBe('RED');
    expect(result.serverSeedHash).toBe(
      '731427dc6660761d75f1573a521ecfd28deb663167a38cdc104ee3bd83bec436',
    );
    expect(result.totalBetMinor).toBe(1_000);
    expect(result.totalPayoutMinor).toBe(5_900);
    expect(result.netDeltaMinor).toBe(4_900);
    expect(result.celebrationEligible).toBe(true);
    expect(result.declaredRtpPct).toBe(97.3);
    expect(result.settlements.map((settlement) => settlement.multiplierApplied)).toEqual([
      50, 2, 0, 0, 2, 0, 2, 0, 3, 0,
    ]);
    expect(result.settlements.map((settlement) => settlement.payoutMinor)).toEqual([
      5_000, 200, 0, 0, 200, 0, 200, 0, 300, 0,
    ]);
    expect(result.settlements.every((settlement) => Object.isFrozen(settlement))).toBe(true);
    expect(result.settlements.every((settlement) => Object.isFrozen(settlement.bet))).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.settlements)).toBe(true);
  });

  it('uses the base gross multiplier of 30 when a straight pocket is not a Synapse pocket', () => {
    const result = spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 0, [
      { kind: 'STRAIGHT', number: 7, amountMinor: 100 },
    ]);

    expect(result.pocket).toBe(7);
    expect(result.synapseNumbers.some((entry) => entry.number === 7)).toBe(false);
    expect(result.settlements[0]?.won).toBe(true);
    expect(result.settlements[0]?.multiplierApplied).toBe(30);
    expect(result.settlements[0]?.payoutMinor).toBe(3_000);
  });

  it('covers winning black/even/low/first-dozen and red/even/high/third-dozen settlements', () => {
    const blackEven = spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 68, [
      { kind: 'BLACK', amountMinor: 100 },
      { kind: 'RED', amountMinor: 100 },
      { kind: 'EVEN', amountMinor: 100 },
      { kind: 'ODD', amountMinor: 100 },
      { kind: 'LOW', amountMinor: 100 },
      { kind: 'HIGH', amountMinor: 100 },
      { kind: 'DOZEN_1', amountMinor: 100 },
      { kind: 'DOZEN_2', amountMinor: 100 },
      { kind: 'DOZEN_3', amountMinor: 100 },
      { kind: 'STRAIGHT', number: 2, amountMinor: 100 },
    ]);

    expect(blackEven.pocket).toBe(2);
    expect(blackEven.color).toBe('BLACK');
    expect(blackEven.settlements.map((settlement) => settlement.won)).toEqual([
      true, false, true, false, true, false, true, false, false, true,
    ]);
    expect(blackEven.settlements.map((settlement) => settlement.multiplierApplied)).toEqual([
      2, 0, 2, 0, 2, 0, 3, 0, 0, 30,
    ]);

    const redHigh = spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 40, [
      { kind: 'RED', amountMinor: 100 },
      { kind: 'BLACK', amountMinor: 100 },
      { kind: 'EVEN', amountMinor: 100 },
      { kind: 'ODD', amountMinor: 100 },
      { kind: 'LOW', amountMinor: 100 },
      { kind: 'HIGH', amountMinor: 100 },
      { kind: 'DOZEN_1', amountMinor: 100 },
      { kind: 'DOZEN_2', amountMinor: 100 },
      { kind: 'DOZEN_3', amountMinor: 100 },
      { kind: 'STRAIGHT', number: 30, amountMinor: 100 },
    ]);

    expect(redHigh.pocket).toBe(30);
    expect(redHigh.color).toBe('RED');
    expect(redHigh.settlements.map((settlement) => settlement.won)).toEqual([
      true, false, true, false, false, true, false, false, true, true,
    ]);
    expect(redHigh.settlements.map((settlement) => settlement.multiplierApplied)).toEqual([
      2, 0, 2, 0, 0, 2, 0, 0, 3, 30,
    ]);
  });

  it('marks a fully losing spin as not celebration eligible', () => {
    const result = spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 0, [
      { kind: 'STRAIGHT', number: 8, amountMinor: 100 },
    ]);

    expect(result.pocket).toBe(7);
    expect(result.totalPayoutMinor).toBe(0);
    expect(result.netDeltaMinor).toBe(-100);
    expect(result.celebrationEligible).toBe(false);
  });

  it('keeps green zero out of even-money, low/high and dozen bets', () => {
    const result = spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 23, [
      { kind: 'RED', amountMinor: 100 },
      { kind: 'BLACK', amountMinor: 100 },
      { kind: 'EVEN', amountMinor: 100 },
      { kind: 'ODD', amountMinor: 100 },
      { kind: 'LOW', amountMinor: 100 },
      { kind: 'HIGH', amountMinor: 100 },
      { kind: 'DOZEN_1', amountMinor: 100 },
      { kind: 'DOZEN_2', amountMinor: 100 },
      { kind: 'DOZEN_3', amountMinor: 100 },
      { kind: 'STRAIGHT', number: 0, amountMinor: 100 },
    ]);

    expect(result.pocket).toBe(0);
    expect(result.color).toBe('GREEN');
    expect(result.settlements.map((settlement) => settlement.won)).toEqual([
      false, false, false, false, false, false, false, false, false, true,
    ]);
    expect(result.settlements.map((settlement) => settlement.multiplierApplied)).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 0, 30,
    ]);
    expect(result.totalPayoutMinor).toBe(3_000);
  });

  it('snapshots input bets so later caller mutations cannot alter a result', () => {
    const bet = { kind: 'RED' as const, amountMinor: 100 };
    const bets = [bet];
    const result = spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 17, bets);

    bet.amountMinor = 50_000;
    bets.push({ kind: 'BLACK', amountMinor: 100 });

    expect(result.totalBetMinor).toBe(100);
    expect(result.settlements).toHaveLength(1);
    expect(result.settlements[0]?.bet.amountMinor).toBe(100);
  });
});

describe('Quantum Roulette input validation', () => {
  it('rejects invalid seed inputs and nonces', () => {
    expect(() => drawQuantumRouletteOutcome('', CLIENT_SEED, 1)).toThrow(RangeError);
    expect(() => drawQuantumRouletteOutcome('x'.repeat(513), CLIENT_SEED, 1)).toThrow(RangeError);
    expect(() => drawQuantumRouletteOutcome(SERVER_SEED, 'short', 1)).toThrow(RangeError);
    expect(() => drawQuantumRouletteOutcome(SERVER_SEED, 'client\nseed', 1)).toThrow(RangeError);
    expect(() => drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, -1)).toThrow(RangeError);
    expect(() => drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, 1.5)).toThrow(RangeError);
    expect(() => drawQuantumRouletteOutcome(SERVER_SEED, CLIENT_SEED, Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });

  it('rejects empty, excessive and non-array bet collections', () => {
    expect(() => spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 1, [])).toThrow(RangeError);
    expect(() =>
      spinQuantumRoulette(
        SERVER_SEED,
        CLIENT_SEED,
        1,
        Array.from({ length: ROULETTE_MAX_BETS_PER_SPIN + 1 }, () => ({
          kind: 'RED' as const,
          amountMinor: ROULETTE_MIN_BET_MINOR,
        })),
      ),
    ).toThrow(RangeError);
    expect(() =>
      spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 1, null as unknown as []),
    ).toThrow(TypeError);
  });

  it.each([
    { kind: 'STRAIGHT', amountMinor: 100 },
    { kind: 'STRAIGHT', number: -1, amountMinor: 100 },
    { kind: 'STRAIGHT', number: 37, amountMinor: 100 },
    { kind: 'STRAIGHT', number: 1.5, amountMinor: 100 },
    { kind: 'RED', number: 1, amountMinor: 100 },
    { kind: 'UNKNOWN', amountMinor: 100 },
    { kind: 'RED', amountMinor: 99 },
    { kind: 'RED', amountMinor: ROULETTE_MAX_BET_MINOR + 1 },
    { kind: 'RED', amountMinor: 100.5 },
    { kind: 'RED', amountMinor: Number.NaN },
    { kind: 'RED', amountMinor: Number.POSITIVE_INFINITY },
  ])('rejects malformed bet %#', (bet) => {
    expect(() =>
      spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 1, [bet] as never),
    ).toThrow();
  });

  it('rejects unknown fields and accessor-based bet objects', () => {
    expect(() =>
      spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 1, [
        { kind: 'RED', amountMinor: 100, unexpected: true },
      ] as never),
    ).toThrow(TypeError);

    const accessorBet = Object.defineProperty(
      { kind: 'RED', amountMinor: 100 },
      'amountMinor',
      { get: () => 100 },
    );
    expect(() =>
      spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 1, [accessorBet] as never),
    ).toThrow(TypeError);
  });

  it('accepts inclusive stake limits', () => {
    expect(() =>
      spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 1, [
        { kind: 'RED', amountMinor: ROULETTE_MIN_BET_MINOR },
      ]),
    ).not.toThrow();
    expect(() =>
      spinQuantumRoulette(SERVER_SEED, CLIENT_SEED, 1, [
        { kind: 'RED', amountMinor: ROULETTE_MAX_BET_MINOR },
      ]),
    ).not.toThrow();
  });
});
