-- Invoice numbering, immutable originals and linked correction documents.
-- Do not rewrite legacy originals. Missing original bytes need reviewed recovery.
ALTER TABLE invoices DROP CONSTRAINT invoices_number_unique;
ALTER TABLE invoices ADD CONSTRAINT invoices_tenant_type_number_unique UNIQUE (tenant_id, document_type, number);
ALTER TABLE invoices ADD CONSTRAINT invoices_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id);
ALTER TABLE invoices ADD CONSTRAINT invoices_tenant_quote_fk FOREIGN KEY (tenant_id, source_quote_id) REFERENCES invoices (tenant_id, id);
CREATE UNIQUE INDEX invoices_one_quote_conversion ON invoices (tenant_id, source_quote_id) WHERE source_quote_id IS NOT NULL;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_tenant_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id);
ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_tenant_id_unique UNIQUE (tenant_id, id);
CREATE UNIQUE INDEX invoice_payments_one_bank_reference ON invoice_payments (tenant_id, booking_id) WHERE booking_id IS NOT NULL;

CREATE TABLE invoice_corrections (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  original_invoice_id uuid NOT NULL,
  number text NOT NULL,
  issue_date date NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  net_total bigint NOT NULL,
  tax_total bigint NOT NULL,
  gross_total bigint NOT NULL,
  finalized_xml text NOT NULL,
  finalized_pdf_b64 text NOT NULL,
  xml_sha256 text NOT NULL,
  pdf_sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_corrections_tenant_id_unique UNIQUE (tenant_id, id),
  CONSTRAINT invoice_corrections_original_unique UNIQUE (tenant_id, original_invoice_id),
  CONSTRAINT invoice_corrections_number_unique UNIQUE (tenant_id, number),
  CONSTRAINT invoice_corrections_original_fk FOREIGN KEY (tenant_id, original_invoice_id) REFERENCES invoices (tenant_id, id),
  CONSTRAINT invoice_corrections_totals CHECK (net_total + tax_total = gross_total AND gross_total > 0),
  CONSTRAINT invoice_corrections_xml_hash CHECK (xml_sha256 = encode(sha256(convert_to(finalized_xml, 'UTF8')), 'hex')),
  CONSTRAINT invoice_corrections_pdf_hash CHECK (pdf_sha256 = encode(sha256(decode(finalized_pdf_b64, 'base64')), 'hex'))
);

ALTER TABLE bookings ADD COLUMN invoice_id uuid;
ALTER TABLE bookings ADD COLUMN invoice_payment_id uuid;
ALTER TABLE bookings ADD COLUMN invoice_correction_id uuid;
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_invoice_payment_fk FOREIGN KEY (tenant_id, invoice_payment_id) REFERENCES invoice_payments (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_invoice_correction_fk FOREIGN KEY (tenant_id, invoice_correction_id) REFERENCES invoice_corrections (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION invoice_original_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'invoice_immutable' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id THEN RAISE EXCEPTION 'invoice_identity_immutable' USING ERRCODE = '23514'; END IF;
    IF OLD.status <> 'draft' THEN
      IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
        IF EXISTS (SELECT 1 FROM invoice_payments WHERE tenant_id=OLD.tenant_id AND invoice_id=OLD.id) THEN
          RAISE EXCEPTION 'paid_cancellation_requires_refund' USING ERRCODE = '23514';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM invoice_corrections WHERE tenant_id=OLD.tenant_id AND original_invoice_id=OLD.id) THEN
          RAISE EXCEPTION 'invoice_correction_required' USING ERRCODE = '23514';
        END IF;
      END IF;
      IF (to_jsonb(OLD) - ARRAY['status','updated_at']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['status','updated_at']) THEN
        RAISE EXCEPTION 'invoice_immutable' USING ERRCODE = '23514';
      END IF;
      IF NEW.status = 'draft' OR (OLD.status = 'cancelled' AND NEW.status <> OLD.status) THEN
        RAISE EXCEPTION 'invoice_invalid_transition' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.status NOT IN ('draft', 'cancelled') THEN
    IF NEW.finalized_pdf_b64 IS NULL OR NEW.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(NEW.finalized_pdf_b64,'base64')),'hex') THEN
      RAISE EXCEPTION 'invoice_original_missing_or_corrupt' USING ERRCODE = '23514';
    END IF;
    IF NEW.document_type = 'invoice' AND (NEW.finalized_xml IS NULL OR NEW.xml_sha256 IS DISTINCT FROM encode(sha256(convert_to(NEW.finalized_xml,'UTF8')),'hex')) THEN
      RAISE EXCEPTION 'invoice_original_missing_or_corrupt' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoices_original_guard BEFORE INSERT OR UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_original_guard();

CREATE FUNCTION invoice_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_status text;
BEGIN
  -- Parent row lock uses the same order as finalization and payment.
  SELECT status INTO parent_status FROM invoices
    WHERE tenant_id = COALESCE(OLD.tenant_id,NEW.tenant_id) AND id = COALESCE(OLD.invoice_id,NEW.invoice_id) FOR UPDATE;
  IF parent_status <> 'draft' THEN RAISE EXCEPTION 'invoice_items_immutable' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'UPDATE' AND ROW(OLD.tenant_id,OLD.invoice_id,OLD.id) IS DISTINCT FROM ROW(NEW.tenant_id,NEW.invoice_id,NEW.id) THEN
    RAISE EXCEPTION 'invoice_item_identity_immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_items_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_items FOR EACH ROW EXECUTE FUNCTION invoice_item_guard();
CREATE TRIGGER invoice_payments_immutable BEFORE UPDATE OR DELETE ON invoice_payments FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoice_corrections_immutable BEFORE UPDATE OR DELETE ON invoice_corrections FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoices_no_truncate BEFORE TRUNCATE ON invoices FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoice_items_no_truncate BEFORE TRUNCATE ON invoice_items FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoice_payments_no_truncate BEFORE TRUNCATE ON invoice_payments FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoice_corrections_no_truncate BEFORE TRUNCATE ON invoice_corrections FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoice_corrections_audit AFTER INSERT ON invoice_corrections FOR EACH ROW EXECUTE FUNCTION journal_row_audit('invoice_correction');
