CREATE TABLE IF NOT EXISTS "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" varchar(320) NOT NULL,
  "username" varchar(24) NOT NULL,
  "password_hash" text NOT NULL,
  "birth_date" date NOT NULL,
  "client_seed" varchar(64) NOT NULL,
  "disabled_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_unique" ON "users" ("email");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_username_unique" ON "users" ("username");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wallets" (
  "user_id" uuid PRIMARY KEY NOT NULL,
  "currency_code" varchar(16) DEFAULT 'CHIPS' NOT NULL,
  "balance_minor" bigint DEFAULT 0 NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "wallets_balance_non_negative" CHECK ("balance_minor" >= 0),
  CONSTRAINT "wallets_currency_virtual_only" CHECK ("currency_code" = 'CHIPS'),
  CONSTRAINT "wallets_balance_safe" CHECK ("balance_minor" <= 9007199254740991)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "seed_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "server_seed_ciphertext" text NOT NULL,
  "server_seed_hash" varchar(64) NOT NULL,
  "revealed_server_seed" text,
  "client_seed" varchar(64) NOT NULL,
  "next_nonce" bigint DEFAULT 0 NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "revealed_at" timestamptz,
  CONSTRAINT "seed_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "seed_sessions_nonce_non_negative" CHECK ("next_nonce" >= 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "seed_sessions_user_active_idx" ON "seed_sessions" ("user_id", "active");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "seed_sessions_one_active_per_user" ON "seed_sessions" ("user_id") WHERE "active" = true;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "auth_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "expires_at" timestamptz NOT NULL,
  "ended_at" timestamptz,
  "last_seen_at" timestamptz DEFAULT now() NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "auth_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "auth_sessions_expiry_after_creation" CHECK ("expires_at" > "created_at")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_sessions_user_expiry_idx" ON "auth_sessions" ("user_id", "expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "auth_sessions_one_active_per_user" ON "auth_sessions" ("user_id") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "player_controls" (
  "user_id" uuid PRIMARY KEY NOT NULL,
  "daily_loss_limit_minor" bigint NOT NULL,
  "requested_daily_loss_limit_minor" bigint,
  "limit_increase_available_at" timestamptz,
  "session_limit_minutes" integer DEFAULT 240 NOT NULL,
  "self_excluded_until" timestamptz,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "player_controls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "player_controls_daily_loss_positive" CHECK ("daily_loss_limit_minor" > 0),
  CONSTRAINT "player_controls_session_limit_valid" CHECK ("session_limit_minutes" BETWEEN 15 AND 240),
  CONSTRAINT "player_controls_requested_loss_positive" CHECK ("requested_daily_loss_limit_minor" IS NULL OR "requested_daily_loss_limit_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "game_rounds" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "game_type" varchar(32) NOT NULL,
  "protocol_version" varchar(64) NOT NULL,
  "seed_session_id" uuid NOT NULL,
  "nonce" bigint NOT NULL,
  "server_seed_hash" varchar(64) NOT NULL,
  "client_seed" varchar(64) NOT NULL,
  "bet_minor" bigint NOT NULL,
  "payout_minor" bigint NOT NULL,
  "net_delta_minor" bigint NOT NULL,
  "result" jsonb NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "game_rounds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT,
  CONSTRAINT "game_rounds_seed_session_id_seed_sessions_id_fk" FOREIGN KEY ("seed_session_id") REFERENCES "seed_sessions"("id") ON DELETE RESTRICT,
  CONSTRAINT "game_rounds_amounts_non_negative" CHECK ("bet_minor" >= 0 AND "payout_minor" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "game_rounds_user_game_nonce_unique" ON "game_rounds" ("user_id", "game_type", "nonce");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "game_rounds_user_created_idx" ON "game_rounds" ("user_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ledger_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "round_id" uuid,
  "entry_type" varchar(32) NOT NULL,
  "amount_minor" bigint NOT NULL,
  "balance_after_minor" bigint NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT,
  CONSTRAINT "ledger_entries_round_id_game_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "game_rounds"("id") ON DELETE RESTRICT,
  CONSTRAINT "ledger_entries_balance_non_negative" CHECK ("balance_after_minor" >= 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_entries_user_created_idx" ON "ledger_entries" ("user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ledger_entries_round_idx" ON "ledger_entries" ("round_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "idempotency_records" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "key" varchar(128) NOT NULL,
  "operation" varchar(64) NOT NULL,
  "request_hash" varchar(64) NOT NULL,
  "state" varchar(16) DEFAULT 'PROCESSING' NOT NULL,
  "response" jsonb,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "idempotency_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "idempotency_state_valid" CHECK ("state" IN ('PROCESSING', 'COMPLETED'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idempotency_user_key_unique" ON "idempotency_records" ("user_id", "key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idempotency_created_idx" ON "idempotency_records" ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "player_daily_metrics" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "metric_date" date NOT NULL,
  "loss_minor" bigint DEFAULT 0 NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "player_daily_metrics_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "player_daily_metrics_loss_non_negative" CHECK ("loss_minor" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "player_daily_metrics_user_date_unique" ON "player_daily_metrics" ("user_id", "metric_date");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "player_inventory" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "round_id" uuid NOT NULL,
  "case_id" varchar(32) NOT NULL,
  "item_id" varchar(64) NOT NULL,
  "shard_id" varchar(64) NOT NULL,
  "rarity" varchar(16) NOT NULL,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "player_inventory_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "player_inventory_round_id_game_rounds_id_fk" FOREIGN KEY ("round_id") REFERENCES "game_rounds"("id") ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "player_inventory_user_created_idx" ON "player_inventory" ("user_id", "created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "player_inventory_round_unique" ON "player_inventory" ("round_id");
