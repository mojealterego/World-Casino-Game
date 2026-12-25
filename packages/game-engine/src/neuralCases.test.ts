import { describe, expect, it } from 'vitest';
import {
  NEURAL_CASES,
  NEURAL_CASES_PROTOCOL_VERSION,
  NEURAL_CASE_WEIGHT_TOTAL_BPS,
  getDisclosedOdds,
  getExpectedCaseRewardMinor,
  openNeuralCase,
} from './neuralCases';

const SERVER_SEED = 'neural-cases-test-server-seed';
const CLIENT_SEED = 'client-seed-cases';

describe('Neural Cases catalogue and disclosed odds', () => {
  it('exposes three immutable cases with complete 10,000 BPS distributions', () => {
    expect(Object.keys(NEURAL_CASES)).toEqual([
      'CYBER_STARTER',
      'QUANTUM_CORE',
      'APEX_VAULT',
    ]);

    for (const definition of Object.values(NEURAL_CASES)) {
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.items)).toBe(true);
      expect(definition.items.every((item) => Object.isFrozen(item))).toBe(true);
      expect(definition.items.reduce((sum, item) => sum + item.weightBps, 0)).toBe(
        NEURAL_CASE_WEIGHT_TOTAL_BPS,
      );
      expect(new Set(definition.items.map((item) => item.itemId)).size).toBe(
        definition.items.length,
      );
      expect(new Set(definition.items.map((item) => item.shardId)).size).toBe(
        definition.items.length,
      );
    }
  });

  it('discloses the exact probability table for all cases', () => {
    for (const caseId of Object.keys(NEURAL_CASES) as Array<keyof typeof NEURAL_CASES>) {
      const odds = getDisclosedOdds(caseId);
      expect(odds.map((entry) => entry.probabilityPct)).toEqual([
        60, 26, 10, 3.5, 0.5,
      ]);
      expect(odds.reduce((sum, entry) => sum + entry.probabilityPct, 0)).toBe(100);
      expect(Object.isFrozen(odds)).toBe(true);
      expect(odds.every((entry) => Object.isFrozen(entry))).toBe(true);
    }
  });

  it('calculates the 10.97x expected virtual reward in each case', () => {
    expect(getExpectedCaseRewardMinor('CYBER_STARTER')).toBe(10_970);
    expect(getExpectedCaseRewardMinor('QUANTUM_CORE')).toBe(54_850);
    expect(getExpectedCaseRewardMinor('APEX_VAULT')).toBe(219_400);

    for (const definition of Object.values(NEURAL_CASES)) {
      expect(getExpectedCaseRewardMinor(definition.caseId) / definition.priceMinor).toBeCloseTo(
        10.97,
        12,
      );
    }
  });

  it('rejects unknown case identifiers at runtime', () => {
    expect(() => getDisclosedOdds('UNKNOWN' as never)).toThrow(RangeError);
    expect(() => getExpectedCaseRewardMinor('UNKNOWN' as never)).toThrow(RangeError);
  });
});

describe('Neural Cases deterministic opening', () => {
  it('pins the V1 roll and reward selection vectors', () => {
    const common = openNeuralCase(SERVER_SEED, CLIENT_SEED, 0, 'CYBER_STARTER');
    expect(common.rollBps).toBe(4_493);
    expect(common.wonItem.itemId).toBe('cs_pulse_1');
    expect(common.chipRewardMinor).toBe(500);

    const rare = openNeuralCase(SERVER_SEED, CLIENT_SEED, 2, 'QUANTUM_CORE');
    expect(rare.rollBps).toBe(8_048);
    expect(rare.wonItem.itemId).toBe('qc_orbit_2');
    expect(rare.chipRewardMinor).toBe(6_000);

    const epic = openNeuralCase(SERVER_SEED, CLIENT_SEED, 3, 'CYBER_STARTER');
    expect(epic.rollBps).toBe(9_277);
    expect(epic.wonItem.itemId).toBe('cs_cortex_3');
    expect(epic.chipRewardMinor).toBe(2_400);

    const mythic = openNeuralCase(SERVER_SEED, CLIENT_SEED, 275, 'CYBER_STARTER');
    expect(mythic.rollBps).toBe(9_969);
    expect(mythic.wonItem.itemId).toBe('cs_singularity');
    expect(mythic.chipRewardMinor).toBe(14_000);
  });

  it('is deterministic for identical inputs and changes with nonce', () => {
    const first = openNeuralCase(SERVER_SEED, CLIENT_SEED, 0, 'APEX_VAULT');
    const repeated = openNeuralCase(SERVER_SEED, CLIENT_SEED, 0, 'APEX_VAULT');
    const next = openNeuralCase(SERVER_SEED, CLIENT_SEED, 1, 'APEX_VAULT');

    expect(first).toEqual(repeated);
    expect(next.rollBps).not.toBe(first.rollBps);
  });

  it('keeps the result and all nested public data immutable', () => {
    const result = openNeuralCase(SERVER_SEED, CLIENT_SEED, 1, 'CYBER_STARTER');

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.wonItem)).toBe(true);
    expect(Object.isFrozen(result.disclosedOdds)).toBe(true);
    expect(result.disclosedOdds.every((entry) => Object.isFrozen(entry))).toBe(true);
  });

  it('reports positive virtual delta only when reward exceeds the case price', () => {
    const common = openNeuralCase(SERVER_SEED, CLIENT_SEED, 0, 'CYBER_STARTER');
    const mythic = openNeuralCase(SERVER_SEED, CLIENT_SEED, 1, 'CYBER_STARTER');

    expect(common.celebrationEligible).toBe(false);
    expect(mythic.celebrationEligible).toBe(true);
  });
});

describe('Neural Cases input validation', () => {
  it('rejects invalid server/client seeds and nonces', () => {
    expect(() => openNeuralCase('', CLIENT_SEED, 0, 'CYBER_STARTER')).toThrow(RangeError);
    expect(() => openNeuralCase('x'.repeat(513), CLIENT_SEED, 0, 'CYBER_STARTER')).toThrow(RangeError);
    expect(() => openNeuralCase(SERVER_SEED, 'short', 0, 'CYBER_STARTER')).toThrow(RangeError);
    expect(() => openNeuralCase(SERVER_SEED, 'client\nseed', 0, 'CYBER_STARTER')).toThrow(RangeError);
    expect(() => openNeuralCase(SERVER_SEED, CLIENT_SEED, -1, 'CYBER_STARTER')).toThrow(RangeError);
    expect(() => openNeuralCase(SERVER_SEED, CLIENT_SEED, 1.5, 'CYBER_STARTER')).toThrow(RangeError);
    expect(() =>
      openNeuralCase(SERVER_SEED, CLIENT_SEED, Number.MAX_SAFE_INTEGER + 1, 'CYBER_STARTER'),
    ).toThrow(RangeError);
  });

  it('rejects an unknown case before drawing', () => {
    expect(() =>
      openNeuralCase(SERVER_SEED, CLIENT_SEED, 0, 'NOT_A_CASE' as never),
    ).toThrow(RangeError);
  });
});
