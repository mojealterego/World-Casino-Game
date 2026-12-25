CREATE TABLE "crash_game_state" (
  "id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
  "next_round_number" bigint DEFAULT 1 NOT NULL,
  "active_round_id" uuid,
  "coordinator_id" varchar(36),
  "lease_until" timestamptz,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "crash_game_state_singleton" CHECK ("id" = 1),
  CONSTRAINT "crash_game_state_round_positive" CHECK ("next_round_number" > 0)
);
--> statement-breakpoint
CREATE TABLE "crash_rounds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "round_number" bigint NOT NULL,
  "protocol_version" varchar(64) DEFAULT 'SYNAPSE_CRASH_LIVE_V1' NOT NULL,
  "phase" varchar(12) NOT NULL,
  "server_seed_ciphertext" text NOT NULL,
  "commitment_hash" varchar(64) NOT NULL,
  "revealed_server_seed" text,
  "public_salt" varchar(64) NOT NULL,
  "crash_point_cents" integer,
  "phase_started_at" timestamptz NOT NULL,
  "crashed_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "crash_rounds_phase_valid" CHECK ("phase" IN ('BETTING', 'FLYING', 'CRASHED')),
  CONSTRAINT "crash_rounds_number_positive" CHECK ("round_number" > 0),
  CONSTRAINT "crash_rounds_point_valid" CHECK ("crash_point_cents" IS NULL OR "crash_point_cents" BETWEEN 100 AND 1000000),
  CONSTRAINT "crash_rounds_phase_fields_valid" CHECK (("phase" = 'CRASHED' AND "crashed_at" IS NOT NULL AND "crash_point_cents" IS NOT NULL AND "revealed_server_seed" IS NOT NULL) OR ("phase" <> 'CRASHED' AND "crashed_at" IS NULL AND "crash_point_cents" IS NULL AND "revealed_server_seed" IS NULL)),
  CONSTRAINT "crash_rounds_commitment_hash_hex" CHECK ("commitment_hash" ~ '^[0-9a-f]{64}
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_rounds_number_unique" ON "crash_rounds" USING btree ("round_number");
--> statement-breakpoint
CREATE INDEX "crash_rounds_phase_created_idx" ON "crash_rounds" USING btree ("phase", "created_at");
--> statement-breakpoint
CREATE TABLE "crash_bets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "round_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "idempotency_key" varchar(128) NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "metric_date" date NOT NULL,
  "bet_minor" bigint NOT NULL,
  "auto_cashout_cents" integer,
  "cashout_cents" integer,
  "payout_minor" bigint DEFAULT 0 NOT NULL,
  "balance_after_bet_minor" bigint NOT NULL,
  "balance_after_settlement_minor" bigint,
  "status" varchar(12) DEFAULT 'PLACED' NOT NULL,
  "placed_at" timestamptz DEFAULT now() NOT NULL,
  "settled_at" timestamptz,
  CONSTRAINT "crash_bets_amount_positive" CHECK ("bet_minor" BETWEEN 100 AND 100000),
  CONSTRAINT "crash_bets_payout_non_negative" CHECK ("payout_minor" >= 0),
  CONSTRAINT "crash_bets_balance_after_bet_valid" CHECK ("balance_after_bet_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_balance_after_settlement_valid" CHECK ("balance_after_settlement_minor" IS NULL OR "balance_after_settlement_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_status_valid" CHECK ("status" IN ('PLACED', 'CASHED_OUT', 'LOST')),
  CONSTRAINT "crash_bets_auto_cashout_valid" CHECK ("auto_cashout_cents" IS NULL OR "auto_cashout_cents" BETWEEN 101 AND 1000000),
  CONSTRAINT "crash_bets_cashout_valid" CHECK ("cashout_cents" IS NULL OR "cashout_cents" BETWEEN 100 AND 1000000),
  CONSTRAINT "crash_bets_settlement_fields_valid" CHECK (("status" = 'PLACED' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NULL AND "balance_after_settlement_minor" IS NULL) OR ("status" = 'CASHED_OUT' AND "cashout_cents" IS NOT NULL AND "payout_minor" > 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NOT NULL) OR ("status" = 'LOST' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NULL)),
  CONSTRAINT "crash_bets_round_id_crash_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "crash_rounds"("id") ON DELETE RESTRICT,
  CONSTRAINT "crash_bets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_round_user_unique" ON "crash_bets" USING btree ("round_id", "user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_user_idempotency_unique" ON "crash_bets" USING btree ("user_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX "crash_bets_round_status_idx" ON "crash_bets" USING btree ("round_id", "status");
--> statement-breakpoint
CREATE INDEX "crash_bets_user_placed_idx" ON "crash_bets" USING btree ("user_id", "placed_at");
),
  CONSTRAINT "crash_rounds_public_salt_hex" CHECK ("public_salt" ~ '^[0-9a-f]{32}
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_rounds_number_unique" ON "crash_rounds" USING btree ("round_number");
--> statement-breakpoint
CREATE INDEX "crash_rounds_phase_created_idx" ON "crash_rounds" USING btree ("phase", "created_at");
--> statement-breakpoint
CREATE TABLE "crash_bets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "round_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "idempotency_key" varchar(128) NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "metric_date" date NOT NULL,
  "bet_minor" bigint NOT NULL,
  "auto_cashout_cents" integer,
  "cashout_cents" integer,
  "payout_minor" bigint DEFAULT 0 NOT NULL,
  "balance_after_bet_minor" bigint NOT NULL,
  "balance_after_settlement_minor" bigint,
  "status" varchar(12) DEFAULT 'PLACED' NOT NULL,
  "placed_at" timestamptz DEFAULT now() NOT NULL,
  "settled_at" timestamptz,
  CONSTRAINT "crash_bets_amount_positive" CHECK ("bet_minor" BETWEEN 100 AND 100000),
  CONSTRAINT "crash_bets_payout_non_negative" CHECK ("payout_minor" >= 0),
  CONSTRAINT "crash_bets_balance_after_bet_valid" CHECK ("balance_after_bet_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_balance_after_settlement_valid" CHECK ("balance_after_settlement_minor" IS NULL OR "balance_after_settlement_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_status_valid" CHECK ("status" IN ('PLACED', 'CASHED_OUT', 'LOST')),
  CONSTRAINT "crash_bets_auto_cashout_valid" CHECK ("auto_cashout_cents" IS NULL OR "auto_cashout_cents" BETWEEN 101 AND 1000000),
  CONSTRAINT "crash_bets_cashout_valid" CHECK ("cashout_cents" IS NULL OR "cashout_cents" BETWEEN 100 AND 1000000),
  CONSTRAINT "crash_bets_settlement_fields_valid" CHECK (("status" = 'PLACED' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NULL AND "balance_after_settlement_minor" IS NULL) OR ("status" = 'CASHED_OUT' AND "cashout_cents" IS NOT NULL AND "payout_minor" > 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NOT NULL) OR ("status" = 'LOST' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NULL)),
  CONSTRAINT "crash_bets_round_id_crash_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "crash_rounds"("id") ON DELETE RESTRICT,
  CONSTRAINT "crash_bets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_round_user_unique" ON "crash_bets" USING btree ("round_id", "user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_user_idempotency_unique" ON "crash_bets" USING btree ("user_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX "crash_bets_round_status_idx" ON "crash_bets" USING btree ("round_id", "status");
--> statement-breakpoint
CREATE INDEX "crash_bets_user_placed_idx" ON "crash_bets" USING btree ("user_id", "placed_at");
),
  CONSTRAINT "crash_rounds_revealed_seed_hex" CHECK ("revealed_server_seed" IS NULL OR "revealed_server_seed" ~ '^[0-9a-f]{64}
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_rounds_number_unique" ON "crash_rounds" USING btree ("round_number");
--> statement-breakpoint
CREATE INDEX "crash_rounds_phase_created_idx" ON "crash_rounds" USING btree ("phase", "created_at");
--> statement-breakpoint
CREATE TABLE "crash_bets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "round_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "idempotency_key" varchar(128) NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "metric_date" date NOT NULL,
  "bet_minor" bigint NOT NULL,
  "auto_cashout_cents" integer,
  "cashout_cents" integer,
  "payout_minor" bigint DEFAULT 0 NOT NULL,
  "balance_after_bet_minor" bigint NOT NULL,
  "balance_after_settlement_minor" bigint,
  "status" varchar(12) DEFAULT 'PLACED' NOT NULL,
  "placed_at" timestamptz DEFAULT now() NOT NULL,
  "settled_at" timestamptz,
  CONSTRAINT "crash_bets_amount_positive" CHECK ("bet_minor" BETWEEN 100 AND 100000),
  CONSTRAINT "crash_bets_payout_non_negative" CHECK ("payout_minor" >= 0),
  CONSTRAINT "crash_bets_balance_after_bet_valid" CHECK ("balance_after_bet_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_balance_after_settlement_valid" CHECK ("balance_after_settlement_minor" IS NULL OR "balance_after_settlement_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_status_valid" CHECK ("status" IN ('PLACED', 'CASHED_OUT', 'LOST')),
  CONSTRAINT "crash_bets_auto_cashout_valid" CHECK ("auto_cashout_cents" IS NULL OR "auto_cashout_cents" BETWEEN 101 AND 1000000),
  CONSTRAINT "crash_bets_cashout_valid" CHECK ("cashout_cents" IS NULL OR "cashout_cents" BETWEEN 100 AND 1000000),
  CONSTRAINT "crash_bets_settlement_fields_valid" CHECK (("status" = 'PLACED' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NULL AND "balance_after_settlement_minor" IS NULL) OR ("status" = 'CASHED_OUT' AND "cashout_cents" IS NOT NULL AND "payout_minor" > 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NOT NULL) OR ("status" = 'LOST' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NULL)),
  CONSTRAINT "crash_bets_round_id_crash_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "crash_rounds"("id") ON DELETE RESTRICT,
  CONSTRAINT "crash_bets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_round_user_unique" ON "crash_bets" USING btree ("round_id", "user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_user_idempotency_unique" ON "crash_bets" USING btree ("user_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX "crash_bets_round_status_idx" ON "crash_bets" USING btree ("round_id", "status");
--> statement-breakpoint
CREATE INDEX "crash_bets_user_placed_idx" ON "crash_bets" USING btree ("user_id", "placed_at");
)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_rounds_number_unique" ON "crash_rounds" USING btree ("round_number");
--> statement-breakpoint
CREATE INDEX "crash_rounds_phase_created_idx" ON "crash_rounds" USING btree ("phase", "created_at");
--> statement-breakpoint
CREATE TABLE "crash_bets" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "round_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "idempotency_key" varchar(128) NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "metric_date" date NOT NULL,
  "bet_minor" bigint NOT NULL,
  "auto_cashout_cents" integer,
  "cashout_cents" integer,
  "payout_minor" bigint DEFAULT 0 NOT NULL,
  "balance_after_bet_minor" bigint NOT NULL,
  "balance_after_settlement_minor" bigint,
  "status" varchar(12) DEFAULT 'PLACED' NOT NULL,
  "placed_at" timestamptz DEFAULT now() NOT NULL,
  "settled_at" timestamptz,
  CONSTRAINT "crash_bets_amount_positive" CHECK ("bet_minor" BETWEEN 100 AND 100000),
  CONSTRAINT "crash_bets_payout_non_negative" CHECK ("payout_minor" >= 0),
  CONSTRAINT "crash_bets_balance_after_bet_valid" CHECK ("balance_after_bet_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_balance_after_settlement_valid" CHECK ("balance_after_settlement_minor" IS NULL OR "balance_after_settlement_minor" BETWEEN 0 AND 9007199254740991),
  CONSTRAINT "crash_bets_status_valid" CHECK ("status" IN ('PLACED', 'CASHED_OUT', 'LOST')),
  CONSTRAINT "crash_bets_auto_cashout_valid" CHECK ("auto_cashout_cents" IS NULL OR "auto_cashout_cents" BETWEEN 101 AND 1000000),
  CONSTRAINT "crash_bets_cashout_valid" CHECK ("cashout_cents" IS NULL OR "cashout_cents" BETWEEN 100 AND 1000000),
  CONSTRAINT "crash_bets_settlement_fields_valid" CHECK (("status" = 'PLACED' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NULL AND "balance_after_settlement_minor" IS NULL) OR ("status" = 'CASHED_OUT' AND "cashout_cents" IS NOT NULL AND "payout_minor" > 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NOT NULL) OR ("status" = 'LOST' AND "cashout_cents" IS NULL AND "payout_minor" = 0 AND "settled_at" IS NOT NULL AND "balance_after_settlement_minor" IS NULL)),
  CONSTRAINT "crash_bets_round_id_crash_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "crash_rounds"("id") ON DELETE RESTRICT,
  CONSTRAINT "crash_bets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_round_user_unique" ON "crash_bets" USING btree ("round_id", "user_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "crash_bets_user_idempotency_unique" ON "crash_bets" USING btree ("user_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX "crash_bets_round_status_idx" ON "crash_bets" USING btree ("round_id", "status");
--> statement-breakpoint
CREATE INDEX "crash_bets_user_placed_idx" ON "crash_bets" USING btree ("user_id", "placed_at");
