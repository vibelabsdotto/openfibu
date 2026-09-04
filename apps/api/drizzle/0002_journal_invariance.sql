-- Phase 1a: Journal-Invarianten (P0-03/P0-04).
-- Jede bookings-Zeile ist genau ein Buchungssatz mit zwei Seiten
-- (coa_id = eine Seite, counter_coa_id = die Gegenseite; Vorzeichen von
-- `amount` legt die Richtung fest, API liefert debit/credit abgeleitet).
-- * `status`: draft (veränderbar) | posted (festgeschrieben) |
--   reversed (per Storno aufgehoben) | legacy (Altbestand, unveränderbar).
-- * Festgeschriebene Sätze brauchen zwei verschiedene Konten und Betrag ≠ 0
--   (CHECK auf Zeilenebene — gilt auch für direkte SQL-Schreiber wie
--   invoices/import; Entwürfe bleiben bewusst zulässig).
-- * Altbestand wird 'legacy': unveränderbar, aber von der Kontenpflicht
--   ausgenommen (keine nachträgliche Verfälschung der Historie).
-- * accounting_periods: gesperrte Monate blockieren Buchen/Storno (Service).
-- * audit_events: append-only Protokoll aller Statusübergänge.
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "status" text DEFAULT 'draft' NOT NULL;
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "reversal_of" uuid;
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "reversed_by" uuid;
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "posted_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "bookings" SET "status" = 'legacy';
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_status_check"
  CHECK ("status" IN ('draft', 'posted', 'reversed', 'legacy'));
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_posted_invariant_check"
  CHECK ("status" IN ('draft', 'legacy') OR (
    "coa_id" IS NOT NULL AND "counter_coa_id" IS NOT NULL
    AND "coa_id" <> "counter_coa_id" AND "amount" <> 0
  ));
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_reversal_of_fk"
  FOREIGN KEY ("reversal_of") REFERENCES "bookings"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_reversed_by_fk"
  FOREIGN KEY ("reversed_by") REFERENCES "bookings"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE TABLE "accounting_periods" (
  "period" text PRIMARY KEY NOT NULL,
  "locked" boolean DEFAULT false NOT NULL,
  "locked_at" timestamp with time zone,
  "locked_by" text,
  "note" text DEFAULT '' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
  "id" uuid PRIMARY KEY NOT NULL,
  "occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
  "actor" text NOT NULL,
  "action" text NOT NULL,
  "entity" text NOT NULL,
  "entity_id" uuid,
  "reason" text DEFAULT '' NOT NULL,
  "before" jsonb,
  "after" jsonb
);
--> statement-breakpoint
CREATE INDEX "audit_events_entity_idx" ON "audit_events" ("entity", "entity_id");
--> statement-breakpoint
CREATE INDEX "bookings_status_idx" ON "bookings" ("status");
