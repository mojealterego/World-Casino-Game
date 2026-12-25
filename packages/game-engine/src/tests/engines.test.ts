import { describe, expect, it } from 'vitest';
import {
  buildReverseHashChain,
  computeCrashPoint,
  drawQuantumRouletteOutcome,
  getDisclosedOdds,
  openNeuralCase,
  sha256Hex,
  spinNeuroCascade,
  spinQuantumRoulette,
  verifyServerSeedCommitment,
} from '../index.ts';

const TEST_SERVER_SEED = 'neuro-synapse-test-server-seed-2026-v1';
const TEST_CLIENT_SEED = 'player-client-seed-alpha';

describe('Provably Fair cryptographic vectors', () => {
  it('matches the exact SHA-256 commitment vector', () => {
    const hash = sha256Hex(TEST_SERVER_SEED);

    expect(hash).toBe('f114e2543ec2694a2ab54854d36aafe0d36488495d8dc651afa4221f9a051e72');
    expect(verifyServerSeedCommitment(TEST_SERVER_SEED, hash)).toBe(true);
    expect(verifyServerSeedCommitment(TEST_SERVER_SEED, '0'.repeat(64))).toBe(false);
  });

  it('builds a verifiable reverse SHA-256 hash chain for Crash', () => {
    const chain = buildReverseHashChain(TEST_SERVER_SEED, 10);

    expect(chain).toHaveLength(10);
    expect(chain.at(-1)).toBe(sha256Hex(TEST_SERVER_SEED));

    for (let index = 1; index < chain.length; index += 1) {
      expect(sha256Hex(chain[index]!)).toBe(chain[index - 1]);
    }
  });

  it('handles the empty-chain boundary without fabricating entries', () => {
    expect(buildReverseHashChain(TEST_SERVER_SEED, 0)).toEqual([]);
  });
});

describe('Synapse Crash math (98.00% configured RTP)', () => {
  it('reproduces the deterministic crash point vector exactly', () => {
    expect(computeCrashPoint(TEST_SERVER_SEED, TEST_CLIENT_SEED, 0.02)).toBe(6.57);
  });
});

describe('Quantum Pulse Roulette V1', () => {
  it('reproduces deterministic roulette vectors for nonces 1 and 2', () => {
    const first = drawQuantumRouletteOutcome(TEST_SERVER_SEED, TEST_CLIENT_SEED, 1);
    expect(first).toEqual({
      pocket: 17,
      synapseNumbers: [
        { number: 21, multiplier: 50 },
        { number: 34, multiplier: 50 },
        { number: 19, multiplier: 50 },
      ],
    });

    const second = drawQuantumRouletteOutcome(TEST_SERVER_SEED, TEST_CLIENT_SEED, 2);
    expect(second).toEqual({
      pocket: 34,
      synapseNumbers: [
        { number: 5, multiplier: 100 },
        { number: 17, multiplier: 50 },
      ],
    });
  });

  it('settles a straight-up win and suppresses celebration on a net loss', () => {
    const winResult = spinQuantumRoulette(TEST_SERVER_SEED, TEST_CLIENT_SEED, 1, [
      { kind: 'STRAIGHT', number: 17, amountMinor: 1_000 },
    ]);

    expect(winResult.pocket).toBe(17);
    expect(winResult.totalPayoutMinor).toBe(30_000);
    expect(winResult.netDeltaMinor).toBe(29_000);
    expect(winResult.celebrationEligible).toBe(true);

    const partialResult = spinQuantumRoulette(TEST_SERVER_SEED, TEST_CLIENT_SEED, 1, [
      { kind: 'RED', amountMinor: 1_000 },
      { kind: 'ODD', amountMinor: 1_000 },
      { kind: 'EVEN', amountMinor: 1_000 },
    ]);

    expect(partialResult.pocket).toBe(17);
    expect(partialResult.totalBetMinor).toBe(3_000);
    expect(partialResult.totalPayoutMinor).toBe(2_000);
    expect(partialResult.netDeltaMinor).toBe(-1_000);
    expect(partialResult.celebrationEligible).toBe(false);
  });
});

describe('Neuro-Cascade 6x5 and ethical outcome classification', () => {
  it('matches deterministic LOSS, PARTIAL_RETURN, WIN and BIG_WIN vectors', () => {
    const partialReturn = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 5, 1_000);
    expect(partialReturn.tumbles).toBe(2);
    expect(partialReturn.totalMultiplier).toBe(0.34);
    expect(partialReturn.payoutMinor).toBe(340);
    expect(partialReturn.outcomeTier).toBe('PARTIAL_RETURN');
    expect(partialReturn.celebrationEligible).toBe(false);

    const loss = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 2, 1_000);
    expect(loss.tumbles).toBe(0);
    expect(loss.payoutMinor).toBe(0);
    expect(loss.outcomeTier).toBe('LOSS');
    expect(loss.celebrationEligible).toBe(false);

    const win = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 13, 1_000);
    expect(win.tumbles).toBe(2);
    expect(win.totalMultiplier).toBe(1.01);
    expect(win.payoutMinor).toBe(1_010);
    expect(win.outcomeTier).toBe('WIN');
    expect(win.celebrationEligible).toBe(true);

    const bigWin = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 14, 1_000);
    expect(bigWin.tumbles).toBe(4);
    expect(bigWin.orbMultiplierSum).toBe(25);
    expect(bigWin.totalMultiplier).toBe(22.25);
    expect(bigWin.payoutMinor).toBe(22_250);
    expect(bigWin.outcomeTier).toBe('BIG_WIN');
    expect(bigWin.celebrationEligible).toBe(true);
  });

  it('is deterministic for identical inputs and returns structurally complete grids', () => {
    const first = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 1_000);
    const repeated = spinNeuroCascade(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 1_000);

    expect(first).toEqual(repeated);
    expect(first.initialGrid).toHaveLength(30);
    expect(first.finalGrid).toHaveLength(30);
    expect(first.serverSeedHash).toBe(sha256Hex(TEST_SERVER_SEED));
  });
});

describe('Transparent Neural Cases with disclosed odds', () => {
  it('discloses probabilities summing to exactly 100.00%', () => {
    const odds = getDisclosedOdds('CYBER_STARTER');
    const probabilityTotal = odds.reduce((total, row) => total + row.probabilityPct, 0);

    expect(odds.map((row) => row.probabilityPct)).toEqual([60, 26, 10, 3.5, 0.5]);
    expect(Number(probabilityTotal.toFixed(2))).toBe(100);
  });

  it('matches a deterministic V1 opening vector and its celebration rule', () => {
    const first = openNeuralCase(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 'CYBER_STARTER');
    const repeated = openNeuralCase(TEST_SERVER_SEED, TEST_CLIENT_SEED, 7, 'CYBER_STARTER');

    expect(first).toEqual(repeated);
    expect(first.protocolVersion).toBe('NEURAL_CASES_V1');
    expect(first.rollBps).toBe(2_166);
    expect(first.wonItem.itemId).toBe('cs_pulse_1');
    expect(first.chipRewardMinor).toBe(500);
    expect(first.celebrationEligible).toBe(first.chipRewardMinor > first.priceMinor);
    expect(first.celebrationEligible).toBe(false);
  });
});
