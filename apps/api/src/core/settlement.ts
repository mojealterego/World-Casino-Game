import { ApiError } from './errors.ts';

export interface VirtualSettlementInput {
  balanceMinor: number;
  betMinor: number;
  payoutMinor: number;
  maxStakeMinor: number;
  dailyLossUsedMinor: number;
  playerDailyLossLimitMinor: number;
  productDailyLossLimitMinor: number;
}

export interface VirtualSettlement {
  betMinor: number;
  payoutMinor: number;
  netDeltaMinor: number;
  balanceAfterStakeMinor: number;
  balanceAfterRoundMinor: number;
  lossDeltaMinor: number;
  dailyLossAfterMinor: number;
  effectiveDailyLossLimitMinor: number;
  dailyLossRemainingMinor: number;
}

function assertSafeNonNegative(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ApiError(500, 'INVALID_ENGINE_AMOUNT', 'Nieprawidłowa wartość rozliczenia: ' + field + '.');
  }
}

/**
 * Validates and computes one virtual-chip settlement using integer minor units.
 * It has no side effects; the caller must persist the result, ledger and round
 * in one database transaction.
 */
export function calculateVirtualSettlement(
  input: VirtualSettlementInput
): VirtualSettlement {
  assertSafeNonNegative(input.balanceMinor, 'balanceMinor');
  assertSafeNonNegative(input.betMinor, 'betMinor');
  assertSafeNonNegative(input.payoutMinor, 'payoutMinor');
  assertSafeNonNegative(input.maxStakeMinor, 'maxStakeMinor');
  assertSafeNonNegative(input.dailyLossUsedMinor, 'dailyLossUsedMinor');
  assertSafeNonNegative(input.playerDailyLossLimitMinor, 'playerDailyLossLimitMinor');
  assertSafeNonNegative(input.productDailyLossLimitMinor, 'productDailyLossLimitMinor');

  if (input.betMinor === 0) {
    throw new ApiError(500, 'INVALID_ENGINE_AMOUNT', 'Stawka musi być dodatnią liczbą całkowitą.');
  }
  if (input.maxStakeMinor === 0 || input.betMinor > input.maxStakeMinor) {
    throw new ApiError(400, 'STAKE_LIMIT_EXCEEDED', 'Łączna stawka przekracza limit konta.');
  }

  const effectiveDailyLossLimitMinor = Math.min(
    input.playerDailyLossLimitMinor,
    input.productDailyLossLimitMinor
  );
  const dailyLossRemainingMinor = Math.max(
    0,
    effectiveDailyLossLimitMinor - input.dailyLossUsedMinor
  );

  // Conservative precondition: stake may not exceed the remaining loss budget,
  // even where a winning payout might later reduce the actual net loss.
  if (input.betMinor > dailyLossRemainingMinor) {
    throw new ApiError(403, 'DAILY_LOSS_LIMIT', 'Stawka przekracza pozostały dzienny limit ochronny.');
  }
  if (input.balanceMinor < input.betMinor) {
    throw new ApiError(409, 'INSUFFICIENT_VIRTUAL_CHIPS', 'Niewystarczające saldo NeuroChips.');
  }

  const netDeltaMinor = input.payoutMinor - input.betMinor;
  if (!Number.isSafeInteger(netDeltaMinor)) {
    throw new ApiError(500, 'INVALID_ENGINE_AMOUNT', 'Wynik przekracza bezpieczny zakres rozliczenia.');
  }

  const balanceAfterStakeMinor = input.balanceMinor - input.betMinor;
  const balanceAfterRoundMinor = balanceAfterStakeMinor + input.payoutMinor;
  if (
    !Number.isSafeInteger(balanceAfterRoundMinor) ||
    balanceAfterRoundMinor < 0
  ) {
    throw new ApiError(500, 'INVALID_WALLET_BALANCE', 'Silnik wygenerował nieprawidłowe saldo.');
  }

  // Track cumulative net loss for the UTC day. A later win offsets prior
  // losses, while the value is floored at zero and cannot create extra credit.
  const dailyLossAfterMinor = Math.max(0, input.dailyLossUsedMinor - netDeltaMinor);
  const lossDeltaMinor = dailyLossAfterMinor - input.dailyLossUsedMinor;
  if (
    !Number.isSafeInteger(dailyLossAfterMinor) ||
    dailyLossAfterMinor > effectiveDailyLossLimitMinor
  ) {
    throw new ApiError(403, 'DAILY_LOSS_LIMIT', 'Runda przekroczyłaby dzienny limit ochronny.');
  }

  return Object.freeze({
    betMinor: input.betMinor,
    payoutMinor: input.payoutMinor,
    netDeltaMinor,
    balanceAfterStakeMinor,
    balanceAfterRoundMinor,
    lossDeltaMinor,
    dailyLossAfterMinor,
    effectiveDailyLossLimitMinor,
    dailyLossRemainingMinor
  });
}
