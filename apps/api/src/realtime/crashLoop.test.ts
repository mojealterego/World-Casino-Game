import { describe, expect, it } from 'vitest';
import { ApiError } from '../core/errors.ts';
import {
  getCrashMultiplierCents,
  normalizeCrashMultiplierCents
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
