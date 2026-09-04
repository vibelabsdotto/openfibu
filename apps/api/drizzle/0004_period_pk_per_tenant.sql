-- Mandantisierung des PKs: Sperren gelten je Mandant.
-- (tenant_id-Spalte + Backfill kamen aus 0003.)
ALTER TABLE accounting_periods DROP CONSTRAINT IF EXISTS accounting_periods_pkey;
--> statement-breakpoint
ALTER TABLE accounting_periods ADD CONSTRAINT accounting_periods_pkey
  PRIMARY KEY (tenant_id, period);
