import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: varchar('email', { length: 320 }).notNull(),
    username: varchar('username', { length: 24 }).notNull(),
    passwordHash: text('password_hash').notNull(),
    birthDate: date('birth_date', { mode: 'string' }).notNull(),
    clientSeed: varchar('client_seed', { length: 64 }).notNull(),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('users_email_unique').on(table.email),
    uniqueIndex('users_username_unique').on(table.username)
  ]
);

export const wallets = pgTable(
  'wallets',
  {
    userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
    currencyCode: varchar('currency_code', { length: 16 }).notNull().default('CHIPS'),
    balanceMinor: bigint('balance_minor', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  () => [
    check('wallets_balance_non_negative', sql.raw('"balance_minor" >= 0')),
    check('wallets_currency_virtual_only', sql.raw('"currency_code" = \'CHIPS\'')),
    check('wallets_balance_safe', sql.raw('"balance_minor" <= 9007199254740991'))
  ]
);

export const seedSessions = pgTable(
  'seed_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    serverSeedCiphertext: text('server_seed_ciphertext').notNull(),
    serverSeedHash: varchar('server_seed_hash', { length: 64 }).notNull(),
    revealedServerSeed: text('revealed_server_seed'),
    clientSeed: varchar('client_seed', { length: 64 }).notNull(),
    nextNonce: bigint('next_nonce', { mode: 'number' }).notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    revealedAt: timestamp('revealed_at', { withTimezone: true })
  },
  (table) => [
    index('seed_sessions_user_active_idx').on(table.userId, table.active),
    uniqueIndex('seed_sessions_one_active_per_user')
      .on(table.userId)
      .where(sql`active = true`),
    check('seed_sessions_nonce_non_negative', sql.raw('"next_nonce" >= 0'))
  ]
);

export const gameRounds = pgTable(
  'game_rounds',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    gameType: varchar('game_type', { length: 32 }).notNull(),
    protocolVersion: varchar('protocol_version', { length: 64 }).notNull(),
    seedSessionId: uuid('seed_session_id').notNull().references(() => seedSessions.id, { onDelete: 'restrict' }),
    nonce: bigint('nonce', { mode: 'number' }).notNull(),
    serverSeedHash: varchar('server_seed_hash', { length: 64 }).notNull(),
    clientSeed: varchar('client_seed', { length: 64 }).notNull(),
    betMinor: bigint('bet_minor', { mode: 'number' }).notNull(),
    payoutMinor: bigint('payout_minor', { mode: 'number' }).notNull(),
    netDeltaMinor: bigint('net_delta_minor', { mode: 'number' }).notNull(),
    result: jsonb('result').notNull().$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('game_rounds_seed_nonce_unique').on(table.seedSessionId, table.nonce),
    index('game_rounds_user_created_idx').on(table.userId, table.createdAt),
    check('game_rounds_amounts_non_negative', sql.raw('"bet_minor" >= 0 AND "payout_minor" >= 0'))
  ]
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
    roundId: uuid('round_id').references(() => gameRounds.id, { onDelete: 'restrict' }),
    entryType: varchar('entry_type', { length: 32 }).notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    balanceAfterMinor: bigint('balance_after_minor', { mode: 'number' }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('ledger_entries_user_created_idx').on(table.userId, table.createdAt),
    index('ledger_entries_round_idx').on(table.roundId),
    check('ledger_entries_balance_non_negative', sql.raw('"balance_after_minor" >= 0'))
  ]
);

export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    key: varchar('key', { length: 128 }).notNull(),
    operation: varchar('operation', { length: 64 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    state: varchar('state', { length: 16 }).notNull().default('PROCESSING'),
    response: jsonb('response').$type<Record<string, unknown> | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('idempotency_user_key_unique').on(table.userId, table.key),
    index('idempotency_created_idx').on(table.createdAt),
    check('idempotency_state_valid', sql.raw('"state" IN (\'PROCESSING\', \'COMPLETED\')'))
  ]
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('auth_sessions_user_expiry_idx').on(table.userId, table.expiresAt),
    uniqueIndex('auth_sessions_one_active_per_user')
      .on(table.userId)
      .where(sql`ended_at IS NULL`),
    check('auth_sessions_expiry_after_creation', sql.raw('"expires_at" > "created_at"'))
  ]
);

export const playerControls = pgTable(
  'player_controls',
  {
    userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
    dailyLossLimitMinor: bigint('daily_loss_limit_minor', { mode: 'number' }).notNull(),
    requestedDailyLossLimitMinor: bigint('requested_daily_loss_limit_minor', { mode: 'number' }),
    limitIncreaseAvailableAt: timestamp('limit_increase_available_at', { withTimezone: true }),
    sessionLimitMinutes: integer('session_limit_minutes').notNull().default(240),
    requestedSessionLimitMinutes: integer('requested_session_limit_minutes'),
    sessionLimitIncreaseAvailableAt: timestamp('session_limit_increase_available_at', { withTimezone: true }),
    playSessionStartedAt: timestamp('play_session_started_at', { withTimezone: true }).notNull().defaultNow(),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().defaultNow(),
    selfExcludedUntil: timestamp('self_excluded_until', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  () => [
    check('player_controls_daily_loss_positive', sql.raw('"daily_loss_limit_minor" > 0')),
    check('player_controls_session_limit_valid', sql.raw('"session_limit_minutes" BETWEEN 15 AND 240')),
    check('player_controls_requested_session_valid', sql.raw('"requested_session_limit_minutes" IS NULL OR "requested_session_limit_minutes" BETWEEN 15 AND 240')),
    check('player_controls_requested_loss_positive', sql.raw('"requested_daily_loss_limit_minor" IS NULL OR "requested_daily_loss_limit_minor" > 0'))
  ]
);

export const playerDailyMetrics = pgTable(
  'player_daily_metrics',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    metricDate: date('metric_date', { mode: 'string' }).notNull(),
    lossMinor: bigint('loss_minor', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('player_daily_metrics_user_date_unique').on(table.userId, table.metricDate),
    check('player_daily_metrics_loss_non_negative', sql.raw('"loss_minor" >= 0'))
  ]
);

export const playerInventory = pgTable(
  'player_inventory',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    roundId: uuid('round_id').notNull().references(() => gameRounds.id, { onDelete: 'restrict' }),
    caseId: varchar('case_id', { length: 32 }).notNull(),
    itemId: varchar('item_id', { length: 64 }).notNull(),
    shardId: varchar('shard_id', { length: 64 }).notNull(),
    rarity: varchar('rarity', { length: 16 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('player_inventory_user_created_idx').on(table.userId, table.createdAt),
    uniqueIndex('player_inventory_round_unique').on(table.roundId)
  ]
);

export const realtimeOutbox = pgTable(
  'realtime_outbox',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    eventType: varchar('event_type', { length: 64 }).notNull(),
    payload: jsonb('payload').notNull().$type<Record<string, unknown>>(),
    attempts: integer('attempts').notNull().default(0),
    availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    lastError: varchar('last_error', { length: 96 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    index('realtime_outbox_pending_idx').on(table.processedAt, table.availableAt, table.createdAt),
    index('realtime_outbox_user_created_idx').on(table.userId, table.createdAt),
    check('realtime_outbox_attempts_non_negative', sql.raw('"attempts" >= 0'))
  ]
);

export const schema = {
  users,
  wallets,
  seedSessions,
  gameRounds,
  ledgerEntries,
  idempotencyRecords,
  playerControls,
  authSessions,
  playerDailyMetrics,
  playerInventory,
  realtimeOutbox
};
