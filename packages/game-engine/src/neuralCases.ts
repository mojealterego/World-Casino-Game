import { DeterministicByteStream, sha256Hex } from './provablyFair.ts';

/**
 * Neural Cases V1 — deterministic, virtual-reward case opening.
 *
 * The engine resolves a disclosed weighted draw only. It does not debit a
 * wallet, issue transferable value, grant inventory ownership, or authorize
 * real-money play. Those operations must be handled transactionally by the API.
 */
export const NEURAL_CASES_PROTOCOL_VERSION = 'NEURAL_CASES_V1';
export const NEURAL_CASE_WEIGHT_TOTAL_BPS = 10_000;
export const NEURAL_CASE_MIN_SERVER_SEED_LENGTH = 1;
export const NEURAL_CASE_MAX_SERVER_SEED_LENGTH = 512;
export const NEURAL_CASE_MIN_CLIENT_SEED_LENGTH = 6;
export const NEURAL_CASE_MAX_CLIENT_SEED_LENGTH = 64;

export type CaseId = 'CYBER_STARTER' | 'QUANTUM_CORE' | 'APEX_VAULT';
export type CaseItemRarity = 'COMMON' | 'RARE' | 'EPIC' | 'LEGENDARY' | 'MYTHIC';

export interface NeuralCaseDropItem {
  readonly itemId: string;
  readonly name: string;
  readonly rarity: CaseItemRarity;
  readonly weightBps: number;
  readonly chipRewardMinor: number;
  readonly shardId: string;
}

export interface NeuralCaseDefinition {
  readonly caseId: CaseId;
  readonly title: string;
  readonly description: string;
  /** Price in the platform's virtual NeuroChips ledger, not fiat minor units. */
  readonly priceMinor: number;
  readonly items: readonly NeuralCaseDropItem[];
}

export interface DisclosedCaseOdds {
  readonly itemId: string;
  readonly name: string;
  readonly rarity: CaseItemRarity;
  readonly probabilityPct: number;
  readonly chipRewardMinor: number;
  readonly shardId: string;
}

export interface OpenNeuralCaseResult {
  readonly protocolVersion: typeof NEURAL_CASES_PROTOCOL_VERSION;
  readonly serverSeedHash: string;
  readonly clientSeed: string;
  readonly nonce: number;
  readonly caseId: CaseId;
  readonly priceMinor: number;
  /** Uniform integer in [0, 10_000); the selected item's interval contains it. */
  readonly rollBps: number;
  readonly wonItem: NeuralCaseDropItem;
  readonly chipRewardMinor: number;
  /** Positive virtual-chip delta only; not a cash-win or compliance decision. */
  readonly celebrationEligible: boolean;
  readonly disclosedOdds: readonly DisclosedCaseOdds[];
}

const CASE_IDS = Object.freeze([
  'CYBER_STARTER',
  'QUANTUM_CORE',
  'APEX_VAULT',
] as const);
const CASE_ID_SET: ReadonlySet<string> = new Set(CASE_IDS);
const RARITIES: ReadonlySet<string> = new Set([
  'COMMON',
  'RARE',
  'EPIC',
  'LEGENDARY',
  'MYTHIC',
]);
const CLIENT_SEED_PATTERN = /^[\x20-\x7e]+$/;
const IDENTIFIER_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,63}$/;
const ITEM_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const MAX_CASE_ITEMS = 100;

function freezeItem(item: NeuralCaseDropItem): NeuralCaseDropItem {
  return Object.freeze({ ...item });
}

function defineCase(definition: NeuralCaseDefinition): NeuralCaseDefinition {
  if (!CASE_ID_SET.has(definition.caseId)) {
    throw new TypeError('Unsupported neural case identifier.');
  }
  if (!Number.isSafeInteger(definition.priceMinor) || definition.priceMinor <= 0) {
    throw new RangeError(`${definition.caseId} priceMinor must be a positive safe integer.`);
  }
  if (definition.title.trim().length === 0 || definition.title.length > 100) {
    throw new RangeError(`${definition.caseId} title must contain 1 to 100 characters.`);
  }
  if (definition.description.trim().length === 0 || definition.description.length > 500) {
    throw new RangeError(`${definition.caseId} description must contain 1 to 500 characters.`);
  }
  if (
    definition.items.length < 1 ||
    definition.items.length > MAX_CASE_ITEMS
  ) {
    throw new RangeError(`${definition.caseId} must contain 1 to ${MAX_CASE_ITEMS} items.`);
  }

  const itemIds = new Set<string>();
  const shardIds = new Set<string>();
  let totalWeight = 0;

  const items = definition.items.map((item) => {
    if (!ITEM_ID_PATTERN.test(item.itemId)) {
      throw new TypeError(`${definition.caseId} contains an invalid itemId.`);
    }
    if (!IDENTIFIER_PATTERN.test(item.shardId)) {
      throw new TypeError(`${definition.caseId} contains an invalid shardId.`);
    }
    if (itemIds.has(item.itemId) || shardIds.has(item.shardId)) {
      throw new TypeError(`${definition.caseId} contains duplicate item or shard identifiers.`);
    }
    if (item.name.trim().length === 0 || item.name.length > 100) {
      throw new RangeError(`${definition.caseId} contains an invalid item name.`);
    }
    if (!RARITIES.has(item.rarity)) {
      throw new TypeError(`${definition.caseId} contains an unsupported rarity.`);
    }
    if (!Number.isSafeInteger(item.weightBps) || item.weightBps <= 0) {
      throw new RangeError(`${definition.caseId} item weights must be positive safe integers.`);
    }
    if (
      !Number.isSafeInteger(item.chipRewardMinor) ||
      item.chipRewardMinor < 0
    ) {
      throw new RangeError(`${definition.caseId} chip rewards must be non-negative safe integers.`);
    }

    itemIds.add(item.itemId);
    shardIds.add(item.shardId);
    totalWeight += item.weightBps;
    if (!Number.isSafeInteger(totalWeight) || totalWeight > NEURAL_CASE_WEIGHT_TOTAL_BPS) {
      throw new RangeError(`${definition.caseId} total item weight exceeds 10,000 BPS.`);
    }

    return freezeItem(item);
  });

  if (totalWeight !== NEURAL_CASE_WEIGHT_TOTAL_BPS) {
    throw new RangeError(
      `${definition.caseId} item weights must sum to exactly ${NEURAL_CASE_WEIGHT_TOTAL_BPS} BPS; received ${totalWeight}.`,
    );
  }

  return Object.freeze({
    caseId: definition.caseId,
    title: definition.title,
    description: definition.description,
    priceMinor: definition.priceMinor,
    items: Object.freeze(items),
  });
}

const CASE_DEFINITIONS: Record<CaseId, NeuralCaseDefinition> = {
  CYBER_STARTER: defineCase({
    caseId: 'CYBER_STARTER',
    title: 'Cyber Starter Pod',
    description: 'Podstawowy zasobnik z gwarantowanym odłamkiem do 45-dniowego Albumu Synapsy.',
    priceMinor: 1_000,
    items: [
      { itemId: 'cs_pulse_1', name: 'Odłamek Impulsu I', rarity: 'COMMON', weightBps: 6_000, chipRewardMinor: 500, shardId: 'S01_PULSE' },
      { itemId: 'cs_prism_2', name: 'Pryzmat Cyjanowy', rarity: 'RARE', weightBps: 2_600, chipRewardMinor: 1_200, shardId: 'S02_PRISM' },
      { itemId: 'cs_cortex_3', name: 'Rdzeń Kory', rarity: 'EPIC', weightBps: 1_000, chipRewardMinor: 2_400, shardId: 'S03_CORTEX' },
      { itemId: 'cs_aether_4', name: 'Eter Kwantowy', rarity: 'LEGENDARY', weightBps: 350, chipRewardMinor: 5_000, shardId: 'S04_AETHER' },
      { itemId: 'cs_singularity', name: 'Osobliwość Alfa', rarity: 'MYTHIC', weightBps: 50, chipRewardMinor: 14_000, shardId: 'S05_ALPHA' },
    ],
  }),
  QUANTUM_CORE: defineCase({
    caseId: 'QUANTUM_CORE',
    title: 'Quantum Core Capsule',
    description: 'Zaawansowana kapsuła z podwyższoną pulą wirtualnych NeuroChips i rzadkimi odłamkami.',
    priceMinor: 5_000,
    items: [
      { itemId: 'qc_wave_1', name: 'Fala Beta', rarity: 'COMMON', weightBps: 6_000, chipRewardMinor: 2_500, shardId: 'S06_BETA' },
      { itemId: 'qc_orbit_2', name: 'Orbita Fotonowa', rarity: 'RARE', weightBps: 2_600, chipRewardMinor: 6_000, shardId: 'S07_ORBIT' },
      { itemId: 'qc_helix_3', name: 'Helisa Synaptyczna', rarity: 'EPIC', weightBps: 1_000, chipRewardMinor: 12_000, shardId: 'S08_HELIX' },
      { itemId: 'qc_crown_4', name: 'Korona Plazmowa', rarity: 'LEGENDARY', weightBps: 350, chipRewardMinor: 25_000, shardId: 'S09_CROWN' },
      { itemId: 'qc_omega', name: 'Rdzeń Omega', rarity: 'MYTHIC', weightBps: 50, chipRewardMinor: 70_000, shardId: 'S10_OMEGA' },
    ],
  }),
  APEX_VAULT: defineCase({
    caseId: 'APEX_VAULT',
    title: 'Apex Neuro Vault',
    description: 'Sezonowy sejf kolekcjonerski z pełną, jawną tabelą prawdopodobieństw.',
    priceMinor: 20_000,
    items: [
      { itemId: 'av_spark_1', name: 'Iskra Węzła', rarity: 'COMMON', weightBps: 6_000, chipRewardMinor: 10_000, shardId: 'S11_SPARK' },
      { itemId: 'av_vector_2', name: 'Wektor Złoty', rarity: 'RARE', weightBps: 2_600, chipRewardMinor: 24_000, shardId: 'S12_VECTOR' },
      { itemId: 'av_nexus_3', name: 'Kryształ Nexusa', rarity: 'EPIC', weightBps: 1_000, chipRewardMinor: 48_000, shardId: 'S13_NEXUS' },
      { itemId: 'av_horizon_4', name: 'Horyzont Zdarzeń', rarity: 'LEGENDARY', weightBps: 350, chipRewardMinor: 100_000, shardId: 'S14_HORIZON' },
      { itemId: 'av_zenith', name: 'Zenit Synapsy', rarity: 'MYTHIC', weightBps: 50, chipRewardMinor: 280_000, shardId: 'S15_ZENITH' },
    ],
  }),
};

/** Immutable, validated case catalogue. All prices/rewards are virtual chips. */
export const NEURAL_CASES: Readonly<Record<CaseId, NeuralCaseDefinition>> =
  Object.freeze(CASE_DEFINITIONS);

function assertCaseId(caseId: unknown): asserts caseId is CaseId {
  if (typeof caseId !== 'string' || !CASE_ID_SET.has(caseId)) {
    throw new RangeError(`Unsupported neural case identifier: ${String(caseId)}`);
  }
}

function assertSeedInputs(serverSeed: string, clientSeed: string, nonce: number): void {
  if (typeof serverSeed !== 'string') {
    throw new TypeError('serverSeed must be a string.');
  }
  if (
    serverSeed.length < NEURAL_CASE_MIN_SERVER_SEED_LENGTH ||
    serverSeed.length > NEURAL_CASE_MAX_SERVER_SEED_LENGTH
  ) {
    throw new RangeError('serverSeed must contain between 1 and 512 characters.');
  }
  if (typeof clientSeed !== 'string') {
    throw new TypeError('clientSeed must be a string.');
  }
  if (
    clientSeed.length < NEURAL_CASE_MIN_CLIENT_SEED_LENGTH ||
    clientSeed.length > NEURAL_CASE_MAX_CLIENT_SEED_LENGTH ||
    !CLIENT_SEED_PATTERN.test(clientSeed)
  ) {
    throw new RangeError('clientSeed must contain 6 to 64 printable ASCII characters.');
  }
  if (!Number.isSafeInteger(nonce) || nonce < 0) {
    throw new RangeError('nonce must be a non-negative safe integer.');
  }
}

function buildDisclosedOdds(definition: NeuralCaseDefinition): readonly DisclosedCaseOdds[] {
  return Object.freeze(
    definition.items.map((item) =>
      Object.freeze({
        itemId: item.itemId,
        name: item.name,
        rarity: item.rarity,
        probabilityPct: Number(((item.weightBps / NEURAL_CASE_WEIGHT_TOTAL_BPS) * 100).toFixed(2)),
        chipRewardMinor: item.chipRewardMinor,
        shardId: item.shardId,
      }),
    ),
  );
}

/** Returns the immutable, complete probability table for a case. */
export function getDisclosedOdds(caseId: CaseId): readonly DisclosedCaseOdds[] {
  assertCaseId(caseId);
  return buildDisclosedOdds(NEURAL_CASES[caseId]);
}

/** Expected virtual-chip reward before any account-level limits or sinks. */
export function getExpectedCaseRewardMinor(caseId: CaseId): number {
  assertCaseId(caseId);
  const definition = NEURAL_CASES[caseId];
  const weightedReward = definition.items.reduce(
    (total, item) => total + item.weightBps * item.chipRewardMinor,
    0,
  );

  if (!Number.isSafeInteger(weightedReward)) {
    throw new RangeError('Expected case reward exceeds the safe integer range.');
  }

  return weightedReward / NEURAL_CASE_WEIGHT_TOTAL_BPS;
}

/**
 * Resolves one case opening using a domain-separated deterministic stream.
 * The V1 prefix is protocol data: clients/verifiers must use the same prefix.
 */
export function openNeuralCase(
  serverSeed: string,
  clientSeed: string,
  nonce: number,
  caseId: CaseId,
): OpenNeuralCaseResult {
  assertSeedInputs(serverSeed, clientSeed, nonce);
  assertCaseId(caseId);

  const definition = NEURAL_CASES[caseId];
  const stream = new DeterministicByteStream(
    serverSeed,
    `${NEURAL_CASES_PROTOCOL_VERSION}:${clientSeed}`,
    nonce,
  );
  const rollBps = stream.nextInt(NEURAL_CASE_WEIGHT_TOTAL_BPS);

  let cumulativeWeight = 0;
  let wonItem: NeuralCaseDropItem | undefined;

  for (const item of definition.items) {
    cumulativeWeight += item.weightBps;
    if (rollBps < cumulativeWeight) {
      wonItem = item;
      break;
    }
  }

  if (wonItem === undefined) {
    // Catalogue validation makes this unreachable; fail closed if invariants break.
    throw new Error('No neural case item matched the deterministic roll.');
  }

  return Object.freeze({
    protocolVersion: NEURAL_CASES_PROTOCOL_VERSION,
    serverSeedHash: sha256Hex(serverSeed),
    clientSeed,
    nonce,
    caseId,
    priceMinor: definition.priceMinor,
    rollBps,
    wonItem,
    chipRewardMinor: wonItem.chipRewardMinor,
    celebrationEligible: wonItem.chipRewardMinor > definition.priceMinor,
    disclosedOdds: buildDisclosedOdds(definition),
  });
}
