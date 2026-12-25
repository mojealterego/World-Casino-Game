/**
 * Jurisdiction policy defaults for the Neuro-Synapse product.
 *
 * SECURITY / REGULATORY BOUNDARY
 * ------------------------------
 * These values are runtime product controls, not a legal opinion, licence,
 * complete jurisdiction ruleset, or proof of regulatory compliance.
 *
 * A real-money session must additionally pass server-side jurisdiction
 * resolution, geolocation, operator/product licence, KYC/AML, verified-age,
 * exclusion-list, payment, and jurisdiction-specific control checks.
 * Never trust a client-supplied jurisdiction, age, stake, or policy object.
 *
 * Monetary fields ending in "Minor" are integer ledger units. For GBP/EUR they
 * mean pence/cents. For CHIPS they mean the smallest unit defined by the
 * platform's virtual-currency ledger; they are not fiat minor units.
 *
 * Regulatory references checked for this baseline:
 * - UKGC online slots stake-limit guidance:
 *   https://www.gamblingcommission.gov.uk/licensees-and-businesses/guide/online-slots-stake-limit-guidance
 * - German GGL player-protection rules for virtual slot games:
 *   https://gluecksspiel-behoerde.de/de/fuer-spielende/die-spielerschutzmassnahmen-des-gluestv21-im-ueberblick/konkrete-spielerschutzmassnahmen-fuer-verschiedene-gluecksspielarten
 * - German GGL deposit/stake-limit FAQ:
 *   https://gluecksspiel-behoerde.de/de/fuer-spielende/informationen-fuer-spielende-faqs/faq-einzahlungslimit-und-hoechsteinsatz
 * - MGA player protection:
 *   https://www.mga.org.mt/licensee-hub/compliance/player-protection/
 *
 * Re-validate these sources and the operator's licence conditions before any
 * real-money launch. Rules can change and may differ by product/game category.
 */

export const JURISDICTION_MODES = Object.freeze([
  'SOCIAL_GLOBAL',
  'UKGC_2026',
  'GGL_DE',
  'MGA_EU',
] as const);

export type JurisdictionMode = (typeof JURISDICTION_MODES)[number];

export type CurrencyCode = 'CHIPS' | 'GBP' | 'EUR';

export interface CompliancePolicy {
  readonly mode: JurisdictionMode;
  /**
   * Enables the real-money product path only after all external/server-side
   * regulatory gates have independently approved the player and session.
   */
  readonly realMoneyEnabled: boolean;
  readonly currencyCode: CurrencyCode;
  /** Minimum interval enforced by the authoritative game service. */
  readonly minSpinIntervalMs: number;
  readonly autoplayAllowed: boolean;
  readonly quickStopAllowed: boolean;
  readonly ldwCelebrationAllowed: boolean;
  readonly predictionMarketsAllowed: boolean;
  /** Product reality-check interval; not a substitute for mandatory breaks. */
  readonly realityCheckIntervalMinutes: number;
  /** Integer units in the currency/ledger convention documented above. */
  readonly maxSlotStakeMinorUnder25: number;
  /** Integer units in the currency/ledger convention documented above. */
  readonly maxSlotStakeMinor25Plus: number;
  /**
   * Operator-configured daily loss-control default. This is not a statutory
   * deposit limit, not a legal maximum loss, and not a substitute for any
   * required deposit/wagering limit or cross-operator limit system.
   */
  readonly defaultDailyLossLimitMinor: number;
  /** Product-configured delay before a requested limit increase takes effect. */
  readonly limitIncreaseCooldownHours: number;
  /** Minimum verified age for this product policy. */
  readonly minAgeYears: number;
}

function definePolicy<T extends CompliancePolicy>(policy: T): Readonly<T> {
  return Object.freeze(policy);
}

/**
 * Baseline product controls. Numeric limits must be validated against the
 * current rules for the exact game category and operator licence before launch.
 */
export const COMPLIANCE_POLICIES: Readonly<Record<JurisdictionMode, CompliancePolicy>> =
  Object.freeze({
    SOCIAL_GLOBAL: definePolicy({
      mode: 'SOCIAL_GLOBAL',
      realMoneyEnabled: false,
      currencyCode: 'CHIPS',
      minSpinIntervalMs: 800,
      autoplayAllowed: false,
      quickStopAllowed: false,
      ldwCelebrationAllowed: false,
      predictionMarketsAllowed: false,
      realityCheckIntervalMinutes: 45,
      maxSlotStakeMinorUnder25: 50_000,
      maxSlotStakeMinor25Plus: 100_000,
      defaultDailyLossLimitMinor: 500_000,
      limitIncreaseCooldownHours: 24,
      minAgeYears: 18,
    }),
    UKGC_2026: definePolicy({
      mode: 'UKGC_2026',
      realMoneyEnabled: true,
      currencyCode: 'GBP',
      // UKGC online-slots game-cycle interval: at least 2.5 seconds.
      minSpinIntervalMs: 2_500,
      autoplayAllowed: false,
      quickStopAllowed: false,
      ldwCelebrationAllowed: false,
      predictionMarketsAllowed: false,
      realityCheckIntervalMinutes: 30,
      // Online slots: £2 for ages 18–24; £5 for ages 25+ (pence).
      maxSlotStakeMinorUnder25: 200,
      maxSlotStakeMinor25Plus: 500,
      // Operator product default, not a UKGC statutory daily loss cap.
      defaultDailyLossLimitMinor: 15_000,
      limitIncreaseCooldownHours: 24,
      minAgeYears: 18,
    }),
    GGL_DE: definePolicy({
      mode: 'GGL_DE',
      realMoneyEnabled: true,
      currencyCode: 'EUR',
      // Virtual slot games: at least 5 seconds between game starts.
      minSpinIntervalMs: 5_000,
      autoplayAllowed: false,
      quickStopAllowed: false,
      ldwCelebrationAllowed: false,
      predictionMarketsAllowed: false,
      // GGL also requires an acknowledged 5-minute break after 60 minutes
      // of continuous play; this interval alone does not implement that break.
      realityCheckIntervalMinutes: 60,
      // Virtual slot games: €1 maximum stake per game (cents).
      maxSlotStakeMinorUnder25: 100,
      maxSlotStakeMinor25Plus: 100,
      // Product daily loss default. Separate mandatory deposit/limit controls
      // and the applicable LUGAS checks must be implemented independently.
      // In particular, €1,000 is a cross-operator monthly deposit limit,
      // not a daily loss limit.
      defaultDailyLossLimitMinor: 100_000,
      limitIncreaseCooldownHours: 168,
      minAgeYears: 18,
    }),
    MGA_EU: definePolicy({
      mode: 'MGA_EU',
      realMoneyEnabled: true,
      currencyCode: 'EUR',
      minSpinIntervalMs: 2_000,
      autoplayAllowed: false,
      quickStopAllowed: false,
      ldwCelebrationAllowed: false,
      predictionMarketsAllowed: false,
      realityCheckIntervalMinutes: 60,
      maxSlotStakeMinorUnder25: 500,
      maxSlotStakeMinor25Plus: 2_000,
      // Operator product default; MGA requires player-protection tooling,
      // including a deposit or wagering limit, reality checks and self-exclusion.
      defaultDailyLossLimitMinor: 50_000,
      limitIncreaseCooldownHours: 24,
      minAgeYears: 18,
    }),
  });

const JURISDICTION_MODE_SET: ReadonlySet<string> = new Set(JURISDICTION_MODES);

/** Runtime type guard for values received from API, storage, or configuration. */
export function isJurisdictionMode(value: unknown): value is JurisdictionMode {
  return typeof value === 'string' && JURISDICTION_MODE_SET.has(value);
}

/**
 * Returns an immutable policy. The runtime guard protects JavaScript callers
 * and values that crossed an untyped boundary (for example JSON or a cast).
 */
export function getCompliancePolicy(mode: JurisdictionMode): CompliancePolicy {
  if (!isJurisdictionMode(mode)) {
    throw new RangeError(`Unsupported jurisdiction mode: ${String(mode)}`);
  }

  return COMPLIANCE_POLICIES[mode];
}

function assertValidAge(ageYears: number): void {
  if (!Number.isSafeInteger(ageYears) || ageYears < 0) {
    throw new RangeError('ageYears must be a non-negative safe integer.');
  }
}

function assertValidMinimumAge(minAgeYears: number): void {
  if (!Number.isSafeInteger(minAgeYears) || minAgeYears < 0) {
    throw new RangeError('policy.minAgeYears must be a non-negative safe integer.');
  }
}

/** Checks the policy age gate using completed, verified years of age. */
export function isAgeEligible(policy: CompliancePolicy, ageYears: number): boolean {
  assertValidAge(ageYears);
  assertValidMinimumAge(policy.minAgeYears);

  return ageYears >= policy.minAgeYears;
}

/**
 * Returns the maximum configured slot stake for a verified age.
 *
 * A player below the policy's minimum age receives 0 rather than a stake tier.
 * Invalid ages throw instead of silently selecting a tier.
 */
export function getMaxSlotStakeForAge(
  policy: CompliancePolicy,
  ageYears: number,
): number {
  if (!isAgeEligible(policy, ageYears)) {
    return 0;
  }

  const maxStake =
    ageYears < 25
      ? policy.maxSlotStakeMinorUnder25
      : policy.maxSlotStakeMinor25Plus;

  if (!Number.isSafeInteger(maxStake) || maxStake < 0) {
    throw new RangeError('Policy stake limits must be non-negative safe integers.');
  }

  return maxStake;
}
