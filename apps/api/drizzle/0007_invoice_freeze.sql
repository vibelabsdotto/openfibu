-- XRechnung-Freeze (P0-08): unveränderbares XML/PDF je finalisierter Rechnung
-- + Liefer-/Leistungsdatum (§14 Abs. 4 Nr. 6, BT-72).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS delivery_date date;
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS finalized_xml text;
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS finalized_pdf_b64 text;
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS xml_sha256 text;
--> statement-breakpoint
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS pdf_sha256 text;
