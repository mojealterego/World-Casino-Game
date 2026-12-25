import { describe, expect, it } from 'vitest';
import { ApiError } from '../core/errors.ts';
import {
  computeLiveCrashCommitmentHash,
  getCrashMultiplierCents,
  normalizeCrashMultiplierCents,
  resolveCrashCashoutCents,
  toPublicCrashBetEntries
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

describe('live crash public bet projection', () => {
  it('does not expose account usernames and keeps round-local labels deterministic', () => {
    const publicBets = toPublicCrashBetEntries([
      { betMinor: 500, cashoutCents: null, payoutMinor: 0, status: 'PLACED' },
      { betMinor: 1_000, cashoutCents: 175, payoutMinor: 1_750, status: 'CASHED_OUT' }
    ]);

    expect(publicBets).toEqual([
      { username: 'Gracz 01', betMinor: 500 },
      { username: 'Gracz 02', betMinor: 1_000, cashedOutAt: 1.75, payoutMinor: 1_750 }
    ]);
    expect(JSON.stringify(publicBets)).not.toContain('email');
  });
});

describe('live crash provably-fair commitment', () => {
  const serverSeed = 'a'.repeat(64);
  const publicSalt = 'b'.repeat(32);

  it('commits to the protocol version, server seed and public salt', () => {
    const expected = computeLiveCrashCommitmentHash(serverSeed, publicSalt);
    expect(expected).toBe('0427245e4a575e97613b1c066dc2c215aa6cf63d30afd33fa1cdb31c0618a684');
    expect(computeLiveCrashCommitmentHash(serverSeed, publicSalt)).toBe(expected);
  });

  it('changes the commitment when either seed or public salt changes', () => {
    const original = computeLiveCrashCommitmentHash(serverSeed, publicSalt);
    expect(computeLiveCrashCommitmentHash('c'.repeat(64), publicSalt)).not.toBe(original);
    expect(computeLiveCrashCommitmentHash(serverSeed, 'd'.repeat(32))).not.toBe(original);
  });

  it('rejects non-canonical seed and salt encodings', () => {
    expect(() => computeLiveCrashCommitmentHash('seed', publicSalt)).toThrow(TypeError);
    expect(() => computeLiveCrashCommitmentHash(serverSeed, 'salt')).toThrow(TypeError);
    expect(() => computeLiveCrashCommitmentHash(
      serverSeed,
      publicSalt,
      'SYNAPSE_CRASH_LIVE_V2'
    )).toThrow(TypeError);
  });
});
