-- Kopie-Adressen (cc/bcc) beim Rechnungsversand.
--
-- Ergänzt die Versand-Attempt-Tabellen um die tatsächlich verwendeten Kopien.
-- Ohne Kopien bleiben beide Spalten leer; bestehende Zeilen erhalten leere
-- Arrays und verhalten sich exakt wie vorher. Die Attempt-Zeilen bleiben
-- append-only; die Guards aus 0032/0035 lehnen UPDATE weiterhin ab.
--
-- Grenzen: höchstens 10 Kopien insgesamt, keine NULL-Einträge, keine
-- Leerraum- oder Steuerzeichen (Header-Injection). Die vollständige
-- Format- und Empfängerpolitik prüft die Anwendung vor dem Insert; die
-- CHECKs sind die letzte Rückversicherung gegen kaputte Werte.
-- PostgreSQL erlaubt keine Subqueries in CHECK, deshalb der Umweg über
-- array_to_string statt unnest.

ALTER TABLE invoice_pending_tax_attempts
  ADD COLUMN cc text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN bcc text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD CONSTRAINT invoice_pending_tax_attempts_cc_check
    CHECK (cardinality(cc) <= 10 AND array_position(cc, NULL) IS NULL AND
           array_to_string(cc, ',') !~ '[[:cntrl:][:space:]]'),
  ADD CONSTRAINT invoice_pending_tax_attempts_bcc_check
    CHECK (cardinality(bcc) <= 10 AND array_position(bcc, NULL) IS NULL AND
           array_to_string(bcc, ',') !~ '[[:cntrl:][:space:]]'),
  ADD CONSTRAINT invoice_pending_tax_attempts_copy_limit_check
    CHECK (cardinality(cc) + cardinality(bcc) <= 10);

ALTER TABLE invoice_tax_supplement_attempts
  ADD COLUMN cc text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN bcc text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD CONSTRAINT invoice_tax_supplement_attempts_cc_check
    CHECK (cardinality(cc) <= 10 AND array_position(cc, NULL) IS NULL AND
           array_to_string(cc, ',') !~ '[[:cntrl:][:space:]]'),
  ADD CONSTRAINT invoice_tax_supplement_attempts_bcc_check
    CHECK (cardinality(bcc) <= 10 AND array_position(bcc, NULL) IS NULL AND
           array_to_string(bcc, ',') !~ '[[:cntrl:][:space:]]'),
  ADD CONSTRAINT invoice_tax_supplement_attempts_copy_limit_check
    CHECK (cardinality(cc) + cardinality(bcc) <= 10);
