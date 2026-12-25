ALTER TABLE "player_controls"
  ADD COLUMN "requested_session_limit_minutes" integer;
--> statement-breakpoint
ALTER TABLE "player_controls"
  ADD COLUMN "session_limit_increase_available_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "player_controls"
  ADD CONSTRAINT "player_controls_requested_session_valid"
  CHECK ("requested_session_limit_minutes" IS NULL OR "requested_session_limit_minutes" BETWEEN 15 AND 240);
