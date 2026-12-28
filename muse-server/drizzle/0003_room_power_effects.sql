ALTER TABLE rooms ADD COLUMN power_effect TEXT;
--> statement-breakpoint
ALTER TABLE rooms ADD COLUMN power_seq INTEGER NOT NULL DEFAULT 0;
