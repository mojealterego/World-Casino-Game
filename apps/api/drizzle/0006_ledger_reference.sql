ALTER TABLE "ledger_entries"
  ADD COLUMN "reference_id" varchar(128);
--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_reference_type_unique"
  ON "ledger_entries" USING btree ("reference_id", "entry_type")
  WHERE "reference_id" IS NOT NULL;
