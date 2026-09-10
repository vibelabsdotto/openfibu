-- Preserve existing account identities, names and classifications. Only extend
-- tenants with an existing SKR04 chart. Empty databases still get the FULL JSON seed.
INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name,is_default,show_in_menu,created_at,updated_at)
SELECT gen_random_uuid(),t.tenant_id,'04',v.number,v.name,true,true,now(),now()
FROM (SELECT DISTINCT tenant_id FROM chart_of_accounts WHERE framework='04') t
CROSS JOIN (VALUES
  ('10000','Debitoren'),
  ('4400','Erlöse 19% USt'),
  ('3272','Erhaltene Anzahlungen 19% USt'),
  ('3806','Umsatzsteuer 19%'),
  ('1300','Sonstige Vermögensgegenstände'),
  ('3500','Sonstige Verbindlichkeiten')
) AS v(number,name)
WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts c WHERE c.tenant_id=t.tenant_id AND c.framework='04' AND c.number=v.number)
ON CONFLICT (tenant_id,framework,number) DO NOTHING;

-- Historical replay changes actor/time admission only. All document, period,
-- money, state, source, chronology and deferred journal checks stay enabled.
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
  IF NOT restoring THEN NEW.created_at := clock_timestamp(); END IF;
  RETURN NEW;
END;
$$;

-- Pin all new invoker-rights guards to their actual installation schema.
-- Explicit pg_temp last prevents shadowing of source history or auth tables.
DO $$
DECLARE routine record;
BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND
      (p.proname LIKE 'monthly_service_%' OR p.proname IN ('invoice_payment_terms_valid','invoice_required_fields_guard'))
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema());
  END LOOP;
END;
$$;
