import { describe, expect, it } from 'vitest';
import { ApiError } from './errors.ts';
import { calculateVirtualSettlement } from './settlement.ts';

const DEFAULT_INPUT = {
  balanceMinor: 10_000,
  betMinor: 1_000,
  payoutMinor: 1_500,
  maxStakeMinor: 5_000,
  dailyLossUsedMinor: 2_000,
  playerDailyLossLimitMinor: 5_000,
  productDailyLossLimitMinor: 4_000
} as const;

describe('virtual wallet settlement', () => {
  it('computes a winning settlement with integer gross payout accounting', () => {
    const result = calculateVirtualSettlement(DEFAULT_INPUT);

    expect(result).toEqual({
      betMinor: 1_000,
      payoutMinor: 1_500,
      netDeltaMinor: 500,
      balanceAfterStakeMinor: 9_000,
      balanceAfterRoundMinor: 10_500,
      lossDeltaMinor: -500,
      dailyLossAfterMinor: 1_500,
      effectiveDailyLossLimitMinor: 4_000,
      dailyLossRemainingMinor: 2_000
    });
  });

  it('computes a losing settlement and adds only net loss to daily usage', () => {
    const result = calculateVirtualSettlement({
      ...DEFAULT_INPUT,
      payoutMinor: 200
    });

    expect(result.netDeltaMinor).toBe(-800);
    expect(result.lossDeltaMinor).toBe(800);
    expect(result.dailyLossAfterMinor).toBe(2_800);
    expect(result.balanceAfterRoundMinor).toBe(9_200);
  });

  it('uses a later win to reduce accumulated daily net loss', () => {
    const result = calculateVirtualSettlement({
      ...DEFAULT_INPUT,
      dailyLossUsedMinor: 2_000,
      payoutMinor: 1_500
    });

    expect(result.netDeltaMinor).toBe(500);
    expect(result.lossDeltaMinor).toBe(-500);
    expect(result.dailyLossAfterMinor).toBe(1_500);
  });

  it('uses the strictest player and product loss limit', () => {
    expect(() => calculateVirtualSettlement({
      ...DEFAULT_INPUT,
      dailyLossUsedMinor: 3_500,
      playerDailyLossLimitMinor: 5_000,
      productDailyLossLimitMinor: 4_000
    })).toThrowError(expect.objectContaining({ code: 'DAILY_LOSS_LIMIT' }));
  });

  it('rejects stakes above the account policy limit', () => {
    expect(() => calculateVirtualSettlement({
      ...DEFAULT_INPUT,
      betMinor: 5_001
    })).toThrowError(expect.objectContaining({ code: 'STAKE_LIMIT_EXCEEDED' }));
  });

  it('rejects insufficient balances', () => {
    expect(() => calculateVirtualSettlement({
      ...DEFAULT_INPUT,
      balanceMinor: 999
    })).toThrowError(expect.objectContaining({ code: 'INSUFFICIENT_VIRTUAL_CHIPS' }));
  });

  it('rejects zero stakes, negative values and unsafe integers', () => {
    expect(() => calculateVirtualSettlement({ ...DEFAULT_INPUT, betMinor: 0 }))
      .toThrow(ApiError);
    expect(() => calculateVirtualSettlement({ ...DEFAULT_INPUT, payoutMinor: -1 }))
      .toThrow(ApiError);
    expect(() => calculateVirtualSettlement({ ...DEFAULT_INPUT, balanceMinor: Number.MAX_SAFE_INTEGER + 1 }))
      .toThrow(ApiError);
  });

  it('rejects overflow in the final wallet balance', () => {
    expect(() => calculateVirtualSettlement({
      ...DEFAULT_INPUT,
      balanceMinor: Number.MAX_SAFE_INTEGER,
      payoutMinor: 2_000
    })).toThrowError(expect.objectContaining({ code: 'INVALID_WALLET_BALANCE' }));
  });

  it('rejects a wager after the daily loss budget has been exhausted', () => {
    expect(() => calculateVirtualSettlement({
      ...DEFAULT_INPUT,
      dailyLossUsedMinor: Number.MAX_SAFE_INTEGER,
      playerDailyLossLimitMinor: Number.MAX_SAFE_INTEGER,
      productDailyLossLimitMinor: Number.MAX_SAFE_INTEGER,
      payoutMinor: 0,
      betMinor: 1
    })).toThrowError(expect.objectContaining({ code: 'DAILY_LOSS_LIMIT' }));
  });
});
