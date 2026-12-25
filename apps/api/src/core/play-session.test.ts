import { describe, expect, it } from 'vitest';
import { ApiError } from './errors.ts';
import {
  PLAY_SESSION_IDLE_RESET_MS,
  resolvePlaySession
} from './play-session.ts';

const NOW = new Date('2026-12-25T12:00:00.000Z');

describe('persistent player-session clock', () => {
  it('does not reset when a player logs in again before the idle boundary', () => {
    const state = resolvePlaySession({
      startedAt: new Date(NOW.getTime() - 60 * 60_000),
      lastActivityAt: new Date(NOW.getTime() - 60_000),
      now: NOW,
      limitMinutes: 120
    });

    expect(state.idleResetApplied).toBe(false);
    expect(state.startedAt.toISOString()).toBe('2026-12-25T11:00:00.000Z');
    expect(state.expiresAt.toISOString()).toBe('2026-12-25T13:00:00.000Z');
    expect(state.expired).toBe(false);
  });

  it('resets the clock only after 15 minutes without game activity', () => {
    const state = resolvePlaySession({
      startedAt: new Date(NOW.getTime() - 120 * 60_000),
      lastActivityAt: new Date(NOW.getTime() - PLAY_SESSION_IDLE_RESET_MS),
      now: NOW,
      limitMinutes: 60
    });

    expect(state.idleResetApplied).toBe(true);
    expect(state.startedAt).toBe(NOW);
    expect(state.expiresAt.getTime()).toBe(NOW.getTime() + 60 * 60_000);
    expect(state.expired).toBe(false);
  });

  it('marks a continuous session expired at its exact deadline', () => {
    const state = resolvePlaySession({
      startedAt: new Date(NOW.getTime() - 30 * 60_000),
      lastActivityAt: new Date(NOW.getTime() - 1_000),
      now: NOW,
      limitMinutes: 30
    });

    expect(state.expired).toBe(true);
    expect(state.remainingMs).toBe(0);
  });

  it('rejects invalid limits and future timestamps', () => {
    expect(() => resolvePlaySession({
      startedAt: NOW,
      lastActivityAt: NOW,
      now: NOW,
      limitMinutes: 14
    })).toThrow(ApiError);

    expect(() => resolvePlaySession({
      startedAt: new Date(NOW.getTime() + 1),
      lastActivityAt: NOW,
      now: NOW,
      limitMinutes: 60
    })).toThrowError(expect.objectContaining({ code: 'CLOCK_SKEW_DETECTED' }));
  });
});
