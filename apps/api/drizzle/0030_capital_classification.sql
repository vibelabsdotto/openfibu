-- Append-only historical SKR04 capital classification. No journal rewrite.
ALTER TABLE booking_evidence ADD CONSTRAINT booking_evidence_scope_identity UNIQUE (tenant_id,booking_id,document_id,id);
CREATE TABLE booking_capital_classifications (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  booking_id uuid NOT NULL,
  document_id uuid NOT NULL,
  evidence_id uuid NOT NULL,
  previous_category text NOT NULL CHECK (previous_category='exempt-review'),
  effective_category text NOT NULL CHECK (effective_category='non-taxable-capital'),
  source_snapshot jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot)='object'),
  source_hash text NOT NULL CHECK (source_hash ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  created_by text NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,booking_id),
  FOREIGN KEY (tenant_id,booking_id) REFERENCES bookings(tenant_id,id),
  FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id),
  FOREIGN KEY (tenant_id,booking_id,document_id,evidence_id) REFERENCES booking_evidence(tenant_id,booking_id,document_id,id)
);
CREATE FUNCTION capital_classification_eligible(b bookings) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(b.status='posted' AND b.type='entry' AND b.posting_kind='manual'
    AND b.parent_booking_id IS NULL AND b.reversal_of IS NULL AND b.reversed_by IS NULL
    AND b.invoice_id IS NULL AND b.invoice_payment_id IS NULL AND b.invoice_correction_id IS NULL AND b.invoice_refund_id IS NULL
    AND b.tax_category='exempt-review' AND b.amount>0 AND b.currency='EUR' AND b.tax_rate=0 AND b.tax_amount=0
    AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id=b.coa_id AND a.framework='04' AND a.number='1298')
    AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id=b.counter_coa_id AND a.framework='04' AND a.number='2900')
    AND NOT EXISTS(SELECT 1 FROM bookings r WHERE r.tenant_id=b.tenant_id AND (r.reversal_of=b.id OR r.parent_booking_id=b.id)),false)
$$;
-- PostgreSQL jsonb text, UTF-8, UTC is the versioned fingerprint encoding.
CREATE FUNCTION capital_classification_snapshot(b bookings,e booking_evidence) RETURNS jsonb LANGUAGE sql STABLE SET timezone='UTC' AS $$
  SELECT jsonb_build_object('version',1,'booking',to_jsonb(b),'evidence',to_jsonb(e)-'content_base64',
    'accounts',(SELECT jsonb_agg(jsonb_build_object('id',a.id,'tenant_id',a.tenant_id,'framework',a.framework,'number',a.number) ORDER BY a.id)
      FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id IN (b.coa_id,b.counter_coa_id)))
$$;
CREATE FUNCTION capital_classification_valid(c booking_capital_classifications) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM bookings b JOIN booking_evidence e ON e.tenant_id=b.tenant_id AND e.booking_id=b.id
    WHERE b.tenant_id=c.tenant_id AND b.id=c.booking_id AND e.id=c.evidence_id AND e.document_id=c.document_id
      AND c.previous_category='exempt-review' AND c.effective_category='non-taxable-capital'
      AND capital_classification_eligible(b) AND e.kind='original' AND booking_evidence_valid(e)
      AND e.booking_snapshot=booking_evidence_snapshot(b)
      AND c.source_snapshot=capital_classification_snapshot(b,e)
      AND c.source_hash=encode(sha256(convert_to(c.source_snapshot::text,'UTF8')),'hex'))
$$;
CREATE FUNCTION capital_classification_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bookings%ROWTYPE; e booking_evidence%ROWTYPE; snapshot jsonb;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'capital_classification_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.booking_id FOR UPDATE;
  IF NOT FOUND OR NOT capital_classification_eligible(b) THEN RAISE EXCEPTION 'capital_classification_ineligible' USING ERRCODE='23514'; END IF;
  SELECT * INTO e FROM booking_evidence WHERE tenant_id=NEW.tenant_id AND booking_id=NEW.booking_id AND document_id=NEW.document_id AND id=NEW.evidence_id;
  IF NOT FOUND OR e.kind<>'original' OR NOT booking_evidence_valid(e) OR e.booking_snapshot<>booking_evidence_snapshot(b) THEN
    RAISE EXCEPTION 'capital_classification_evidence_invalid' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id FOR SHARE;
  snapshot := capital_classification_snapshot(b,e);
  IF NEW.source_snapshot IS DISTINCT FROM snapshot OR NEW.source_hash IS DISTINCT FROM encode(sha256(convert_to(snapshot::text,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'capital_classification_stale' USING ERRCODE='23514'; END IF;
  IF NEW.source_hash IS DISTINCT FROM encode(sha256(convert_to(NEW.source_snapshot::text,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'capital_classification_stale' USING ERRCODE='23514'; END IF;
  IF NOT journal_restore_allowed() THEN
    IF NEW.created_by IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') OR NOT booking_evidence_owner(NEW.tenant_id,NEW.created_by) THEN
      RAISE EXCEPTION 'capital_classification_owner_required' USING ERRCODE='23514'; END IF;
    IF EXISTS(SELECT 1 FROM accounting_periods p WHERE p.tenant_id=NEW.tenant_id AND p.locked AND p.period IN (to_char(b.booking_date,'YYYY-MM'),to_char(COALESCE(b.tax_date,b.booking_date),'YYYY-MM'))) THEN
      RAISE EXCEPTION 'period_locked' USING ERRCODE='23514'; END IF;
    NEW.created_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER capital_classification_guard BEFORE INSERT OR UPDATE OR DELETE ON booking_capital_classifications FOR EACH ROW EXECUTE FUNCTION capital_classification_write_guard();
CREATE TRIGGER capital_classification_no_truncate BEFORE TRUNCATE ON booking_capital_classifications FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER capital_classification_audit AFTER INSERT ON booking_capital_classifications FOR EACH ROW EXECUTE FUNCTION journal_row_audit('capital_classification');
CREATE FUNCTION capital_classification_journal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(CASE WHEN TG_OP='INSERT' THEN NEW.tenant_id ELSE OLD.tenant_id END);
  IF EXISTS(SELECT 1 FROM booking_capital_classifications c WHERE c.tenant_id=COALESCE(NEW.tenant_id,OLD.tenant_id)
    AND c.booking_id IN (CASE WHEN TG_OP<>'INSERT' THEN OLD.id END,NEW.reversal_of,NEW.parent_booking_id)) THEN
    RAISE EXCEPTION 'capital_classification_reverse_unsupported' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_capital_classification_guard BEFORE INSERT OR UPDATE OR DELETE ON bookings FOR EACH ROW EXECUTE FUNCTION capital_classification_journal_guard();
DO $$ DECLARE routine record; BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname LIKE 'capital_classification_%'
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END $$;
