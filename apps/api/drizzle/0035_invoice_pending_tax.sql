-- Explicit, formally incomplete pending-tax PDF originals. No historical rewrite.
ALTER TABLE invoices ADD COLUMN pending_tax jsonb;
ALTER TABLE invoices ADD COLUMN pending_tax_fingerprint text;
ALTER TABLE invoices ADD CONSTRAINT invoice_pending_tax_pair CHECK (
  (pending_tax IS NULL AND pending_tax_fingerprint IS NULL) OR
  (pending_tax IS NOT NULL AND jsonb_typeof(pending_tax)='object' AND
   pending_tax_fingerprint IS NOT NULL AND pending_tax_fingerprint ~ '^[a-f0-9]{64}$')
);
-- Canonical sorted request JSON is hashed by the service, not PostgreSQL JSONB
-- text serialization. UUID case is immaterial for tenant-wide key uniqueness.
CREATE UNIQUE INDEX invoice_pending_tax_request_unique
  ON invoices(tenant_id, lower(pending_tax->>'idempotency_key')) WHERE pending_tax IS NOT NULL;

CREATE FUNCTION invoice_pending_tax_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p jsonb; k text; s jsonb; application date; first_day date; last_day date; deadline date; accepted timestamptz;
  actual timestamptz := clock_timestamp(); today date := (actual AT TIME ZONE 'Europe/Berlin')::date;
  initial boolean;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.pending_tax IS NOT NULL THEN RAISE EXCEPTION 'pending_tax_immutable' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  initial := TG_OP='INSERT' OR OLD.pending_tax IS NULL;
  IF TG_OP='UPDATE' AND OLD.pending_tax IS NOT NULL AND
    (to_jsonb(OLD)-ARRAY['status','updated_at']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['status','updated_at']) THEN
    RAISE EXCEPTION 'pending_tax_immutable' USING ERRCODE='23514'; END IF;
  IF NEW.pending_tax IS NULL THEN RETURN NEW; END IF;
  p := NEW.pending_tax;
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR
    NOT p ?& ARRAY['application_date','tax_office','application_reference','application_confirmed','incomplete_invoice_confirmed',
      'service_period_start','service_period_end','completed_single_period_confirmed','idempotency_key','accepted_at','accepted_by','completion_due_date'] OR
    p-ARRAY['application_date','tax_office','application_reference','application_confirmed','incomplete_invoice_confirmed',
      'service_period_start','service_period_end','completed_single_period_confirmed','idempotency_key','accepted_at','accepted_by','completion_due_date'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'pending_tax_invalid_metadata' USING ERRCODE='23514'; END IF;
  FOREACH k IN ARRAY ARRAY['application_date','tax_office','application_reference','service_period_start','service_period_end',
    'idempotency_key','accepted_at','accepted_by','completion_due_date'] LOOP
    IF jsonb_typeof(p->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'pending_tax_invalid_metadata' USING ERRCODE='23514'; END IF;
  END LOOP;
  IF p->'application_confirmed' IS DISTINCT FROM 'true'::jsonb OR p->'incomplete_invoice_confirmed' IS DISTINCT FROM 'true'::jsonb OR
     p->'completed_single_period_confirmed' IS DISTINCT FROM 'true'::jsonb OR
     length(p->>'tax_office') NOT BETWEEN 3 AND 200 OR length(p->>'application_reference') NOT BETWEEN 3 AND 500 OR
     p->>'tax_office' !~ '[^[:space:]]' OR p->>'application_reference' !~ '[^[:space:]]' OR
     length(p->>'accepted_by') NOT BETWEEN 3 AND 320 OR p->>'accepted_by' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR
     p->>'idempotency_key' !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'pending_tax_invalid_metadata' USING ERRCODE='23514'; END IF;
  FOREACH k IN ARRAY ARRAY['application_date','service_period_start','service_period_end','completion_due_date'] LOOP
    IF p->>k !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RAISE EXCEPTION 'pending_tax_invalid_date' USING ERRCODE='23514'; END IF;
    -- Cast errors and PostgreSQL date normalization must fail as validation.
    BEGIN
      IF (p->>k)::date::text IS DISTINCT FROM p->>k THEN RAISE EXCEPTION 'pending_tax_invalid_date' USING ERRCODE='23514'; END IF;
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
      RAISE EXCEPTION 'pending_tax_invalid_date' USING ERRCODE='23514';
    END;
  END LOOP;
  IF p->>'accepted_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?Z$' THEN
    RAISE EXCEPTION 'pending_tax_invalid_date' USING ERRCODE='23514'; END IF;
  BEGIN accepted := (p->>'accepted_at')::timestamptz;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
    RAISE EXCEPTION 'pending_tax_invalid_date' USING ERRCODE='23514';
  END;
  application := (p->>'application_date')::date;
  first_day := (p->>'service_period_start')::date;
  last_day := (p->>'service_period_end')::date;
  deadline := (last_day + interval '6 months')::date;
  IF NEW.issue_date IS NULL OR NEW.issue_date NOT BETWEEN DATE '2026-01-01' AND DATE '2026-12-31' OR
     first_day NOT BETWEEN DATE '2025-01-01' AND DATE '2026-12-31' OR first_day>last_day OR
     date_trunc('month',first_day)<>date_trunc('month',last_day) OR last_day>NEW.issue_date OR
     NEW.delivery_date IS DISTINCT FROM last_day OR application>NEW.issue_date OR
     (p->>'completion_due_date')::date<>deadline OR NEW.issue_date>deadline OR
     (accepted AT TIME ZONE 'Europe/Berlin')::date IS DISTINCT FROM NEW.issue_date THEN
    RAISE EXCEPTION 'pending_tax_invalid_period' USING ERRCODE='23514'; END IF;
  IF NEW.document_type<>'invoice' OR NEW.invoice_format<>'pdf' OR NEW.pdf_business_case IS DISTINCT FROM 'domestic-standard' OR
     NOT NEW.pdf_recipient_consent OR NEW.finalized_xml IS NOT NULL OR NEW.xml_sha256 IS NOT NULL OR
     NEW.gross_total<=2500000 OR NEW.net_total<=0 OR NEW.tax_total<=0 OR NEW.net_total+NEW.tax_total<>NEW.gross_total OR
     NEW.status NOT IN ('draft','final','sent','partial','paid','overdue') OR
     jsonb_typeof(NEW.seller_snapshot) IS DISTINCT FROM 'object' OR jsonb_typeof(NEW.buyer_snapshot) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'pending_tax_unsupported_original' USING ERRCODE='23514'; END IF;
  FOREACH s IN ARRAY ARRAY[NEW.seller_snapshot, NEW.buyer_snapshot] LOOP
    IF s->>'country' IS DISTINCT FROM 'DE' OR (s ? 'currency' AND s->>'currency' IS DISTINCT FROM 'EUR') THEN
      RAISE EXCEPTION 'pending_tax_unsupported_original' USING ERRCODE='23514'; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['tax_number','tax_id'] LOOP
    IF NEW.seller_snapshot ? k AND NEW.seller_snapshot->k NOT IN ('null'::jsonb, '""'::jsonb) THEN
      RAISE EXCEPTION 'pending_tax_identifiers_not_empty' USING ERRCODE='23514'; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(NEW.seller_snapshot) key WHERE key NOT IN ('tax_number','tax_id') AND
    lower(regexp_replace(key,'[^a-zA-Z0-9]','','g')) IN ('taxnumber','taxid','vatid','vatnumber','ustid','ustidnr','umsatzsteuerid','steuernummer')) THEN
    RAISE EXCEPTION 'pending_tax_identifier_alias' USING ERRCODE='23514'; END IF;
  IF (initial OR (TG_OP='UPDATE' AND OLD.status='draft' AND NEW.status<>'draft')) AND NOT journal_restore_allowed() THEN
    PERFORM journal_lock_tenant(NEW.tenant_id);
    IF p->>'accepted_by' IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') OR NOT booking_evidence_owner(NEW.tenant_id,p->>'accepted_by') THEN
      RAISE EXCEPTION 'pending_tax_owner_required' USING ERRCODE='23514'; END IF;
    -- Preserve the server stamp already used to produce the original PDF.
    IF NEW.issue_date IS DISTINCT FROM today OR accepted<actual-interval '5 minutes' OR accepted>actual+interval '5 seconds' THEN
      RAISE EXCEPTION 'pending_tax_actual_date_required' USING ERRCODE='23514'; END IF;
    IF EXISTS(SELECT 1 FROM accounting_periods WHERE tenant_id=NEW.tenant_id AND locked AND period IN (to_char(NEW.issue_date,'YYYY-MM'),to_char(last_day,'YYYY-MM'))) THEN
      RAISE EXCEPTION 'period_locked' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoices_pending_tax_guard BEFORE INSERT OR UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_guard();

CREATE FUNCTION invoice_pending_tax_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i invoices%ROWTYPE;
BEGIN
  SELECT * INTO i FROM invoices WHERE tenant_id=COALESCE(NEW.tenant_id,OLD.tenant_id) AND id=COALESCE(NEW.invoice_id,OLD.invoice_id) FOR UPDATE;
  IF i.pending_tax IS NOT NULL AND NOT (TG_OP='INSERT' AND i.status='draft' AND journal_restore_allowed()) THEN
    RAISE EXCEPTION 'pending_tax_items_immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_pending_tax_item_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_items FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_item_guard();

-- Check the final transaction state: the service posts before freezing the
-- invoice; restore legitimately inserts draft parents before immutable items.
CREATE FUNCTION invoice_pending_tax_relations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i invoices%ROWTYPE; target uuid; tid uuid;
BEGIN
  tid := COALESCE(NEW.tenant_id,OLD.tenant_id);
  IF TG_TABLE_NAME='invoices' THEN target := NEW.id;
  ELSE target := COALESCE(NEW.invoice_id,OLD.invoice_id); END IF;
  SELECT * INTO i FROM invoices WHERE tenant_id=tid AND id=target;
  IF NOT FOUND OR i.pending_tax IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=tid AND invoice_id=target) OR
     EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=tid AND invoice_id=target AND tax_rate NOT IN (7,19)) THEN
    RAISE EXCEPTION 'pending_tax_unsupported_items' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM invoice_payments WHERE tenant_id=tid AND invoice_id=target AND (paid_at IS NULL OR paid_at<i.delivery_date)) THEN
    RAISE EXCEPTION 'pending_tax_advance_payment_not_supported' USING ERRCODE='23514'; END IF;
  IF i.status<>'draft' AND (
    NOT EXISTS(SELECT 1 FROM bookings WHERE tenant_id=tid AND invoice_id=target AND posting_kind='invoice-revenue' AND status='posted') OR
    NOT EXISTS(SELECT 1 FROM bookings WHERE tenant_id=tid AND invoice_id=target AND posting_kind='invoice-vat' AND status='posted') OR
    EXISTS(SELECT 1 FROM bookings WHERE tenant_id=tid AND invoice_id=target AND posting_kind IN ('invoice-revenue','invoice-vat') AND
      (booking_date IS DISTINCT FROM i.delivery_date OR tax_date IS DISTINCT FROM i.delivery_date OR currency<>'EUR' OR status<>'posted'))
  ) THEN RAISE EXCEPTION 'pending_tax_journal_period_mismatch' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER invoice_pending_tax_relations AFTER INSERT OR UPDATE ON invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_relations_guard();
CREATE CONSTRAINT TRIGGER invoice_pending_tax_items AFTER INSERT OR UPDATE OR DELETE ON invoice_items DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_relations_guard();
CREATE CONSTRAINT TRIGGER invoice_pending_tax_payments AFTER INSERT ON invoice_payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_relations_guard();
CREATE CONSTRAINT TRIGGER invoice_pending_tax_journal AFTER INSERT OR UPDATE ON bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_relations_guard();

CREATE TABLE invoice_pending_tax_attempts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  recipient text NOT NULL CHECK (length(recipient) BETWEEN 3 AND 254 AND recipient !~ '[[:cntrl:][:space:]]' AND recipient ~ '^[^@]+@[^@]+\.[^@]+$'),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 3 AND 320 AND created_by ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(started_at)),
  UNIQUE (tenant_id,idempotency_key),
  UNIQUE (tenant_id,invoice_id,id),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES invoices(tenant_id,id)
);
CREATE TABLE invoice_pending_tax_outcomes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('provider_accepted','failed','unknown')),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 3 AND 320 AND created_by ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  finished_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(finished_at)),
  UNIQUE (tenant_id,attempt_id),
  FOREIGN KEY (tenant_id,invoice_id,attempt_id) REFERENCES invoice_pending_tax_attempts(tenant_id,invoice_id,id)
);
CREATE FUNCTION invoice_pending_tax_delivery_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i invoices%ROWTYPE; started timestamptz; restoring boolean;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'pending_tax_delivery_immutable' USING ERRCODE='23514'; END IF;
  -- An advisory lock cannot refresh a REPEATABLE READ snapshot after waiting.
  IF current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'pending_tax_send_requires_read_committed' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('pending-tax-send:' || NEW.tenant_id::text || ':' || NEW.invoice_id::text,0));
  restoring := journal_restore_allowed();
  SELECT * INTO i FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.invoice_id;
  IF NOT FOUND OR i.pending_tax IS NULL OR i.status NOT IN ('final','sent','partial','paid','overdue') OR
     i.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(i.finalized_pdf_b64,'base64')),'hex') THEN
    RAISE EXCEPTION 'pending_tax_unsupported_original' USING ERRCODE='23514'; END IF;
  IF NOT restoring AND (NEW.created_by IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') OR NOT booking_evidence_owner(NEW.tenant_id,NEW.created_by)) THEN
    RAISE EXCEPTION 'pending_tax_owner_required' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='invoice_pending_tax_attempts' THEN
    IF EXISTS(SELECT 1 FROM invoice_pending_tax_attempts a LEFT JOIN invoice_pending_tax_outcomes o ON o.tenant_id=a.tenant_id AND o.attempt_id=a.id
      WHERE a.tenant_id=NEW.tenant_id AND a.invoice_id=NEW.invoice_id AND (o.status IS NULL OR o.status<>'failed')) THEN
      RAISE EXCEPTION 'pending_tax_send_blocked' USING ERRCODE='23514'; END IF;
    IF NOT restoring THEN NEW.started_at := clock_timestamp(); END IF;
    IF (NEW.started_at AT TIME ZONE 'Europe/Berlin')::date NOT BETWEEN DATE '2026-01-01' AND DATE '2026-12-31' OR
       NEW.started_at<(i.pending_tax->>'accepted_at')::timestamptz OR
       EXISTS(SELECT 1 FROM invoice_pending_tax_outcomes WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id AND finished_at>NEW.started_at) THEN
      RAISE EXCEPTION 'pending_tax_invalid_attempt_date' USING ERRCODE='23514'; END IF;
  ELSE
    SELECT started_at INTO started FROM invoice_pending_tax_attempts WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id AND id=NEW.attempt_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'pending_tax_attempt_missing' USING ERRCODE='23514'; END IF;
    IF NOT restoring THEN NEW.finished_at := clock_timestamp(); END IF;
    IF NEW.finished_at<started THEN RAISE EXCEPTION 'pending_tax_invalid_outcome_date' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pending_tax_attempt_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_pending_tax_attempts FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_delivery_guard();
CREATE TRIGGER pending_tax_attempt_no_truncate BEFORE TRUNCATE ON invoice_pending_tax_attempts FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER pending_tax_attempt_audit AFTER INSERT ON invoice_pending_tax_attempts FOR EACH ROW EXECUTE FUNCTION journal_row_audit('invoice_pending_tax_attempt');
CREATE TRIGGER pending_tax_outcome_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_pending_tax_outcomes FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_delivery_guard();
CREATE TRIGGER pending_tax_outcome_no_truncate BEFORE TRUNCATE ON invoice_pending_tax_outcomes FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER pending_tax_outcome_audit AFTER INSERT ON invoice_pending_tax_outcomes FOR EACH ROW EXECUTE FUNCTION journal_row_audit('invoice_pending_tax_outcome');
DO $$ DECLARE routine record; BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname IN ('invoice_pending_tax_guard','invoice_pending_tax_item_guard','invoice_pending_tax_relations_guard','invoice_pending_tax_delivery_guard')
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END $$;
