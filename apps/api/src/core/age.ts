import { ApiError } from './errors.ts';

export function calculateCompletedAge(birthDate: string, now: Date): number {
  if (
    typeof birthDate !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) ||
    !Number.isFinite(now.getTime())
  ) {
    throw new ApiError(400, 'INVALID_BIRTH_DATE', 'Nieprawidłowa data urodzenia.');
  }

  const birth = new Date(birthDate + 'T00:00:00.000Z');
  if (
    Number.isNaN(birth.getTime()) ||
    birth.toISOString().slice(0, 10) !== birthDate ||
    birth.getTime() > now.getTime()
  ) {
    throw new ApiError(400, 'INVALID_BIRTH_DATE', 'Nieprawidłowa data urodzenia.');
  }

  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const birthdayHasPassed =
    now.getUTCMonth() > birth.getUTCMonth() ||
    (now.getUTCMonth() === birth.getUTCMonth() && now.getUTCDate() >= birth.getUTCDate());

  if (!birthdayHasPassed) age -= 1;
  return age;
}
