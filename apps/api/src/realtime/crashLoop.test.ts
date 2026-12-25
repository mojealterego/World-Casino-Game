import { describe, expect, it } from 'vitest';
import { ApiError } from '../core/errors.ts';
import {
  getCrashMultiplierCents,
  normalizeCrashMultiplierCents,
  resolveCrashCashoutCents
} from './crashLoop.ts';

describe('live crash multiplier arithmetic', () => {
  it('uses integer hundredths and clamps to the engine maximum', () => {
    expect(normalizeCrashMultiplierCents(1)).toBe(100);
    expect(normalizeCrashMultiplierCents(1.01)).toBe(101);
    expect(normalizeCrashMultiplierCents(1.019)).toBe(102);
    expect(normalizeCrashMultiplierCents(10_000)).toBe(1_000_000);
  });

  it('rejects invalid and out-of-range multipliers', () => {
    expect(() => normalizeCrashMultiplierCents(Number.NaN)).toThrow(ApiError);
    expect(() => normalizeCrashMultiplierCents(0.99)).toThrow(ApiError);
    expect(() => normalizeCrashMultiplierCents(10_000.01)).toThrow(ApiError);
    expect(() => normalizeCrashMultiplierCents(Number.POSITIVE_INFINITY)).toThrow(ApiError);
  });

  it('starts at 1.00x, is monotonic and remains inside the engine bound', () => {
    const samples = [0, 100, 500, 1_000, 2_500, 5_000, 10_000, 60_000, 300_000]
      .map(getCrashMultiplierCents);

    expect(samples[0]).toBe(100);
    for (let index = 1; index < samples.length; index += 1) {
      expect(samples[index]).toBeGreaterThanOrEqual(samples[index - 1] ?? 0);
    }
    expect(samples.every((value) => value <= 1_000_000)).toBe(true);
    expect(getCrashMultiplierCents(0)).toBe(100);
    expect(getCrashMultiplierCents(60 * 60 * 1_000)).toBe(1_000_000);
  });

  it('rejects invalid elapsed durations', () => {
    expect(() => getCrashMultiplierCents(-1)).toThrow(RangeError);
    expect(() => getCrashMultiplierCents(Number.NaN)).toThrow(RangeError);
  });
});

describe('live crash cashout arbitration', () => {
  it('settles a manual click at the configured auto-cashout threshold once reached', () => {
    expect(resolveCrashCashoutCents({
      automatic: false,
      configuredAutoCashoutCents: 150,
      currentMultiplierCents: 183,
      crashPointCents: 240
    })).toBe(150);
  });

  it('allows manual cashout before an unreachable automatic threshold', () => {
    expect(resolveCrashCashoutCents({
      automatic: false,
      configuredAutoCashoutCents: 300,
      currentMultiplierCents: 183,
      crashPointCents: 240
    })).toBe(183);
  });

  it('rejects manual cashout at or beyond the crash point', () => {
    expect(() => resolveCrashCashoutCents({
      automatic: false,
      configuredAutoCashoutCents: null,
      currentMultiplierCents: 240,
      crashPointCents: 240
    })).toThrowError(expect.objectContaining({ code: 'CRASH_ALREADY_CRASHED' }));
  });

  it('requires the exact configured automatic threshold to be reached before crash', () => {
    expect(resolveCrashCashoutCents({
      automatic: true,
      configuredAutoCashoutCents: 150,
      automaticMultiplierCents: 150,
      currentMultiplierCents: 183,
      crashPointCents: 240
    })).toBe(150);

    expect(() => resolveCrashCashoutCents({
      automatic: true,
      configuredAutoCashoutCents: 150,
      automaticMultiplierCents: 150,
      currentMultiplierCents: 149,
      crashPointCents: 240
    })).toThrowError(expect.objectContaining({ code: 'CRASH_AUTO_CASHOUT_NOT_READY' }));

    expect(() => resolveCrashCashoutCents({
      automatic: true,
      configuredAutoCashoutCents: 150,
      automaticMultiplierCents: 150,
      currentMultiplierCents: 183,
      crashPointCents: 150
    })).toThrowError(expect.objectContaining({ code: 'CRASH_AUTO_CASHOUT_NOT_READY' }));
  });
});
