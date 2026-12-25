import { describe, expect, it } from 'vitest';
import { ApiError } from './errors.ts';
import { calculateCompletedAge } from './age.ts';

describe('completed age calculation', () => {
  it('does not count the current year before the birthday', () => {
    expect(calculateCompletedAge('2008-12-26', new Date('2026-12-25T12:00:00.000Z'))).toBe(17);
  });

  it('counts the birthday from the start of its UTC calendar day', () => {
    expect(calculateCompletedAge('2008-12-25', new Date('2026-12-25T00:00:00.000Z'))).toBe(18);
  });

  it('handles a birthday earlier in the current year', () => {
    expect(calculateCompletedAge('2000-02-29', new Date('2026-03-01T00:00:00.000Z'))).toBe(26);
  });

  it('rejects invalid calendar dates, malformed dates and future dates', () => {
    expect(() => calculateCompletedAge('2024-02-30', new Date('2026-12-25T00:00:00.000Z'))).toThrow(ApiError);
    expect(() => calculateCompletedAge('2000/01/01', new Date('2026-12-25T00:00:00.000Z'))).toThrow(ApiError);
    expect(() => calculateCompletedAge('2027-01-01', new Date('2026-12-25T00:00:00.000Z'))).toThrow(ApiError);
  });
});
