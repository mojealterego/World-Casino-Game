DROP INDEX IF EXISTS "game_rounds_user_game_nonce_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "game_rounds_seed_nonce_unique"
  ON "game_rounds" ("seed_session_id", "nonce");
