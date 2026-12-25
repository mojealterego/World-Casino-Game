import { describe, expect, it } from 'vitest';
import {
  CRASH_DEFAULT_HOUSE_EDGE,
  CRASH_GROWTH_RATE_PER_SEC,
  CRASH_MAX_BET_MINOR,
  CRASH_MAX_MULTIPLIER,
  calculateCrashNetDeltaMinor,
  calculateCrashPayoutMinor,
  computeCrashPoint,
  elapsedMsForMultiplier,
  getCrashDeclaredRtpPct,
  multiplierAtElapsedMs,
  verifyCrashRound,
} from './synapseCrash';

describe('Synapse Crash crash-point derivation', () => {
  it('matches a pinned HMAC-SHA256 and crash-point vector', () => {
    const verification = verifyCrashRound('round-hash-vector', 'public-salt-vector');

    expect(verification.hmacHex).toBe(
      'cba1299280c884754b2660ff2d2578f959db910dd251d21e018a829a58cd12bd',
    );
    expect(verification.crashPoint).toBe(479.04);
    expect(verification.declaredRtpPct).toBe(98);
    expect(computeCrashPoint('round-hash-vector', 'public-salt-vector')).toBe(479.04);
  });

  it('is deterministic for identical inputs', () => {
    expect(computeCrashPoint('same-round', 'same-salt')).toBe(
      computeCrashPoint('same-round', 'same-salt'),
    );
  });

  it('changes the derived point when public salt changes', () => {
    expect(computeCrashPoint('same-round', 'salt-a')).not.toBe(
      computeCrashPoint('same-round', 'salt-b'),
    );
  });

  it('clamps the result to the supported multiplier range', () => {
    for (let index = 0; index < 100; index += 1) {
      const point = computeCrashPoint(`round-${index}`, 'public-salt');
      expect(point).toBeGreaterThanOrEqual(1);
      expect(point).toBeLessThanOrEqual(CRASH_MAX_MULTIPLIER);
      expect(Math.round(point * 100)).toBe(point * 100);
    }
  });

  it('rejects empty or oversized hash and salt values', () => {
    expect(() => computeCrashPoint('', 'salt')).toThrow(TypeError);
    expect(() => computeCrashPoint('hash', '')).toThrow(TypeError);
    expect(() => computeCrashPoint('x'.repeat(513), 'salt')).toThrow(TypeError);
    expect(() => computeCrashPoint('hash', 'x'.repeat(513))).toThrow(TypeError);
  });

  it.each([-1, 1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects invalid house edge %s',
    (edge) => {
      expect(() => computeCrashPoint('hash', 'salt', edge)).toThrow(RangeError);
    },
  );

  it('accepts zero house edge and values below one', () => {
    expect(computeCrashPoint('hash', 'salt', 0)).toBeGreaterThanOrEqual(1);
    expect(computeCrashPoint('hash', 'salt', 0.999)).toBeGreaterThanOrEqual(1);
  });

  it('returns an immutable verification record and configured RTP', () => {
    const result = verifyCrashRound('round', 'salt', 0.035);

    expect(Object.isFrozen(result)).toBe(true);
    expect(result.declaredRtpPct).toBe(96.5);
    expect(getCrashDeclaredRtpPct(0.035)).toBe(96.5);
  });
});

describe('Synapse Crash multiplier curve', () => {
  it('starts at 1.00 and never exceeds the configured cap', () => {
    expect(multiplierAtElapsedMs(0)).toBe(1);
    expect(multiplierAtElapsedMs(1)).toBeGreaterThanOrEqual(1);
    expect(multiplierAtElapsedMs(10_000_000)).toBe(CRASH_MAX_MULTIPLIER);
  });

  it('is monotonic over increasing elapsed times', () => {
    let previous = 1;

    for (let elapsedMs = 0; elapsedMs <= 300_000; elapsedMs += 250) {
      const current = multiplierAtElapsedMs(elapsedMs);
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current;
    }
  });

  it('follows the configured exponential growth rate within cent precision', () => {
    const elapsedMs = 10_000;
    const expected = Math.floor(Math.exp(CRASH_GROWTH_RATE_PER_SEC * 10) * 100) / 100;

    expect(multiplierAtElapsedMs(elapsedMs)).toBe(expected);
  });

  it('returns the theoretical inverse time for selected multipliers', () => {
    for (const target of [1, 1.5, 2, 5, 10, 25, 100, 1_000, 10_000]) {
      const elapsedMs = elapsedMsForMultiplier(target);
      expect(elapsedMs).toBeGreaterThanOrEqual(0);
      expect(Math.abs(elapsedMs - (Math.log(target) / CRASH_GROWTH_RATE_PER_SEC) * 1_000))
        .toBeLessThanOrEqual(0.5);
    }
  });

  it('rejects negative, NaN and infinite elapsed time', () => {
    for (const elapsedMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => multiplierAtElapsedMs(elapsedMs)).toThrow(RangeError);
    }
  });

  it('rejects invalid target multipliers', () => {
    for (const target of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, CRASH_MAX_MULTIPLIER + 1]) {
      expect(() => elapsedMsForMultiplier(target)).toThrow(RangeError);
    }
  });
});

describe('Synapse Crash payout arithmetic', () => {
  it('calculates gross payout using minor currency units', () => {
    expect(calculateCrashPayoutMinor(1_000, 2)).toBe(2_000);
    expect(calculateCrashPayoutMinor(1_001, 1.5)).toBe(1_502);
    expect(calculateCrashPayoutMinor(1, 1.5)).toBe(2);
  });

  it('calculates net delta separately from gross payout', () => {
    expect(calculateCrashNetDeltaMinor(1_000, 2)).toBe(1_000);
    expect(calculateCrashNetDeltaMinor(1_000, 1)).toBe(0);
  });

  it('accepts the configured maximum bet', () => {
    expect(calculateCrashPayoutMinor(CRASH_MAX_BET_MINOR, 1)).toBe(CRASH_MAX_BET_MINOR);
  });

  it('rejects invalid stakes and cashout multipliers', () => {
    for (const bet of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, CRASH_MAX_BET_MINOR + 1]) {
      expect(() => calculateCrashPayoutMinor(bet, 2)).toThrow(RangeError);
    }
    for (const multiplier of [0, 0.99, -1, Number.NaN, Number.POSITIVE_INFINITY, CRASH_MAX_MULTIPLIER + 1]) {
      expect(() => calculateCrashPayoutMinor(1_000, multiplier)).toThrow(RangeError);
    }
  });

  it('keeps the default house edge and RTP declaration consistent', () => {
    expect(getCrashDeclaredRtpPct()).toBe(98);
    expect(getCrashDeclaredRtpPct()).toBe((1 - CRASH_DEFAULT_HOUSE_EDGE) * 100);
  });
});
