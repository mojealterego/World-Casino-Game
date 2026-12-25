CREATE TABLE IF NOT EXISTS "realtime_outbox" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "event_type" varchar(64) NOT NULL,
  "payload" jsonb NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "available_at" timestamptz DEFAULT now() NOT NULL,
  "locked_at" timestamptz,
  "processed_at" timestamptz,
  "last_error" varchar(96),
  "created_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "realtime_outbox_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "realtime_outbox_attempts_non_negative" CHECK ("attempts" >= 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "realtime_outbox_pending_idx" ON "realtime_outbox" ("processed_at", "available_at", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "realtime_outbox_user_created_idx" ON "realtime_outbox" ("user_id", "created_at");
