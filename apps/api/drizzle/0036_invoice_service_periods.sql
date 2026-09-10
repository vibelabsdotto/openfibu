-- Additive monthly-service subledger. No inferred dates and no legacy backfill.
ALTER TABLE invoice_items ADD COLUMN service_period_start date;
ALTER TABLE invoice_items ADD COLUMN service_period_end date;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_item_service_period_pair CHECK (
  (service_period_start IS NULL AND service_period_end IS NULL) OR
  (service_period_start IS NOT NULL AND service_period_end IS NOT NULL AND service_period_start<=service_period_end));

CREATE TABLE invoice_service_contracts (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  initial_state jsonb NOT NULL CHECK(jsonb_typeof(initial_state)='object'),
  account_ids jsonb NOT NULL CHECK(jsonb_typeof(account_ids)='object'),
  document_id uuid NOT NULL,
  document_sha256 text NOT NULL CHECK(document_sha256 ~ '^[a-f0-9]{64}$'),
  content_base64 text NOT NULL,
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 4000),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,invoice_id), UNIQUE(tenant_id,idempotency_key),
  FOREIGN KEY(tenant_id,invoice_id) REFERENCES invoices(tenant_id,id),
  FOREIGN KEY(tenant_id,document_id) REFERENCES documents(tenant_id,id),
  CHECK(document_sha256=encode(sha256(decode(content_base64,'base64')),'hex'))
);
CREATE TABLE invoice_service_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  version integer NOT NULL CHECK(version>0),
  previous_event_id uuid,
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  command jsonb NOT NULL CHECK(jsonb_typeof(command)='object' AND command->>'type' IN ('receipt','complete','cancel','refund')),
  state jsonb NOT NULL CHECK(jsonb_typeof(state)='object'),
  pairs jsonb NOT NULL CHECK(jsonb_typeof(pairs)='array'),
  tax_facts jsonb NOT NULL CHECK(jsonb_typeof(tax_facts)='array'),
  postings jsonb NOT NULL CHECK(jsonb_typeof(postings)='array'),
  source_bank_id uuid,
  invoice_payment_id uuid,
  document_id uuid NOT NULL,
  document_sha256 text NOT NULL CHECK(document_sha256 ~ '^[a-f0-9]{64}$'),
  content_base64 text NOT NULL,
  reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 4000),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,invoice_id,version), UNIQUE(tenant_id,idempotency_key),
  UNIQUE(tenant_id,source_bank_id), UNIQUE(tenant_id,invoice_payment_id),
  FOREIGN KEY(tenant_id,invoice_id) REFERENCES invoice_service_contracts(tenant_id,invoice_id),
  FOREIGN KEY(tenant_id,previous_event_id) REFERENCES invoice_service_events(tenant_id,id),
  FOREIGN KEY(tenant_id,source_bank_id) REFERENCES bookings(tenant_id,id),
  FOREIGN KEY(tenant_id,invoice_payment_id) REFERENCES invoice_payments(tenant_id,id),
  FOREIGN KEY(tenant_id,document_id) REFERENCES documents(tenant_id,id),
  CHECK((command->>'type'='receipt')=(invoice_payment_id IS NOT NULL)),
  CHECK((command->>'type' IN ('receipt','refund'))=(source_bank_id IS NOT NULL)),
  CHECK(document_sha256=encode(sha256(decode(content_base64,'base64')),'hex')),
  CHECK(jsonb_array_length(pairs)=jsonb_array_length(postings))
);
ALTER TABLE bookings ADD COLUMN monthly_service_event_id uuid;
ALTER TABLE bookings ADD CONSTRAINT monthly_service_event_fk FOREIGN KEY(tenant_id,monthly_service_event_id) REFERENCES invoice_service_events(tenant_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX bookings_monthly_service_idx ON bookings(tenant_id,monthly_service_event_id) WHERE monthly_service_event_id IS NOT NULL;

CREATE FUNCTION monthly_service_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d documents%ROWTYPE; c invoice_service_contracts%ROWTYPE; prev invoice_service_events%ROWTYPE; i invoices%ROWTYPE; event_day date; account_id text; item jsonb; cumulative_net numeric:=0; cumulative_tax bigint:=0; expected_tax bigint;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'monthly_service_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF NOT booking_evidence_owner(NEW.tenant_id,NEW.created_by) OR NEW.created_by IS DISTINCT FROM NULLIF(current_setting('vibe.actor',true),'') THEN
    RAISE EXCEPTION 'monthly_owner_required' USING ERRCODE='23514'; END IF;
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
      OR i.pending_tax IS NOT NULL OR EXISTS(SELECT 1 FROM bookings WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id) THEN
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
  NEW.created_at := clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER monthly_contract_write BEFORE INSERT OR UPDATE OR DELETE ON invoice_service_contracts FOR EACH ROW EXECUTE FUNCTION monthly_service_write_guard();
CREATE TRIGGER monthly_event_write BEFORE INSERT OR UPDATE OR DELETE ON invoice_service_events FOR EACH ROW EXECUTE FUNCTION monthly_service_write_guard();
CREATE TRIGGER monthly_contract_no_truncate BEFORE TRUNCATE ON invoice_service_contracts FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER monthly_event_no_truncate BEFORE TRUNCATE ON invoice_service_events FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER monthly_contract_audit AFTER INSERT ON invoice_service_contracts FOR EACH ROW EXECUTE FUNCTION journal_row_audit('monthly_service_contract');
CREATE TRIGGER monthly_event_audit AFTER INSERT ON invoice_service_events FOR EACH ROW EXECUTE FUNCTION journal_row_audit('monthly_service_event');

-- Every persisted event must have precisely its real dated pairs at COMMIT.
-- This also rejects an extra journal row added after the event was committed.
CREATE FUNCTION monthly_service_journal_complete() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e invoice_service_events%ROWTYPE; p jsonb; b bookings%ROWTYPE; c invoice_service_contracts%ROWTYPE; receipt invoice_payments%ROWTYPE; bank bookings%ROWTYPE; total numeric;
BEGIN
  IF TG_TABLE_NAME='invoice_service_events' THEN
    SELECT * INTO e FROM invoice_service_events WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
  ELSE
    IF NEW.monthly_service_event_id IS NULL THEN
      IF NEW.posting_kind LIKE 'monthly-service-%' OR EXISTS(SELECT 1 FROM invoice_service_contracts WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id) THEN
        RAISE EXCEPTION 'monthly_event_source_required' USING ERRCODE='23514'; END IF;
      RETURN NULL;
    END IF;
    SELECT * INTO e FROM invoice_service_events WHERE tenant_id=NEW.tenant_id AND id=NEW.monthly_service_event_id;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'monthly_event_source_required' USING ERRCODE='23514'; END IF;
  SELECT * INTO c FROM invoice_service_contracts WHERE tenant_id=e.tenant_id AND invoice_id=e.invoice_id;
  IF (SELECT count(*) FROM bookings WHERE tenant_id=e.tenant_id AND monthly_service_event_id=e.id)<>jsonb_array_length(e.postings)
    OR (SELECT jsonb_agg(x-ARRAY['id','debit_id','credit_id']) FROM jsonb_array_elements(e.postings) x) IS DISTINCT FROM (CASE WHEN jsonb_array_length(e.pairs)=0 THEN NULL ELSE e.pairs END) THEN
    RAISE EXCEPTION 'monthly_journal_incomplete' USING ERRCODE='23514'; END IF;
  FOR p IN SELECT value FROM jsonb_array_elements(e.postings) LOOP
    SELECT * INTO b FROM bookings WHERE tenant_id=e.tenant_id AND id=(p->>'id')::uuid;
    IF NOT FOUND OR b.monthly_service_event_id IS DISTINCT FROM e.id OR b.invoice_id IS DISTINCT FROM e.invoice_id
      OR b.status<>'posted' OR b.type<>'entry' OR b.currency<>'EUR' OR b.reversal_of IS NOT NULL
      OR b.amount IS DISTINCT FROM (p->>'amount')::bigint OR b.amount<=0 OR b.amount%100<>0
      OR b.booking_date IS DISTINCT FROM (e.command->>'date')::date OR b.tax_date IS DISTINCT FROM b.booking_date
      OR b.coa_id IS DISTINCT FROM (p->>'debit_id')::uuid OR b.counter_coa_id IS DISTINCT FROM (p->>'credit_id')::uuid
      OR b.tax_amount<>0 OR b.tax_rate<>0 OR b.tax_category<>'payment' OR b.posting_kind IS DISTINCT FROM 'monthly-service-'||(e.command->>'type')
      OR (p->>'debit'<>'bank' AND p->>'debit_id' IS DISTINCT FROM c.account_ids->>(p->>'debit'))
      OR (p->>'credit'<>'bank' AND p->>'credit_id' IS DISTINCT FROM c.account_ids->>(p->>'credit')) THEN
      RAISE EXCEPTION 'monthly_journal_mismatch' USING ERRCODE='23514'; END IF;
  END LOOP;
  IF e.source_bank_id IS NOT NULL THEN
    SELECT * INTO bank FROM bookings WHERE tenant_id=e.tenant_id AND id=e.source_bank_id;
    SELECT sum(CASE WHEN leg->>'debit'='bank' THEN (leg->>'amount')::numeric WHEN leg->>'credit'='bank' THEN -(leg->>'amount')::numeric ELSE 0 END) INTO total FROM jsonb_array_elements(e.postings) leg;
    IF bank.type IS DISTINCT FROM 'bank' OR bank.currency<>'EUR' OR bank.booking_date IS DISTINCT FROM (e.command->>'date')::date
      OR bank.amount::numeric IS DISTINCT FROM total OR (SELECT count(*) FROM bookings WHERE tenant_id=e.tenant_id AND parent_booking_id=e.source_bank_id)<>(SELECT count(*) FROM jsonb_array_elements(e.postings) leg WHERE leg->>'debit'='bank' OR leg->>'credit'='bank')
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) leg WHERE (leg->>'debit'='bank' OR leg->>'credit'='bank') AND CASE WHEN leg->>'debit'='bank' THEN leg->>'debit_id' ELSE leg->>'credit_id' END IS DISTINCT FROM bank.coa_id::text) THEN
      RAISE EXCEPTION 'monthly_bank_mismatch' USING ERRCODE='23514'; END IF;
    IF e.command->>'type'='receipt' THEN
      SELECT * INTO receipt FROM invoice_payments WHERE tenant_id=e.tenant_id AND id=e.invoice_payment_id;
      IF NOT FOUND OR receipt.booking_id IS DISTINCT FROM bank.id OR receipt.invoice_id IS DISTINCT FROM e.invoice_id OR receipt.paid_at IS DISTINCT FROM bank.booking_date OR receipt.amount IS DISTINCT FROM bank.amount THEN
        RAISE EXCEPTION 'monthly_payment_mismatch' USING ERRCODE='23514'; END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER monthly_journal_event_complete AFTER INSERT ON invoice_service_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION monthly_service_journal_complete();
CREATE CONSTRAINT TRIGGER monthly_journal_booking_complete AFTER INSERT ON bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION monthly_service_journal_complete();

CREATE FUNCTION monthly_service_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF TG_TABLE_NAME='documents' AND (
    EXISTS(SELECT 1 FROM invoice_service_contracts WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) OR
    EXISTS(SELECT 1 FROM invoice_service_events WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id)) THEN
    IF TG_OP='DELETE' OR (to_jsonb(OLD)-'updated_at') IS DISTINCT FROM (to_jsonb(NEW)-'updated_at') THEN
      RAISE EXCEPTION 'monthly_evidence_immutable' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='bookings' THEN
    IF EXISTS(SELECT 1 FROM invoice_service_events WHERE tenant_id=OLD.tenant_id AND (source_bank_id=OLD.id OR id=OLD.monthly_service_event_id)) THEN
      RAISE EXCEPTION 'monthly_booking_immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monthly_evidence_freeze BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION monthly_service_source_guard();
CREATE TRIGGER monthly_bank_freeze BEFORE UPDATE OR DELETE ON bookings FOR EACH ROW EXECUTE FUNCTION monthly_service_source_guard();

CREATE FUNCTION monthly_service_bank_claim_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE e invoice_service_events%ROWTYPE;
BEGIN
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT * INTO e FROM invoice_service_events WHERE tenant_id=NEW.tenant_id AND source_bank_id=NEW.parent_booking_id;
  IF FOUND AND (NEW.monthly_service_event_id IS DISTINCT FROM e.id OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) p WHERE p->>'id'=NEW.id::text)) THEN
    RAISE EXCEPTION 'monthly_bank_already_allocated' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monthly_bank_claim BEFORE INSERT OR UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION monthly_service_bank_claim_guard();
CREATE FUNCTION monthly_service_bank_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS(SELECT 1 FROM invoice_service_events WHERE tenant_id=OLD.tenant_id AND source_bank_id=OLD.booking_id) THEN
    RAISE EXCEPTION 'monthly_bank_evidence_immutable' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monthly_bank_link_freeze BEFORE UPDATE OR DELETE ON booking_documents FOR EACH ROW EXECUTE FUNCTION monthly_service_bank_link_guard();

-- Independent SQL reconstruction prevents coherent-looking but financially
-- false event/state/pair payloads. Numeric arithmetic avoids float overflow.
CREATE FUNCTION monthly_service_ratio(a bigint,n bigint,d bigint) RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT (round(a::numeric*n::numeric/d::numeric/100)*100)::bigint
$$;
CREATE FUNCTION monthly_service_pair(item text,day text,debit text,credit text,amount bigint) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN amount=0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('item_id',item,'date',day,'debit',debit,'credit',credit,'amount',amount)) END
$$;
CREATE FUNCTION monthly_service_transition_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s jsonb; i jsonb; r jsonb; a jsonb; allocations jsonb; pairs jsonb:='[]'; facts jsonb:='[]'; idx int; ridx int;
  gross bigint; net bigint; tax bigint; received bigint; received_tax bigint; delta_tax bigint; advance_net bigint; refunded bigint; refunded_tax bigint;
  item_id text; event_day text; kind text; basis bigint; tax_delta bigint; why text;
BEGIN
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT state INTO s FROM invoice_service_events WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN SELECT initial_state INTO s FROM invoice_service_contracts WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id; END IF;
  IF s IS NULL THEN RAISE EXCEPTION 'monthly_contract_required' USING ERRCODE='23514'; END IF;
  kind:=NEW.command->>'type'; event_day:=NEW.command->>'date';
  IF event_day IS NULL OR event_day !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' OR event_day::date::text<>event_day THEN
    RAISE EXCEPTION 'monthly_date_invalid' USING ERRCODE='23514'; END IF;
  allocations:=CASE WHEN kind='receipt' THEN NEW.command->'allocations' ELSE jsonb_build_array(jsonb_build_object('item_id',NEW.command->>'item_id','gross',NEW.command->'gross')) END;
  IF jsonb_typeof(allocations) IS DISTINCT FROM 'array' OR jsonb_array_length(allocations)=0 OR
    (SELECT count(DISTINCT x->>'item_id') FROM jsonb_array_elements(allocations) x)<>jsonb_array_length(allocations) THEN
    RAISE EXCEPTION 'monthly_allocations_invalid' USING ERRCODE='23514'; END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(allocations) LOOP
    item_id:=a->>'item_id';
    SELECT value,ordinality::int-1 INTO i,idx FROM jsonb_array_elements(s->'items') WITH ORDINALITY WHERE value->>'id'=item_id;
    IF NOT FOUND OR (i->>'last_date' IS NOT NULL AND event_day<i->>'last_date') THEN RAISE EXCEPTION 'monthly_item_chronology_invalid' USING ERRCODE='23514'; END IF;
    gross:=(i->>'gross')::bigint; net:=(i->>'net')::bigint; tax:=(i->>'tax')::bigint;
    received:=(i->>'received')::bigint; received_tax:=(i->>'received_tax')::bigint;
    basis:=0; tax_delta:=0; why:=NULL;
    IF kind='receipt' THEN
      IF i->>'cancelled'<>'false' OR event_day<s->'source'->>'issue_date' OR (i->>'completed'='false' AND event_day>i->>'service_period_end')
        OR (a->>'gross')::numeric IS NULL OR (a->>'gross')::numeric<=0 OR mod((a->>'gross')::numeric,100)<>0 OR (a->>'gross')::numeric>gross-received THEN
        RAISE EXCEPTION 'monthly_receipt_invalid' USING ERRCODE='23514'; END IF;
      received:=received+(a->>'gross')::bigint;
      delta_tax:=monthly_service_ratio(received,tax,gross)-received_tax;
      IF i->>'completed'='true' THEN
        pairs:=pairs||monthly_service_pair(item_id,event_day,'bank','receivable',(a->>'gross')::bigint);
      ELSE
        pairs:=pairs||monthly_service_pair(item_id,event_day,'bank','advances',(a->>'gross')::bigint-delta_tax)||monthly_service_pair(item_id,event_day,'bank','vat',delta_tax);
        basis:=(a->>'gross')::bigint-delta_tax; tax_delta:=delta_tax; why:='advance';
      END IF;
      i:=i||jsonb_build_object('received',received,'received_tax',received_tax+delta_tax);
      s:=jsonb_set(s,'{receipts}',(s->'receipts')||jsonb_build_array(jsonb_build_object('event_id',NEW.id::text,'item_id',item_id,'date',event_day,'gross',(a->>'gross')::bigint,'tax',delta_tax,'refunded',0,'refunded_tax',0)));
    ELSIF kind='complete' THEN
      IF i->>'completed'<>'false' OR i->>'cancelled'<>'false' OR event_day IS DISTINCT FROM i->>'service_period_end' OR NEW.command->>'completed_confirmed' IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION 'monthly_completion_invalid' USING ERRCODE='23514'; END IF;
      advance_net:=received-received_tax;
      pairs:=pairs||monthly_service_pair(item_id,event_day,'advances','revenue',advance_net)||monthly_service_pair(item_id,event_day,'receivable','revenue',net-advance_net)||monthly_service_pair(item_id,event_day,'receivable','vat',tax-received_tax);
      basis:=net-advance_net; tax_delta:=tax-received_tax; why:='completion';
      i:=i||jsonb_build_object('completed',true);
    ELSIF kind='cancel' THEN
      IF i->>'completed'<>'false' OR i->>'cancelled'<>'false' OR event_day<s->'source'->>'issue_date' OR NEW.command->>'nonperformance_confirmed' IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION 'monthly_cancellation_invalid' USING ERRCODE='23514'; END IF;
      pairs:=pairs||monthly_service_pair(item_id,event_day,'advances','refund_liability',received-received_tax)||monthly_service_pair(item_id,event_day,'vat_pending','refund_liability',received_tax);
      i:=i||jsonb_build_object('cancelled',true);
    ELSIF kind='refund' THEN
      SELECT value,ordinality::int-1 INTO r,ridx FROM jsonb_array_elements(s->'receipts') WITH ORDINALITY WHERE value->>'item_id'=item_id AND value->>'event_id'=NEW.command->>'source_event_id';
      IF NOT FOUND OR i->>'cancelled'<>'true' OR (a->>'gross')::numeric IS NULL OR (a->>'gross')::numeric<=0 OR mod((a->>'gross')::numeric,100)<>0
        OR (a->>'gross')::numeric>(r->>'gross')::bigint-(r->>'refunded')::bigint THEN RAISE EXCEPTION 'monthly_refund_invalid' USING ERRCODE='23514'; END IF;
      refunded:=(r->>'refunded')::bigint+(a->>'gross')::bigint;
      refunded_tax:=monthly_service_ratio(refunded,(r->>'tax')::bigint,(r->>'gross')::bigint);
      delta_tax:=refunded_tax-(r->>'refunded_tax')::bigint;
      pairs:=pairs||monthly_service_pair(item_id,event_day,'refund_liability','bank',(a->>'gross')::bigint)||monthly_service_pair(item_id,event_day,'vat','vat_pending',delta_tax);
      basis:=-((a->>'gross')::bigint-delta_tax); tax_delta:=-delta_tax; why:='refund';
      s:=jsonb_set(s,ARRAY['receipts',ridx::text],r||jsonb_build_object('refunded',refunded,'refunded_tax',refunded_tax));
    ELSE RAISE EXCEPTION 'monthly_command_invalid' USING ERRCODE='23514'; END IF;
    IF why IS NOT NULL AND (basis<>0 OR tax_delta<>0) THEN facts:=facts||jsonb_build_array(jsonb_build_object('item_id',item_id,'date',event_day,'basis',basis,'tax',tax_delta,'reason',why)); END IF;
    s:=jsonb_set(s,ARRAY['items',idx::text],i||jsonb_build_object('last_date',event_day));
  END LOOP;
  IF s IS DISTINCT FROM NEW.state OR pairs IS DISTINCT FROM NEW.pairs OR facts IS DISTINCT FROM NEW.tax_facts THEN
    RAISE EXCEPTION 'monthly_transition_mismatch' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monthly_event_transition BEFORE INSERT ON invoice_service_events FOR EACH ROW EXECUTE FUNCTION monthly_service_transition_guard();
CREATE FUNCTION monthly_service_payment_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF EXISTS(SELECT 1 FROM invoice_service_contracts WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id)
    AND NOT EXISTS(SELECT 1 FROM invoice_service_events WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.invoice_id AND invoice_payment_id=NEW.id) THEN
    RAISE EXCEPTION 'monthly_payment_event_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER monthly_payment_complete AFTER INSERT ON invoice_payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION monthly_service_payment_complete();

CREATE FUNCTION monthly_service_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS(SELECT 1 FROM invoice_service_contracts c CROSS JOIN LATERAL jsonb_each_text(c.account_ids) a WHERE c.tenant_id=OLD.tenant_id AND a.value=OLD.id::text) THEN
    IF TG_OP='DELETE' OR ROW(NEW.id,NEW.tenant_id,NEW.framework,NEW.number) IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.framework,OLD.number) THEN
      RAISE EXCEPTION 'monthly_account_immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monthly_account_freeze BEFORE UPDATE OR DELETE ON chart_of_accounts FOR EACH ROW EXECUTE FUNCTION monthly_service_account_guard();
CREATE FUNCTION monthly_service_bank_alias_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF EXISTS(SELECT 1 FROM invoice_service_contracts c CROSS JOIN LATERAL jsonb_each_text(c.account_ids) a JOIN chart_of_accounts coa ON coa.tenant_id=c.tenant_id AND coa.id=a.value::uuid WHERE c.tenant_id=NEW.tenant_id AND coa.number=NEW.skr_account) THEN
    RAISE EXCEPTION 'monthly_role_not_bank' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER monthly_bank_alias_guard BEFORE INSERT OR UPDATE ON bank_accounts FOR EACH ROW EXECUTE FUNCTION monthly_service_bank_alias_guard();
