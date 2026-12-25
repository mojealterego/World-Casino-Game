import { z } from 'zod';
import { JURISDICTION_MODES } from './compliance.js';

/**
 * Canonical input schemas shared by the API and clients.
 *
 * IMPORTANT:
 * - These schemas validate payload shape, not player authorization.
 * - The API must enforce jurisdiction, verified age, account state, wallet
 *   balance, stake/loss limits, cooldowns, self-exclusion and rate limits.
 * - Never use client-provided balances, risk scores, ages or jurisdiction as
 *   authoritative values.
 * - Monetary values are integer minor units and must be checked against the
 *   effective server-side policy before the ledger is changed.
 */

const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Podaj poprawny adres e-mail.' }));

const UsernameSchema = z
  .string()
  .trim()
  .min(3, { error: 'Nazwa użytkownika musi mieć min. 3 znaki.' })
  .max(24, { error: 'Nazwa użytkownika może mieć maks. 24 znaki.' })
  .regex(/^[\p{L}\p{N}_-]+$/u, {
    error: 'Nazwa użytkownika może zawierać litery, cyfry, _ i -.',
  });

/**
 * Opaque request identifier. Generate with a cryptographically secure random
 * source on the client; enforce uniqueness per account and operation in the DB.
 * Never treat an idempotency key as an authentication or authorization token.
 */
export const IdempotencyKeySchema = z
  .string()
  .min(16, { error: 'Klucz idempotencji musi mieć min. 16 znaków.' })
  .max(128, { error: 'Klucz idempotencji może mieć maks. 128 znaków.' })
  .regex(/^[A-Za-z0-9._:-]+$/, {
    error: 'Klucz idempotencji zawiera niedozwolone znaki.',
  });

/** ISO-8601 calendar date; exact age must be calculated by the API. */
export const BirthDateSchema = z
  .iso
  .date({ error: 'Podaj poprawną datę urodzenia w formacie RRRR-MM-DD.' })
  .refine((value) => value >= '1900-01-01', {
    error: 'Data urodzenia jest poza obsługiwanym zakresem.',
  });

export const JurisdictionSchema = z.enum(JURISDICTION_MODES);

export const RegisterSchema = z
  .object({
    email: EmailSchema,
    username: UsernameSchema,
    // Preserve the exact password bytes; do not trim or normalize passwords.
    password: z
      .string()
      .min(8, { error: 'Hasło musi mieć min. 8 znaków.' })
      .max(128, { error: 'Hasło może mieć maks. 128 znaków.' })
      .refine((value) => value.trim().length > 0, {
        error: 'Hasło nie może składać się wyłącznie z białych znaków.',
      }),
    /**
     * Replaces birthYear: year-only input cannot determine whether a birthday
     * has already occurred this year. API must calculate age using this date
     * and the authoritative current date before account activation or play.
     */
    birthDate: BirthDateSchema,
  })
  .strict();

export const LoginSchema = z
  .object({
    email: EmailSchema,
    password: z.string().min(1, { error: 'Hasło jest wymagane.' }).max(128),
  })
  .strict();

const StakeMinorSchema = z
  .number()
  .int()
  .min(100, { error: 'Minimalna stawka wynosi 100 jednostek.' })
  .max(100_000, { error: 'Stawka przekracza techniczny limit żądania.' });

export const SpinCascadeSchema = z
  .object({
    betMinor: StakeMinorSchema,
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

export const RouletteBetSchema = z
  .object({
    kind: z.enum([
      'STRAIGHT',
      'RED',
      'BLACK',
      'EVEN',
      'ODD',
      'LOW',
      'HIGH',
      'DOZEN_1',
      'DOZEN_2',
      'DOZEN_3',
    ]),
    number: z.number().int().min(0).max(36).optional(),
    amountMinor: StakeMinorSchema,
  })
  .strict()
  .superRefine((bet, context) => {
    if (bet.kind === 'STRAIGHT' && bet.number === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['number'],
        message: 'Zakład STRAIGHT wymaga numeru od 0 do 36.',
      });
    }

    if (bet.kind !== 'STRAIGHT' && bet.number !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['number'],
        message: 'Numer można podać wyłącznie dla zakładu STRAIGHT.',
      });
    }
  });

export const SpinRouletteSchema = z
  .object({
    bets: z.array(RouletteBetSchema).min(1).max(20),
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

export const OpenCaseSchema = z
  .object({
    caseId: z.enum(['CYBER_STARTER', 'QUANTUM_CORE', 'APEX_VAULT']),
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

export const CrashBetSchema = z
  .object({
    betMinor: StakeMinorSchema,
    autoCashoutMultiplier: z.number().min(1.01).max(10_000).optional(),
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

export const CrashCashoutSchema = z
  .object({
    betId: z.uuid(),
    cashoutToken: z.string().min(20).max(4_096),
  })
  .strict();

export const RotateSeedSchema = z
  .object({
    // Keep the seed exact: changing whitespace would change the PF commitment.
    clientSeed: z
      .string()
      .min(6)
      .max(64)
      .regex(/^[\x20-\x7E]+$/, {
        error: 'Client seed może zawierać wyłącznie drukowalne znaki ASCII.',
      }),
  })
  .strict();

export const UpdateLimitsSchema = z
  .object({
    dailyLossLimitMinor: z.number().int().min(1_000).max(5_000_000).optional(),
    sessionLimitMinutes: z.number().int().min(15).max(240).optional(),
    selfExcludeMinutes: z.number().int().min(15).max(43_200).optional(),
  })
  .strict()
  .refine(
    (limits) =>
      limits.dailyLossLimitMinor !== undefined ||
      limits.sessionLimitMinutes !== undefined ||
      limits.selfExcludeMinutes !== undefined,
    { error: 'Wybierz co najmniej jeden limit do aktualizacji.' },
  );

export const JoinClubSchema = z
  .object({
    clubName: z
      .string()
      .trim()
      .min(3)
      .max(32)
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} _'-]*$/u, {
        error: 'Nazwa klubu zawiera niedozwolone znaki.',
      }),
  })
  .strict();

export const BanditFeedbackSchema = z
  .object({
    armId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
    accepted: z.boolean(),
  })
  .strict();

export const NeuroGuardStatusSchema = z
  .object({
    riskScore: z.number().min(0),
    riskLevel: z.enum(['LOW', 'MODERATE', 'ELEVATED', 'INTERVENTION']),
    sessionMinutes: z.number().int().min(0),
    // Net loss may be negative when the account is net-positive.
    dailyNetLossMinor: z.number().int(),
    dailyLossLimitMinor: z.number().int().min(1),
    realityCheckDue: z.boolean(),
    selfExcludedUntil: z.iso.datetime({ offset: true }).nullable(),
    advisoryMessage: z.string().max(500).nullable(),
  })
  .strict();

const InternalTargetRouteSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^\/[A-Za-z0-9/_-]*(?:\?[A-Za-z0-9._~=&%-]*)?$/, {
    error: 'Trasa musi być ścieżką wewnętrzną aplikacji.',
  })
  .refine((route) => !route.includes('//') && !route.includes('..'), {
    error: 'Trasa zawiera niedozwolony segment.',
  });

export const BanditRecommendationSchema = z
  .object({
    armId: z.string().min(1).max(64),
    surface: z.enum([
      'NEXT_GAME_CARD',
      'AUDIO_CALM_PROFILE',
      'CLUB_COOP_MISSION',
      'SHARD_ALBUM_PROGRESS',
      'WELLBEING_BREAK',
    ]),
    title: z.string().trim().min(1).max(80),
    subtitle: z.string().trim().max(160),
    targetRoute: InternalTargetRouteSchema,
    safetyOverride: z.boolean(),
  })
  .strict();

export type RegisterInput = z.infer<typeof RegisterSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type SpinCascadeInput = z.infer<typeof SpinCascadeSchema>;
export type RouletteBetInput = z.infer<typeof RouletteBetSchema>;
export type SpinRouletteInput = z.infer<typeof SpinRouletteSchema>;
export type OpenCaseInput = z.infer<typeof OpenCaseSchema>;
export type CrashBetInput = z.infer<typeof CrashBetSchema>;
export type RotateSeedInput = z.infer<typeof RotateSeedSchema>;
export type UpdateLimitsInput = z.infer<typeof UpdateLimitsSchema>;
export type JoinClubInput = z.infer<typeof JoinClubSchema>;
export type BanditFeedbackInput = z.infer<typeof BanditFeedbackSchema>;
export type NeuroGuardStatus = z.infer<typeof NeuroGuardStatusSchema>;
export type BanditRecommendation = z.infer<typeof BanditRecommendationSchema>;
