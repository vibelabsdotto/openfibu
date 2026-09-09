-- Explicit ordinary domestic PDF originals. Existing rows remain XRechnung.
ALTER TABLE invoices ADD COLUMN invoice_format text NOT NULL DEFAULT 'xrechnung';
ALTER TABLE invoices ADD COLUMN pdf_business_case text;
ALTER TABLE invoices ADD COLUMN pdf_recipient_consent boolean NOT NULL DEFAULT false;
ALTER TABLE invoices ADD CONSTRAINT invoice_format_check CHECK (
  (invoice_format='xrechnung' AND pdf_business_case IS NULL AND NOT pdf_recipient_consent) OR
  (invoice_format='pdf' AND document_type='invoice' AND pdf_business_case IS NOT DISTINCT FROM 'domestic-standard' AND pdf_recipient_consent AND finalized_xml IS NULL AND xml_sha256 IS NULL)
);
CREATE OR REPLACE FUNCTION invoice_original_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.status<>'draft' THEN RAISE EXCEPTION 'invoice_immutable' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id THEN RAISE EXCEPTION 'invoice_identity_immutable' USING ERRCODE='23514'; END IF;
    IF OLD.status<>'draft' THEN
      IF NEW.status='cancelled' AND OLD.status<>'cancelled' THEN
        IF EXISTS(SELECT 1 FROM invoice_payments WHERE tenant_id=OLD.tenant_id AND invoice_id=OLD.id) AND NOT EXISTS(SELECT 1 FROM invoice_corrections WHERE tenant_id=OLD.tenant_id AND original_invoice_id=OLD.id AND legal_ground='agreed_repayment') THEN
          RAISE EXCEPTION 'paid_cancellation_requires_refund' USING ERRCODE='23514';
        END IF;
        IF NOT EXISTS(SELECT 1 FROM invoice_corrections WHERE tenant_id=OLD.tenant_id AND original_invoice_id=OLD.id) THEN RAISE EXCEPTION 'invoice_correction_required' USING ERRCODE='23514'; END IF;
      END IF;
      IF (to_jsonb(OLD)-ARRAY['status','updated_at']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['status','updated_at']) THEN RAISE EXCEPTION 'invoice_immutable' USING ERRCODE='23514'; END IF;
      IF NEW.status='draft' OR (OLD.status='cancelled' AND NEW.status<>OLD.status) THEN RAISE EXCEPTION 'invoice_invalid_transition' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.status NOT IN ('draft','cancelled') THEN
    IF NEW.finalized_pdf_b64 IS NULL OR NEW.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(NEW.finalized_pdf_b64,'base64')),'hex') THEN RAISE EXCEPTION 'invoice_original_missing_or_corrupt' USING ERRCODE='23514'; END IF;
    IF NEW.document_type='invoice' AND NEW.invoice_format='xrechnung' AND (NEW.finalized_xml IS NULL OR NEW.xml_sha256 IS DISTINCT FROM encode(sha256(convert_to(NEW.finalized_xml,'UTF8')),'hex')) THEN RAISE EXCEPTION 'invoice_original_missing_or_corrupt' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;



CREATE TABLE invoice_tax_supplements (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  original_number text NOT NULL,
  original_issue_date date NOT NULL,
  original_pdf_sha256 text NOT NULL CHECK (original_pdf_sha256 ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind IN ('tax_number','vat_id')),
  value text NOT NULL CHECK ((kind='tax_number' AND value ~ '^([0-9]{2,3}/[0-9]{3}/[0-9]{4,5}|[0-9]{13})$') OR (kind='vat_id' AND value ~ '^DE[0-9]{9}$')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  number_assignment_confirmed boolean NOT NULL CHECK (number_assignment_confirmed),
  idempotency_key uuid NOT NULL,
  issue_date date NOT NULL,
  created_by text NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finalized_pdf_b64 text NOT NULL CHECK (length(finalized_pdf_b64)>0),
  pdf_sha256 text NOT NULL CHECK (pdf_sha256 ~ '^[a-f0-9]{64}$'),
  voluntary boolean NOT NULL,
  UNIQUE (tenant_id,invoice_id),
  UNIQUE (tenant_id,idempotency_key),
  UNIQUE (tenant_id,invoice_id,id),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES invoices(tenant_id,id)
);
CREATE TABLE invoice_tax_supplement_attempts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  supplement_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  recipient text NOT NULL CHECK (length(recipient) BETWEEN 3 AND 254 AND recipient !~ '[[:cntrl:]]'),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by text NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 320),
  UNIQUE (tenant_id,idempotency_key),
  UNIQUE (tenant_id,invoice_id,supplement_id,id),
  FOREIGN KEY (tenant_id,invoice_id,supplement_id) REFERENCES invoice_tax_supplements(tenant_id,invoice_id,id)
);
CREATE TABLE invoice_tax_supplement_outcomes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  supplement_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('smtp_accepted','failed','unknown')),
  finished_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by text NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 320),
  UNIQUE (tenant_id,attempt_id),
  FOREIGN KEY (tenant_id,invoice_id,supplement_id,attempt_id) REFERENCES invoice_tax_supplement_attempts(tenant_id,invoice_id,supplement_id,id)
);
CREATE FUNCTION tax_supplement_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i invoices%ROWTYPE; target text; alternate text;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'tax_supplement_immutable' USING ERRCODE='23514'; END IF;
  SELECT * INTO i FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.invoice_id FOR UPDATE;
  IF NOT FOUND OR i.document_type<>'invoice' OR i.status NOT IN ('final','sent','partial','paid','overdue') OR
     i.invoice_format<>'pdf' OR i.pdf_business_case IS DISTINCT FROM 'domestic-standard' OR NOT i.pdf_recipient_consent OR
     i.finalized_xml IS NOT NULL OR i.xml_sha256 IS NOT NULL OR i.gross_total<=0 OR
     i.seller_snapshot->>'country' IS DISTINCT FROM 'DE' OR i.buyer_snapshot->>'country' IS DISTINCT FROM 'DE' OR
     NOT EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=i.tenant_id AND invoice_id=i.id) OR
     EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=i.tenant_id AND invoice_id=i.id AND tax_rate NOT IN (7,19)) THEN
    RAISE EXCEPTION 'tax_supplement_unsupported_original' USING ERRCODE='23514'; END IF;
  IF ROW(NEW.original_number,NEW.original_issue_date,NEW.original_pdf_sha256) IS DISTINCT FROM ROW(i.number,i.issue_date,i.pdf_sha256) OR
     i.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(i.finalized_pdf_b64,'base64')),'hex') OR
     NEW.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(NEW.finalized_pdf_b64,'base64')),'hex') THEN
    RAISE EXCEPTION 'tax_supplement_original_corrupt' USING ERRCODE='23514'; END IF;
  target := i.seller_snapshot->>CASE WHEN NEW.kind='tax_number' THEN 'tax_number' ELSE 'tax_id' END;
  alternate := i.seller_snapshot->>CASE WHEN NEW.kind='tax_number' THEN 'tax_id' ELSE 'tax_number' END;
  IF COALESCE(target,'')<>'' THEN RAISE EXCEPTION 'tax_supplement_target_exists' USING ERRCODE='23514'; END IF;
  IF NEW.voluntary IS DISTINCT FROM (i.gross_total<=2500000 OR COALESCE(alternate,'')<>'') THEN
    RAISE EXCEPTION 'tax_supplement_voluntary_mismatch' USING ERRCODE='23514'; END IF;
  IF NOT journal_restore_allowed() THEN
    IF NEW.created_by IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') OR NOT booking_evidence_owner(NEW.tenant_id,NEW.created_by) THEN
      RAISE EXCEPTION 'tax_supplement_owner_required' USING ERRCODE='23514'; END IF;
    IF NEW.issue_date IS DISTINCT FROM (clock_timestamp() AT TIME ZONE 'Europe/Berlin')::date THEN RAISE EXCEPTION 'tax_supplement_actual_date_required' USING ERRCODE='23514'; END IF;
    NEW.created_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION tax_supplement_delivery_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE started timestamptz;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'tax_supplement_delivery_immutable' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('tax-supplement-send:' || NEW.tenant_id::text || ':' || NEW.supplement_id::text,0));
  IF NOT journal_restore_allowed() AND (NEW.created_by IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') OR NOT booking_evidence_owner(NEW.tenant_id,NEW.created_by)) THEN
    RAISE EXCEPTION 'tax_supplement_owner_required' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='invoice_tax_supplement_attempts' THEN
    IF EXISTS(SELECT 1 FROM invoice_tax_supplement_attempts a LEFT JOIN invoice_tax_supplement_outcomes o ON o.tenant_id=a.tenant_id AND o.attempt_id=a.id
       WHERE a.tenant_id=NEW.tenant_id AND a.supplement_id=NEW.supplement_id AND (o.status IS NULL OR o.status<>'failed')) THEN
      RAISE EXCEPTION 'tax_supplement_send_blocked' USING ERRCODE='23514'; END IF;
    IF NOT journal_restore_allowed() THEN NEW.started_at := clock_timestamp(); END IF;
  ELSE
    SELECT started_at INTO started FROM invoice_tax_supplement_attempts WHERE tenant_id=NEW.tenant_id AND id=NEW.attempt_id AND supplement_id=NEW.supplement_id AND invoice_id=NEW.invoice_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'tax_supplement_attempt_missing' USING ERRCODE='23514'; END IF;
    IF NOT journal_restore_allowed() THEN NEW.finished_at := clock_timestamp(); END IF;
    IF NEW.finished_at<started THEN RAISE EXCEPTION 'tax_supplement_invalid_outcome_date' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER tax_supplement_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_tax_supplements FOR EACH ROW EXECUTE FUNCTION tax_supplement_write_guard();
CREATE TRIGGER tax_supplement_no_truncate BEFORE TRUNCATE ON invoice_tax_supplements FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER tax_supplement_audit AFTER INSERT ON invoice_tax_supplements FOR EACH ROW EXECUTE FUNCTION journal_row_audit('invoice_tax_supplement');
CREATE TRIGGER tax_supplement_attempt_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_tax_supplement_attempts FOR EACH ROW EXECUTE FUNCTION tax_supplement_delivery_guard();
CREATE TRIGGER tax_supplement_attempt_no_truncate BEFORE TRUNCATE ON invoice_tax_supplement_attempts FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER tax_supplement_attempt_audit AFTER INSERT ON invoice_tax_supplement_attempts FOR EACH ROW EXECUTE FUNCTION journal_row_audit('invoice_tax_supplement_attempt');
CREATE TRIGGER tax_supplement_outcome_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_tax_supplement_outcomes FOR EACH ROW EXECUTE FUNCTION tax_supplement_delivery_guard();
CREATE TRIGGER tax_supplement_outcome_no_truncate BEFORE TRUNCATE ON invoice_tax_supplement_outcomes FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER tax_supplement_outcome_audit AFTER INSERT ON invoice_tax_supplement_outcomes FOR EACH ROW EXECUTE FUNCTION journal_row_audit('invoice_tax_supplement_outcome');
DO $$ DECLARE routine record; BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname IN ('invoice_original_guard','booking_evidence_generated','tax_supplement_write_guard','tax_supplement_delivery_guard')
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END $$;

CREATE OR REPLACE FUNCTION booking_evidence_generated(b bookings) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT
    (b.reversal_of IS NOT NULL AND EXISTS(SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.reversal_of AND s.reversed_by=b.id AND s.status='reversed'))
    OR (b.posting_kind IN ('invoice-revenue','invoice-vat') AND EXISTS(SELECT 1 FROM invoices i WHERE i.tenant_id=b.tenant_id AND i.id=b.invoice_id AND i.status<>'draft' AND i.pdf_sha256 IS NOT NULL AND (i.xml_sha256 IS NOT NULL OR (i.invoice_format='pdf' AND i.pdf_business_case='domestic-standard' AND i.pdf_recipient_consent AND i.finalized_xml IS NULL AND i.xml_sha256 IS NULL))))
    OR (b.posting_kind IN ('invoice-payment','invoice-overpayment','invoice-vat-transfer') AND EXISTS(SELECT 1 FROM invoice_payments p WHERE p.tenant_id=b.tenant_id AND p.id=b.invoice_payment_id AND p.invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability') AND EXISTS(SELECT 1 FROM invoice_corrections c WHERE c.tenant_id=b.tenant_id AND c.id=b.invoice_correction_id AND c.original_invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-refund','invoice-refund-vat','invoice-overpayment-refund') AND EXISTS(SELECT 1 FROM invoice_refunds r WHERE r.tenant_id=b.tenant_id AND r.id=b.invoice_refund_id AND r.invoice_id=b.invoice_id))
    OR (b.posting_kind='asset-depreciation' AND EXISTS(SELECT 1 FROM asset_depreciations a WHERE a.tenant_id=b.tenant_id AND a.booking_id=b.id))
    OR (b.posting_kind IN ('asset-disposal-depreciation','asset-disposal-residual') AND EXISTS(SELECT 1 FROM asset_disposals a WHERE a.tenant_id=b.tenant_id AND CASE WHEN b.posting_kind='asset-disposal-depreciation' THEN a.depreciation_booking_id ELSE a.residual_booking_id END=b.id))
$$;
