-- P1-16/P1-05/P1-12: Upload-Härtung, Eingangsrechnungs-Metadaten,
-- AfA-Basis-Freeze (Anlagenbuchhaltung).
--
-- * documents.bytes: Dateigröße in Bytes (Quota über SUM(bytes) je Tenant).
-- * documents.quarantined: AV-Scan-Flag. true = Datei ist in Quarantäne
--   (Scan fehlgeschlagen/nicht sauber); Standard false. Es ist aktuell KEIN
--   echter Virenscanner angebunden (NullAvScanner meldet immer "clean");
--   das Interface AvScanner.cleanScan() ist für clamav o. Ä. vorbereitet.
-- * documents.original_format: erkanntes Format des Uploads
--   (pdf | xml | zugferd-pdf | xrechnung-xml | cii-xml | txt | zip | jpeg | png).
-- * documents.extracted_json: extrahierte BT-Grundfelder (XRechnung/CII):
--   { standard, number (BT-1), issue_date (BT-2), payable_amount (BT-115),
--   seller_name (BT-27) }.
-- * documents.content_sha256: SHA-256 über die Originalbytes.
-- * assets.basis_amount/basis_year: eingefrorene AfA-Basis (Startwert +
--   Basisjahr) — der Plan wird NICHT rückwirkend aus veränderbaren
--   Stammdaten neu berechnet; Stammdaten-Änderung erzeugt eine neue
--   Planversion (plan_version) ab Änderungsdatum.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS bytes bigint NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN IF NOT EXISTS quarantined boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN IF NOT EXISTS original_format text;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN IF NOT EXISTS extracted_json jsonb;
--> statement-breakpoint
ALTER TABLE documents ADD COLUMN IF NOT EXISTS content_sha256 text;
--> statement-breakpoint
ALTER TABLE assets ADD COLUMN IF NOT EXISTS basis_amount bigint;
--> statement-breakpoint
ALTER TABLE assets ADD COLUMN IF NOT EXISTS basis_year integer;
--> statement-breakpoint
ALTER TABLE assets ADD COLUMN IF NOT EXISTS plan_version integer NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE assets ADD COLUMN IF NOT EXISTS disposal_year integer;
--> statement-breakpoint
ALTER TABLE assets ADD COLUMN IF NOT EXISTS disposal_residual bigint;
--> statement-breakpoint
-- Bestand: Basis aus aktuellen Stammdaten einfrieren (einmalige Migration).
UPDATE assets SET basis_amount = cost, basis_year = CAST(SUBSTRING(CAST(acquired_at AS text) FROM 1 FOR 4) AS integer) WHERE basis_amount IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS documents_tenant_created_idx ON documents (tenant_id, created_at);