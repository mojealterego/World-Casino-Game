ALTER TABLE "player_controls"
  ADD COLUMN "play_session_started_at" timestamptz NOT NULL DEFAULT now();
--> statement-breakpoint
ALTER TABLE "player_controls"
  ADD COLUMN "last_activity_at" timestamptz NOT NULL DEFAULT now();
