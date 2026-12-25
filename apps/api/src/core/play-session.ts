import { ApiError } from './errors.ts';

export const PLAY_SESSION_IDLE_RESET_MS = 15 * 60_000;

export interface PlaySessionInput {
  startedAt: Date;
  lastActivityAt: Date;
  now: Date;
  limitMinutes: number;
}

export interface PlaySessionState {
  startedAt: Date;
  expiresAt: Date;
  idleResetApplied: boolean;
  expired: boolean;
  remainingMs: number;
}

/**
 * The play-session clock survives logout/login. It resets only after the
 * configured inactivity boundary, not when a JWT or Socket.IO connection is
 * replaced. The caller persists the returned timestamps transactionally.
 */
export function resolvePlaySession(input: PlaySessionInput): PlaySessionState {
  const startedAtMs = input.startedAt.getTime();
  const lastActivityAtMs = input.lastActivityAt.getTime();
  const nowMs = input.now.getTime();

  if (
    !Number.isFinite(startedAtMs) ||
    !Number.isFinite(lastActivityAtMs) ||
    !Number.isFinite(nowMs) ||
    !Number.isSafeInteger(input.limitMinutes) ||
    input.limitMinutes < 15 ||
    input.limitMinutes > 240
  ) {
    throw new ApiError(500, 'INVALID_PLAY_SESSION_STATE', 'Nieprawidłowy stan limitu sesji.');
  }

  if (startedAtMs > nowMs || lastActivityAtMs > nowMs) {
    throw new ApiError(503, 'CLOCK_SKEW_DETECTED', 'Nie można bezpiecznie potwierdzić czasu sesji.');
  }

  const idleResetApplied = nowMs - lastActivityAtMs >= PLAY_SESSION_IDLE_RESET_MS;
  const effectiveStartedAt = idleResetApplied ? input.now : input.startedAt;
  const expiresAt = new Date(effectiveStartedAt.getTime() + input.limitMinutes * 60_000);
  const remainingMs = Math.max(0, expiresAt.getTime() - nowMs);

  return Object.freeze({
    startedAt: effectiveStartedAt,
    expiresAt,
    idleResetApplied,
    expired: remainingMs === 0,
    remainingMs
  });
}
