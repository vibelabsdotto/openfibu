-- Steuersemantik je Buchung (P0-06-Grundlage) + Posting-Rolle für UStVA.
-- * `tax_category`: explizite Kategorie (siehe src/common/tax.ts).
--   Bestand wird aus dem Satz abgeleitet (19/7/0/sonst); Eingangsseite
--   und Sonderfälle brauchen ggf. manuelle Nachklassifizierung.
-- * `posting_kind`: receivable (Forderung) / settlement (Umbuchung) /
--   payment (Zahlung) / manual / import. Bestand: manual.
DO $$
BEGIN
  ALTER TABLE bookings ADD COLUMN tax_category text NOT NULL DEFAULT 'domestic-standard';
  ALTER TABLE bookings ADD COLUMN posting_kind text NOT NULL DEFAULT 'manual';

  UPDATE bookings SET tax_category = CASE
    WHEN COALESCE(tax_rate, '0') IN ('19', '19.00') THEN 'domestic-standard'
    WHEN COALESCE(tax_rate, '0') IN ('7', '7.00') THEN 'domestic-reduced'
    WHEN COALESCE(tax_rate, '0') IN ('0', '0.00') THEN 'domestic-zero'
    ELSE 'domestic-other'
  END;
END $$;
--> statement-breakpoint
CREATE INDEX bookings_tax_idx ON bookings (tenant_id, tax_category, posting_kind);
