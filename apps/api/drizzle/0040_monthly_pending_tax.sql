-- Additive integration. Legacy single-period guards stay intact; only real
-- monthly registrations use the combined branch. No historical rewrites.
CREATE OR REPLACE FUNCTION invoice_pending_tax_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p jsonb; k text; s jsonb; application date; first_day date; last_day date; deadline date; accepted timestamptz;
  actual timestamptz := clock_timestamp(); today date := (actual AT TIME ZONE 'Europe/Berlin')::date;
  initial boolean; combined boolean; allowed text[]; dates text[]; strings text[];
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
  combined := p->>'service_scope' IS NOT DISTINCT FROM 'monthly_services';
  allowed := ARRAY['application_date','tax_office','application_reference','application_confirmed','incomplete_invoice_confirmed',
    'idempotency_key','accepted_at','accepted_by','completion_due_date'];
  strings := ARRAY['application_date','tax_office','application_reference','idempotency_key','accepted_at','accepted_by','completion_due_date'];
  dates := ARRAY['application_date','completion_due_date'];
  IF combined THEN
    allowed := allowed || ARRAY['service_scope']; strings := strings || ARRAY['service_scope'];
  ELSE
    allowed := allowed || ARRAY['service_period_start','service_period_end','completed_single_period_confirmed'];
    strings := strings || ARRAY['service_period_start','service_period_end'];
    dates := dates || ARRAY['service_period_start','service_period_end'];
  END IF;
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& allowed OR p-allowed <> '{}'::jsonb THEN
    RAISE EXCEPTION 'pending_tax_invalid_metadata' USING ERRCODE='23514'; END IF;
  FOREACH k IN ARRAY strings LOOP
    IF jsonb_typeof(p->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'pending_tax_invalid_metadata' USING ERRCODE='23514'; END IF;
  END LOOP;
  IF p->'application_confirmed' IS DISTINCT FROM 'true'::jsonb OR p->'incomplete_invoice_confirmed' IS DISTINCT FROM 'true'::jsonb OR
     (NOT combined AND p->'completed_single_period_confirmed' IS DISTINCT FROM 'true'::jsonb) OR
     length(p->>'tax_office') NOT BETWEEN 3 AND 200 OR length(p->>'application_reference') NOT BETWEEN 3 AND 500 OR
     p->>'tax_office' !~ '[^[:space:]]' OR p->>'application_reference' !~ '[^[:space:]]' OR
     length(p->>'accepted_by') NOT BETWEEN 3 AND 320 OR p->>'accepted_by' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR
     p->>'idempotency_key' !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'pending_tax_invalid_metadata' USING ERRCODE='23514'; END IF;
  FOREACH k IN ARRAY dates LOOP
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
  IF NOT combined THEN
    first_day := (p->>'service_period_start')::date;
    last_day := (p->>'service_period_end')::date;
    deadline := (last_day + interval '6 months')::date;
    IF first_day NOT BETWEEN DATE '2025-01-01' AND DATE '2026-12-31' OR first_day>last_day OR
      date_trunc('month',first_day)<>date_trunc('month',last_day) OR last_day>NEW.issue_date OR
      NEW.delivery_date IS DISTINCT FROM last_day OR (p->>'completion_due_date')::date<>deadline THEN
      RAISE EXCEPTION 'pending_tax_invalid_period' USING ERRCODE='23514'; END IF;
  ELSE
    -- Restore inserts parents before items. Deferred relations recompute this
    -- immutable control date from every archived original item at COMMIT.
    deadline := (p->>'completion_due_date')::date;
    IF NEW.seller_snapshot->>'tax_method' IS DISTINCT FROM 'soll' OR
      (NEW.delivery_date IS NOT NULL AND NEW.delivery_date>NEW.issue_date) THEN
      RAISE EXCEPTION 'pending_tax_invalid_period' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.issue_date IS NULL OR NEW.issue_date NOT BETWEEN DATE '2026-01-01' AND DATE '2026-12-31' OR
    application>NEW.issue_date OR NEW.issue_date>deadline OR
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

CREATE OR REPLACE FUNCTION monthly_service_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d documents%ROWTYPE; c invoice_service_contracts%ROWTYPE; prev invoice_service_events%ROWTYPE; i invoices%ROWTYPE; event_day date; account_id text; item jsonb; cumulative_net numeric:=0; cumulative_tax bigint:=0; expected_tax bigint; restoring boolean; source_entity text;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'monthly_service_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  restoring := journal_restore_allowed();
  IF restoring THEN
    -- Auth tables are deliberately absent from a tenant backup. Only the
    -- original full-row insertion audit authorizes historical actor/time replay.
    -- A restore observation cannot bootstrap another historical row.
    source_entity := CASE TG_TABLE_NAME WHEN 'invoice_service_contracts' THEN 'monthly_service_contract' ELSE 'monthly_service_event' END;
    IF NOT isfinite(NEW.created_at) OR NOT EXISTS (
      SELECT 1 FROM audit_events a WHERE a.tenant_id=NEW.tenant_id
        AND a.entity=source_entity AND a.entity_id=NEW.id
        AND a.action=source_entity||'.db.insert' AND a.actor=NEW.created_by
        AND a.before IS NULL AND a.after=to_jsonb(NEW)
        AND a.occurred_at>=NEW.created_at
    ) THEN RAISE EXCEPTION 'monthly_restore_history_required' USING ERRCODE='23514'; END IF;
  ELSIF NOT booking_evidence_owner(NEW.tenant_id,NEW.created_by) OR NEW.created_by IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') THEN
    RAISE EXCEPTION 'monthly_owner_required' USING ERRCODE='23514';
  END IF;
  SELECT * INTO d FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id FOR SHARE;
  IF NOT FOUND OR d.quarantined OR d.path='' OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'
    OR d.content_sha256 IS DISTINCT FROM NEW.document_sha256 OR d.bytes<>octet_length(decode(NEW.content_base64,'base64')) THEN
    RAISE EXCEPTION 'monthly_evidence_invalid' USING ERRCODE='23514'; END IF;
  SELECT * INTO i FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.invoice_id FOR UPDATE;
  IF NOT FOUND OR i.document_type<>'invoice' OR i.status IN ('draft','cancelled') OR i.pdf_sha256 IS NULL THEN
    RAISE EXCEPTION 'monthly_finalized_invoice_required' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='invoice_service_contracts' THEN
    event_day := i.issue_date;
    IF NEW.initial_state->'source'->>'invoice_id' IS DISTINCT FROM i.id::text OR NEW.initial_state->'source'->>'tax_method' IS DISTINCT FROM 'soll'
      OR NEW.initial_state->'source'->>'currency' IS DISTINCT FROM 'EUR' OR NEW.initial_state->'source'->>'issue_date' IS DISTINCT FROM i.issue_date::text
      OR NEW.initial_state->'source'->>'domestic_monthly_service_confirmed' IS DISTINCT FROM 'true'
      OR NEW.initial_state->'source'->>'separately_agreed_periods_confirmed' IS DISTINCT FROM 'true'
      OR (i.pending_tax IS NOT NULL AND i.pending_tax->>'service_scope' IS DISTINCT FROM 'monthly_services') OR EXISTS(SELECT 1 FROM bookings WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id) THEN
      RAISE EXCEPTION 'monthly_contract_invalid' USING ERRCODE='23514'; END IF;
    IF jsonb_array_length(NEW.initial_state->'items') IS DISTINCT FROM (SELECT count(*)::int FROM invoice_items WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id)
       OR jsonb_array_length(NEW.initial_state->'items')=0 THEN RAISE EXCEPTION 'monthly_items_invalid' USING ERRCODE='23514'; END IF;
    IF NEW.initial_state->'receipts' IS DISTINCT FROM '[]'::jsonb OR
      (SELECT array_agg(x->>'id') FROM jsonb_array_elements(NEW.initial_state->'items') x) IS DISTINCT FROM
      (SELECT array_agg(id::text ORDER BY position,id) FROM invoice_items WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id) THEN
      RAISE EXCEPTION 'monthly_items_invalid' USING ERRCODE='23514'; END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(NEW.initial_state->'items') LOOP
      cumulative_net:=cumulative_net+(item->>'net')::numeric;
      expected_tax:=(round(cumulative_net*19/10000)*100)::bigint-cumulative_tax;
      cumulative_tax:=cumulative_tax+expected_tax;
      IF (item->>'net')::numeric IS DISTINCT FROM round((item->>'net_price')::numeric*(item->>'quantity')::numeric/100)*100
        OR (item->>'tax')::bigint IS DISTINCT FROM expected_tax OR (item->>'last_date') IS NOT NULL
        OR (item->>'gross')::numeric>9007199254740991 OR cumulative_net+cumulative_tax>9007199254740991 THEN
        RAISE EXCEPTION 'monthly_item_money_invalid' USING ERRCODE='23514'; END IF;
      IF NOT EXISTS(SELECT 1 FROM invoice_items it WHERE it.tenant_id=NEW.tenant_id AND it.invoice_id=NEW.invoice_id AND it.id::text=item->>'id'
        AND it.service_period_start::text=item->>'service_period_start' AND it.service_period_end::text=item->>'service_period_end'
        AND it.service_period_start<=it.service_period_end AND to_char(it.service_period_start,'YYYY-MM')=to_char(it.service_period_end,'YYYY-MM') AND it.tax_rate=19
        AND it.quantity=(item->>'quantity')::numeric AND it.net_price=(item->>'net_price')::bigint)
        OR item->>'completed' IS DISTINCT FROM 'false' OR item->>'cancelled' IS DISTINCT FROM 'false'
        OR (item->>'received')::bigint IS DISTINCT FROM 0 OR (item->>'received_tax')::bigint IS DISTINCT FROM 0
        OR (item->>'net')::bigint<=0 OR (item->>'net')::bigint % 100<>0 OR (item->>'tax')::bigint % 100<>0
        OR (item->>'gross')::bigint IS DISTINCT FROM (item->>'net')::bigint+(item->>'tax')::bigint THEN
        RAISE EXCEPTION 'monthly_item_invalid' USING ERRCODE='23514'; END IF;
    END LOOP;
    IF (SELECT sum((x->>'net')::bigint) FROM jsonb_array_elements(NEW.initial_state->'items') x) IS DISTINCT FROM i.net_total::numeric
      OR (SELECT sum((x->>'tax')::bigint) FROM jsonb_array_elements(NEW.initial_state->'items') x) IS DISTINCT FROM i.tax_total::numeric THEN
      RAISE EXCEPTION 'monthly_totals_invalid' USING ERRCODE='23514'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(NEW.account_ids))<>6 THEN RAISE EXCEPTION 'monthly_account_invalid' USING ERRCODE='23514'; END IF;
    FOR account_id IN SELECT key FROM jsonb_each_text('{"receivable":"10000","revenue":"4400","advances":"3272","vat":"3806","vat_pending":"1300","refund_liability":"3500"}'::jsonb) LOOP
      IF NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=(NEW.account_ids->>account_id)::uuid AND framework='04'
        AND number=('{"receivable":"10000","revenue":"4400","advances":"3272","vat":"3806","vat_pending":"1300","refund_liability":"3500"}'::jsonb)->>account_id) THEN
        RAISE EXCEPTION 'monthly_account_invalid' USING ERRCODE='23514'; END IF;
    END LOOP;
  ELSE
    event_day := (NEW.command->>'date')::date;
    SELECT * INTO c FROM invoice_service_contracts WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id;
    SELECT * INTO prev FROM invoice_service_events WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id ORDER BY version DESC LIMIT 1;
    IF NEW.version<>COALESCE(prev.version,0)+1 OR NEW.previous_event_id IS DISTINCT FROM prev.id
      OR NEW.command->>'event_id' IS DISTINCT FROM NEW.id::text
      OR NEW.state->'source' IS DISTINCT FROM c.initial_state->'source' THEN
      RAISE EXCEPTION 'monthly_event_order_invalid' USING ERRCODE='23514'; END IF;
    IF NEW.command->>'type'='complete' AND NEW.command->>'completed_confirmed' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'monthly_completion_confirmation_required' USING ERRCODE='23514'; END IF;
    IF NEW.command->>'type'='cancel' AND NEW.command->>'nonperformance_confirmed' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'monthly_nonperformance_confirmation_required' USING ERRCODE='23514'; END IF;
  END IF;
  IF event_day IS NULL OR event_day>(clock_timestamp() at time zone 'Europe/Berlin')::date THEN RAISE EXCEPTION 'monthly_future_event' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM accounting_periods WHERE tenant_id=NEW.tenant_id AND locked AND period=to_char(event_day,'YYYY-MM')) THEN
    RAISE EXCEPTION 'period_locked' USING ERRCODE='23514'; END IF;
  IF NOT restoring THEN NEW.created_at := clock_timestamp(); END IF;
  RETURN NEW;
END;
$$;


CREATE OR REPLACE FUNCTION invoice_pending_tax_relations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i invoices%ROWTYPE; target uuid; tid uuid;
BEGIN
  tid := COALESCE(NEW.tenant_id,OLD.tenant_id);
  IF TG_TABLE_NAME='invoices' THEN target := NEW.id;
  ELSE target := COALESCE(NEW.invoice_id,OLD.invoice_id); END IF;
  SELECT * INTO i FROM invoices WHERE tenant_id=tid AND id=target;
  IF NOT FOUND OR i.pending_tax IS NULL THEN RETURN NULL; END IF;
  IF i.pending_tax->>'service_scope'='monthly_services' THEN
    IF i.status='draft' OR NOT EXISTS(SELECT 1 FROM invoice_service_contracts WHERE tenant_id=tid AND invoice_id=target) THEN
      RAISE EXCEPTION 'pending_tax_monthly_contract_required' USING ERRCODE='23514'; END IF;
    IF NOT EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=tid AND invoice_id=target) OR
      EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=tid AND invoice_id=target AND
        (tax_rate IS DISTINCT FROM 19 OR service_period_start IS NULL OR service_period_end IS NULL OR
         service_period_start<DATE '2025-01-01' OR service_period_end>DATE '2026-12-31' OR service_period_start>service_period_end OR
         date_trunc('month',service_period_start)<>date_trunc('month',service_period_end))) OR
      (i.pending_tax->>'completion_due_date')::date IS DISTINCT FROM
        (SELECT min((service_period_end+interval '6 months')::date) FROM invoice_items WHERE tenant_id=tid AND invoice_id=target) THEN
      RAISE EXCEPTION 'pending_tax_monthly_period_invalid' USING ERRCODE='23514'; END IF;
    IF EXISTS(SELECT 1 FROM bookings WHERE tenant_id=tid AND invoice_id=target AND monthly_service_event_id IS NULL) THEN
      RAISE EXCEPTION 'pending_tax_monthly_writer_required' USING ERRCODE='23514'; END IF;
    IF (SELECT initial_state->'source'->'items' FROM invoice_service_contracts WHERE tenant_id=tid AND invoice_id=target) IS DISTINCT FROM
      (SELECT jsonb_agg(jsonb_build_object('id',id,'position',position,'description',description,'quantity',quantity::text,
        'net_price',net_price,'tax_rate',tax_rate::text,'service_period_start',service_period_start::text,'service_period_end',service_period_end::text) ORDER BY position,id)
        FROM invoice_items WHERE tenant_id=tid AND invoice_id=target) THEN
      RAISE EXCEPTION 'pending_tax_monthly_original_mismatch' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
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

CREATE CONSTRAINT TRIGGER pending_monthly_contract_relations AFTER INSERT ON invoice_service_contracts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_relations_guard();
CREATE CONSTRAINT TRIGGER pending_monthly_event_relations AFTER INSERT ON invoice_service_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_pending_tax_relations_guard();
DO $$ DECLARE routine record; BEGIN
  FOR routine IN SELECT p.oid::regprocedure identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname IN ('invoice_pending_tax_guard','invoice_pending_tax_relations_guard','monthly_service_write_guard')
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END $$;
