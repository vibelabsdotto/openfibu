-- Zahlungsverbindung am Unternehmens-Stammsatz (XRechnung BG-16/BT-84).
ALTER TABLE company_details ADD COLUMN IF NOT EXISTS iban text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE company_details ADD COLUMN IF NOT EXISTS bic text NOT NULL DEFAULT '';
