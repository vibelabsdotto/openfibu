-- Manual source evidence and dated capture controls. No historical row rewrite.
CREATE TABLE booking_evidence (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  booking_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('original','internal_exception','capture_review')),
  document_id uuid NOT NULL,
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[a-f0-9]{64}$'),
  document_bytes integer NOT NULL CHECK (document_bytes BETWEEN 1 AND 26214400),
  content_base64 text NOT NULL,
  booking_snapshot jsonb NOT NULL,
  reason text NOT NULL DEFAULT '' CHECK (length(reason)<=4000),
  no_input_vat boolean NOT NULL DEFAULT false,
  reviewed_by text NOT NULL CHECK (btrim(reviewed_by)<>''),
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id,booking_id) REFERENCES bookings(tenant_id,id),
  FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id),
  CHECK (kind='original' OR length(btrim(reason)) BETWEEN 10 AND 4000),
  CHECK (kind<>'internal_exception' OR no_input_vat)
);
CREATE INDEX booking_evidence_booking_idx ON booking_evidence(tenant_id,booking_id);
CREATE TABLE booking_capture_policies (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  general_capture_days integer NOT NULL CHECK (general_capture_days BETWEEN 0 AND 366),
  draft_post_days integer NOT NULL CHECK (draft_post_days BETWEEN 1 AND 366),
  cash_coa_ids uuid[] NOT NULL CHECK (array_position(cash_coa_ids,NULL) IS NULL),
  timezone text NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 4000),
  created_by text NOT NULL CHECK (btrim(created_by)<>''),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX booking_capture_policy_time_idx ON booking_capture_policies(tenant_id,created_at);

CREATE FUNCTION booking_evidence_snapshot(b bookings) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT to_jsonb(b) - ARRAY['status','posted_at','updated_at','reversed_by']
$$;
CREATE FUNCTION booking_evidence_owner(t uuid, actor text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM "user" WHERE tenant_id=t AND email=actor AND role='owner' AND NOT disabled)
$$;
CREATE FUNCTION booking_evidence_generated(b bookings) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT
    (b.reversal_of IS NOT NULL AND EXISTS(SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.reversal_of AND s.reversed_by=b.id AND s.status='reversed'))
    OR (b.posting_kind IN ('invoice-revenue','invoice-vat') AND EXISTS(SELECT 1 FROM invoices i WHERE i.tenant_id=b.tenant_id AND i.id=b.invoice_id AND i.status<>'draft' AND i.pdf_sha256 IS NOT NULL AND i.xml_sha256 IS NOT NULL))
    OR (b.posting_kind IN ('invoice-payment','invoice-overpayment','invoice-vat-transfer') AND EXISTS(SELECT 1 FROM invoice_payments p WHERE p.tenant_id=b.tenant_id AND p.id=b.invoice_payment_id AND p.invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability') AND EXISTS(SELECT 1 FROM invoice_corrections c WHERE c.tenant_id=b.tenant_id AND c.id=b.invoice_correction_id AND c.original_invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-refund','invoice-refund-vat','invoice-overpayment-refund') AND EXISTS(SELECT 1 FROM invoice_refunds r WHERE r.tenant_id=b.tenant_id AND r.id=b.invoice_refund_id AND r.invoice_id=b.invoice_id))
    OR (b.posting_kind='asset-depreciation' AND EXISTS(SELECT 1 FROM asset_depreciations a WHERE a.tenant_id=b.tenant_id AND a.booking_id=b.id))
    OR (b.posting_kind IN ('asset-disposal-depreciation','asset-disposal-residual') AND EXISTS(SELECT 1 FROM asset_disposals a WHERE a.tenant_id=b.tenant_id AND CASE WHEN b.posting_kind='asset-disposal-depreciation' THEN a.depreciation_booking_id ELSE a.residual_booking_id END=b.id))
$$;
CREATE FUNCTION booking_evidence_valid(e booking_evidence) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM documents d JOIN booking_documents l ON l.tenant_id=d.tenant_id AND l.document_id=d.id
    WHERE d.tenant_id=e.tenant_id AND d.id=e.document_id AND l.booking_id=e.booking_id AND NOT d.quarantined
      AND d.content_sha256=e.document_sha256 AND d.bytes=e.document_bytes
      AND d.path<>'' AND d.extracted_json->'scan'->>'status'='clean'
      AND octet_length(decode(e.content_base64,'base64'))=e.document_bytes
      AND encode(sha256(decode(e.content_base64,'base64')),'hex')=e.document_sha256)
$$;
CREATE FUNCTION booking_evidence_status(b bookings) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN booking_evidence_generated(b) THEN 'generated_source' ELSE COALESCE((
    SELECT CASE e.kind WHEN 'original' THEN 'verified_original' ELSE 'internal_exception' END
      FROM booking_evidence e WHERE e.tenant_id=b.tenant_id AND e.booking_id=b.id AND e.kind IN ('original','internal_exception')
        AND e.booking_snapshot=booking_evidence_snapshot(b) AND booking_evidence_valid(e)
      ORDER BY CASE e.kind WHEN 'internal_exception' THEN 0 ELSE 1 END,e.reviewed_at DESC LIMIT 1),'missing') END
$$;
CREATE FUNCTION booking_evidence_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bookings%ROWTYPE; d documents%ROWTYPE; actor text;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'booking_evidence_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'booking_evidence_booking_missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO d FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id FOR SHARE;
  IF NOT FOUND OR (NOT journal_restore_allowed() AND (d.quarantined OR d.path='' OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'))
    OR d.content_sha256 IS DISTINCT FROM NEW.document_sha256 OR d.bytes<>NEW.document_bytes
    OR encode(sha256(decode(NEW.content_base64,'base64')),'hex')<>NEW.document_sha256
    OR octet_length(decode(NEW.content_base64,'base64'))<>NEW.document_bytes THEN
    RAISE EXCEPTION 'booking_evidence_original_invalid' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM booking_documents WHERE tenant_id=NEW.tenant_id AND booking_id=NEW.booking_id AND document_id=NEW.document_id) THEN
    RAISE EXCEPTION 'booking_evidence_link_required' USING ERRCODE='23514'; END IF;
  IF NOT journal_restore_allowed() THEN
    actor := NULLIF(current_setting('vibe.actor',true),'');
    IF actor IS NULL OR actor<>NEW.reviewed_by THEN RAISE EXCEPTION 'booking_evidence_actor_required' USING ERRCODE='23514'; END IF;
    IF NEW.kind<>'original' AND NOT booking_evidence_owner(NEW.tenant_id,actor) THEN RAISE EXCEPTION 'booking_evidence_owner_required' USING ERRCODE='23514'; END IF;
    NEW.reviewed_at := clock_timestamp();
    NEW.booking_snapshot := booking_evidence_snapshot(b);
  END IF;
  IF NEW.kind='internal_exception' AND (NOT NEW.no_input_vat OR b.tax_amount<>0 OR b.tax_rate<>0
    OR EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id IN (b.coa_id,b.counter_coa_id) AND ((a.framework='04' AND a.number ~ '^140[0-9]$') OR (a.framework='03' AND a.number ~ '^157[0-9]$')))) THEN
    RAISE EXCEPTION 'booking_internal_evidence_no_vat' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER booking_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON booking_evidence FOR EACH ROW EXECUTE FUNCTION booking_evidence_write_guard();
CREATE TRIGGER booking_evidence_no_truncate BEFORE TRUNCATE ON booking_evidence FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER booking_evidence_audit AFTER INSERT ON booking_evidence FOR EACH ROW EXECUTE FUNCTION journal_row_audit('booking_evidence');

CREATE FUNCTION booking_evidence_post_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bookings%ROWTYPE;
BEGIN
  -- Historic/replayed gaps remain visible, not rewritten into fabricated proof.
  IF journal_restore_allowed() OR (TG_OP='UPDATE' AND OLD.status<>'draft') THEN RETURN NULL; END IF;
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
  IF FOUND AND b.status IN ('posted','reversed') AND booking_evidence_status(b)='missing' THEN
    RAISE EXCEPTION 'booking_evidence_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER booking_evidence_post_guard AFTER INSERT OR UPDATE ON bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking_evidence_post_guard();

CREATE FUNCTION booking_evidence_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS(SELECT 1 FROM booking_evidence WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) THEN
    IF TG_OP='DELETE' OR ROW(NEW.id,NEW.tenant_id,NEW.number,NEW.date,NEW.filename,NEW.path,NEW.content_sha256,NEW.bytes)
      IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.number,OLD.date,OLD.filename,OLD.path,OLD.content_sha256,OLD.bytes) THEN
      RAISE EXCEPTION 'booking_evidence_document_immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER booking_evidence_document_guard BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION booking_evidence_document_guard();
CREATE FUNCTION booking_evidence_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(CASE WHEN TG_OP='INSERT' THEN NEW.tenant_id ELSE OLD.tenant_id END);
  IF TG_OP<>'INSERT' AND EXISTS(SELECT 1 FROM booking_evidence WHERE tenant_id=OLD.tenant_id AND booking_id=OLD.booking_id AND document_id=OLD.document_id) THEN
    RAISE EXCEPTION 'booking_evidence_link_immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER booking_evidence_link_guard BEFORE INSERT OR UPDATE OR DELETE ON booking_documents FOR EACH ROW EXECUTE FUNCTION booking_evidence_link_guard();

CREATE FUNCTION booking_evidence_policy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE aid uuid;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'booking_capture_policy_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=NEW.timezone) THEN RAISE EXCEPTION 'booking_capture_timezone_invalid' USING ERRCODE='23514'; END IF;
  FOREACH aid IN ARRAY NEW.cash_coa_ids LOOP
    IF NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=aid) THEN RAISE EXCEPTION 'booking_capture_account_invalid' USING ERRCODE='23514'; END IF;
  END LOOP;
  IF NOT journal_restore_allowed() THEN
    IF NEW.created_by IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') OR NOT booking_evidence_owner(NEW.tenant_id,NEW.created_by) THEN
      RAISE EXCEPTION 'booking_evidence_owner_required' USING ERRCODE='23514'; END IF;
    NEW.created_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER booking_capture_policy_guard BEFORE INSERT OR UPDATE OR DELETE ON booking_capture_policies FOR EACH ROW EXECUTE FUNCTION booking_evidence_policy_guard();
CREATE TRIGGER booking_capture_policy_no_truncate BEFORE TRUNCATE ON booking_capture_policies FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER booking_capture_policy_audit AFTER INSERT ON booking_capture_policies FOR EACH ROW EXECUTE FUNCTION journal_row_audit('booking_capture_policy');

DO $$ DECLARE routine record; BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname LIKE 'booking_evidence_%'
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END $$;
