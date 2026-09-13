-- Explicit missing draft values in the existing typed tables. No historical backfill.
ALTER TABLE invoices ADD COLUMN service_period_start date;
ALTER TABLE invoices ADD COLUMN service_period_end date;
ALTER TABLE invoices ADD CONSTRAINT invoice_common_period_order CHECK (service_period_start IS NULL OR service_period_end IS NULL OR service_period_start<=service_period_end);
ALTER TABLE invoices ALTER COLUMN net_total DROP NOT NULL, ALTER COLUMN net_total DROP DEFAULT,
  ALTER COLUMN tax_total DROP NOT NULL, ALTER COLUMN tax_total DROP DEFAULT,
  ALTER COLUMN gross_total DROP NOT NULL, ALTER COLUMN gross_total DROP DEFAULT;
ALTER TABLE invoice_items ALTER COLUMN quantity DROP NOT NULL, ALTER COLUMN quantity DROP DEFAULT,
  ALTER COLUMN net_price DROP NOT NULL, ALTER COLUMN net_price DROP DEFAULT,
  ALTER COLUMN tax_rate DROP NOT NULL, ALTER COLUMN tax_rate DROP DEFAULT;
ALTER TABLE invoice_items DROP CONSTRAINT invoice_item_service_period_pair;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_item_service_period_pair CHECK (service_period_start IS NULL OR service_period_end IS NULL OR service_period_start<=service_period_end);
ALTER TABLE invoices DROP CONSTRAINT invoices_payment_terms_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_payment_terms_check CHECK (
  (status IN ('draft','cancelled') AND (payment_terms IS NULL OR jsonb_typeof(payment_terms)='object')) OR invoice_payment_terms_valid(payment_terms,false));
ALTER TABLE invoices ADD CONSTRAINT invoice_non_draft_amounts CHECK (status IN ('draft','cancelled') OR (net_total IS NOT NULL AND tax_total IS NOT NULL AND gross_total IS NOT NULL)) NOT VALID;

-- Keep all original/journal/monthly guards. This additional deferred check permits restore order,
-- but missing monetary fields can never cross the finalization boundary or enter final items.
CREATE FUNCTION invoice_partial_draft_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE invoice_id_value uuid; tenant uuid; parent invoices%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME='invoices' THEN invoice_id_value:=NEW.id; tenant:=NEW.tenant_id;
  ELSE invoice_id_value:=NEW.invoice_id; tenant:=NEW.tenant_id; END IF;
  SELECT * INTO parent FROM invoices WHERE id=invoice_id_value AND tenant_id=tenant;
  IF parent.status NOT IN ('draft','cancelled') AND EXISTS (
    SELECT 1 FROM invoice_items WHERE invoice_id=invoice_id_value AND tenant_id=tenant AND
      (quantity IS NULL OR net_price IS NULL OR tax_rate IS NULL OR
       ((service_period_start IS NULL) <> (service_period_end IS NULL)))) THEN
    RAISE EXCEPTION 'invoice_incomplete_items' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER invoice_partial_header_guard AFTER INSERT OR UPDATE ON invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_partial_draft_guard();
CREATE CONSTRAINT TRIGGER invoice_partial_item_guard AFTER INSERT OR UPDATE ON invoice_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_partial_draft_guard();

-- A pure attachment has no receipt identity. Ordinary receipts/bank sources keep theirs.
ALTER TABLE documents ALTER COLUMN number DROP NOT NULL, ALTER COLUMN date DROP NOT NULL;
ALTER TABLE documents DROP CONSTRAINT documents_kind_check;
ALTER TABLE documents ADD CONSTRAINT documents_kind_check CHECK (kind IN ('document','bank_source','invoice_attachment'));
ALTER TABLE documents ADD CONSTRAINT documents_receipt_identity CHECK (
  (kind='invoice_attachment' AND number IS NULL AND date IS NULL AND path<>'' AND bytes>0 AND content_sha256 IS NOT NULL) OR
  (kind<>'invoice_attachment' AND number IS NOT NULL AND date IS NOT NULL));
CREATE FUNCTION invoice_attachment_kind_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind THEN RAISE EXCEPTION 'document_kind_immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER documents_attachment_kind_guard BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION invoice_attachment_kind_guard();
CREATE FUNCTION invoice_attachment_not_booking_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM documents WHERE id=NEW.document_id AND tenant_id=NEW.tenant_id AND kind='invoice_attachment') THEN
    RAISE EXCEPTION 'invoice_attachment_not_booking_evidence' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_documents_attachment_guard BEFORE INSERT OR UPDATE ON booking_documents FOR EACH ROW EXECUTE FUNCTION invoice_attachment_not_booking_evidence();
CREATE TRIGGER booking_evidence_attachment_guard BEFORE INSERT OR UPDATE ON booking_evidence FOR EACH ROW EXECUTE FUNCTION invoice_attachment_not_booking_evidence();
