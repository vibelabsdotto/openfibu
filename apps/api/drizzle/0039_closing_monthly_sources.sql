-- Additive admission guard. Existing preparations remain immutable. Monthly
-- provenance includes the entire chronology, even facts outside the year and
-- events without journal rows. Keep this projection equal to reporting.ts.
CREATE FUNCTION closing_monthly_report(t uuid, y integer) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE c invoice_service_contracts%ROWTYPE; e invoice_service_events%ROWTYPE;
  invoice jsonb; related jsonb; events jsonb; state jsonb; item jsonb; fact jsonb; allocation jsonb;
  sources jsonb := '[]'; issues jsonb := '[]'; cash jsonb := '[]'; identity jsonb;
  basis numeric := 0; tax numeric := 0; gross numeric; allocated_tax numeric;
  cash_gross numeric := 0; cash_net numeric := 0; cash_tax numeric := 0;
  first_day text := make_date(y,1,1)::text; last_day text := make_date(y,12,31)::text;
  original_valid boolean;
BEGIN
  FOR c IN SELECT * FROM invoice_service_contracts WHERE tenant_id=t ORDER BY invoice_id LOOP
    SELECT jsonb_build_object(
      'id',i.id,'number',i.number,'issue_date',i.issue_date,'delivery_date',i.delivery_date,
      'due_date',i.due_date,'payment_terms',i.payment_terms,'seller_snapshot',i.seller_snapshot,
      'buyer_snapshot',i.buyer_snapshot,'net_total',i.net_total::text,'tax_total',i.tax_total::text,
      'gross_total',i.gross_total::text,'document_type',i.document_type,'invoice_format',i.invoice_format,
      'pdf_business_case',i.pdf_business_case,'pdf_recipient_consent',i.pdf_recipient_consent,
      'finalized_pdf_b64',i.finalized_pdf_b64,'pdf_sha256',i.pdf_sha256,
      'finalized_xml',i.finalized_xml,'xml_sha256',i.xml_sha256)
    INTO invoice FROM invoices i WHERE i.tenant_id=t AND i.id=c.invoice_id;
    events := '[]'; state := c.initial_state;
    FOR e IN SELECT * FROM invoice_service_events WHERE tenant_id=t AND invoice_id=c.invoice_id ORDER BY version LOOP
      -- Drizzle raw queries return PostgreSQL timestamp text, not JSON's ISO T.
      events := events || jsonb_build_array(to_jsonb(e)||jsonb_build_object('created_at',e.created_at::text));
      state := e.state;
      FOR fact IN SELECT value FROM jsonb_array_elements(e.tax_facts) LOOP
        IF fact->>'date' BETWEEN first_day AND last_day THEN
          basis := basis+(fact->>'basis')::numeric; tax := tax+(fact->>'tax')::numeric;
        END IF;
      END LOOP;
      IF e.command->>'date' BETWEEN first_day AND last_day THEN
        IF e.command->>'type'='receipt' THEN
          FOR allocation IN SELECT value FROM jsonb_array_elements(e.state->'receipts') WHERE value->>'event_id'=e.id::text LOOP
            gross := (allocation->>'gross')::numeric; allocated_tax := (allocation->>'tax')::numeric;
            cash := cash || jsonb_build_array(jsonb_build_object(
              'invoice_id',c.invoice_id,'event_id',e.id,'source_event_id',e.id,'source_bank_id',e.source_bank_id,
              'invoice_payment_id',e.invoice_payment_id,'item_id',allocation->'item_id','date',e.command->'date',
              'kind','receipt','revenue_coa_id',c.account_ids->'revenue','gross',gross,'net',gross-allocated_tax,'tax',allocated_tax));
            cash_gross:=cash_gross+gross; cash_net:=cash_net+gross-allocated_tax; cash_tax:=cash_tax+allocated_tax;
          END LOOP;
        ELSIF e.command->>'type'='refund' THEN
          gross := -(e.command->>'gross')::numeric;
          SELECT COALESCE(sum((v->>'tax')::numeric),0) INTO allocated_tax FROM jsonb_array_elements(e.tax_facts) v;
          cash := cash || jsonb_build_array(jsonb_build_object(
            'invoice_id',c.invoice_id,'event_id',e.id,'source_event_id',e.command->'source_event_id','source_bank_id',e.source_bank_id,
            'invoice_payment_id',e.invoice_payment_id,'item_id',e.command->'item_id','date',e.command->'date',
            'kind','refund','revenue_coa_id',c.account_ids->'revenue','gross',gross,'net',gross-allocated_tax,'tax',allocated_tax));
          cash_gross:=cash_gross+gross; cash_net:=cash_net+gross-allocated_tax; cash_tax:=cash_tax+allocated_tax;
        END IF;
      END IF;
    END LOOP;
    BEGIN
      original_valid := octet_length(decode(invoice->>'finalized_pdf_b64','base64'))>0
        AND encode(sha256(decode(invoice->>'finalized_pdf_b64','base64')),'hex')=invoice->>'pdf_sha256';
    EXCEPTION WHEN invalid_parameter_value THEN original_valid:=false;
    END;
    IF original_valid IS DISTINCT FROM true THEN
      issues := issues || jsonb_build_array(jsonb_build_object('invoice_id',c.invoice_id,'reason','monthly_invoice_original_invalid'));
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(state->'items') LOOP
      IF item->>'service_period_end'<=last_day AND NOT EXISTS(
        SELECT 1 FROM invoice_service_events ev WHERE ev.tenant_id=t AND ev.invoice_id=c.invoice_id
          AND ev.command->>'type' IN ('complete','cancel') AND ev.command->>'item_id'=item->>'id' AND ev.command->>'date'<=last_day
      ) THEN issues := issues || jsonb_build_array(jsonb_build_object('invoice_id',c.invoice_id,'item_id',item->'id','reason','service_completion_unconfirmed')); END IF;
    END LOOP;
    WITH ev AS (SELECT * FROM invoice_service_events WHERE tenant_id=t AND invoice_id=c.invoice_id),
    journal AS (SELECT b.* FROM bookings b WHERE b.tenant_id=t AND b.monthly_service_event_id IN (SELECT id FROM ev)),
    banks AS (SELECT b.* FROM bookings b WHERE b.tenant_id=t AND b.id IN (SELECT source_bank_id FROM ev)),
    links AS (SELECT d.* FROM booking_documents d WHERE d.tenant_id=t AND d.booking_id IN (SELECT id FROM journal UNION SELECT id FROM banks)),
    reviews AS (SELECT r.* FROM booking_evidence r WHERE r.tenant_id=t AND r.booking_id IN (SELECT id FROM journal UNION SELECT id FROM banks))
    SELECT jsonb_build_object(
      'invoice_items',COALESCE((SELECT jsonb_agg(to_jsonb(i)||jsonb_build_object('net_price',i.net_price::text) ORDER BY i.position,i.id) FROM invoice_items i WHERE i.tenant_id=t AND i.invoice_id=c.invoice_id),'[]'),
      'source_banks',COALESCE((SELECT jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) ORDER BY b.id) FROM banks b),'[]'),
      'invoice_payments',COALESCE((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text) ORDER BY p.id) FROM invoice_payments p WHERE p.tenant_id=t AND p.id IN (SELECT invoice_payment_id FROM ev)),'[]'),
      'journal',COALESCE((SELECT jsonb_agg(to_jsonb(b)||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) ORDER BY b.id) FROM journal b),'[]'),
      'booking_evidence',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM reviews r),'[]'),
      'document_links',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.booking_id,d.document_id) FROM links d),'[]'),
      'documents',COALESCE((SELECT jsonb_agg(to_jsonb(d)-'path' ORDER BY d.id) FROM documents d WHERE d.tenant_id=t AND d.id IN (
        SELECT c.document_id UNION SELECT document_id FROM ev UNION SELECT document_id FROM links UNION SELECT document_id FROM reviews)),'[]'),
      'accounts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'framework',a.framework,'number',a.number,'name',a.name) ORDER BY a.id)
        FROM chart_of_accounts a WHERE a.tenant_id=t AND a.id IN (SELECT value::uuid FROM jsonb_each_text(c.account_ids) UNION SELECT coa_id FROM banks)),'[]')
    ) INTO related;
    sources := sources || jsonb_build_array(jsonb_build_object('contract',to_jsonb(c)||jsonb_build_object('created_at',c.created_at::text),
      'state',state,'events',events,'invoice',invoice,'related_sources',related));
  END LOOP;
  identity := jsonb_build_object('mapping_version','monthly-domestic-19-soll-v2-cash-provenance',
    'tenant_id',t,'from',first_day,'to',last_day,'method','soll','sources',sources,'blocking_issues',issues,
    'cash_allocations',cash,'cash_totals',jsonb_build_object('gross',cash_gross,'net',cash_net,'tax',cash_tax),
    'kz81_basis_19',basis,'kz81_tax_19',tax);
  RETURN identity || jsonb_build_object('snapshot_hash',encode(sha256(convert_to(closing_canonical_json(identity),'UTF8')),'hex'));
END;
$$;

CREATE OR REPLACE FUNCTION closing_lock_sources() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE bookings,chart_of_accounts,assets,asset_depreciations,asset_categories,
    booking_documents,documents,invoices,invoice_items,invoice_corrections IN SHARE MODE;
  IF to_regclass('asset_disposals') IS NOT NULL THEN EXECUTE 'LOCK TABLE asset_disposals IN SHARE MODE'; END IF;
  LOCK TABLE booking_evidence,booking_capture_policies,
    invoice_service_contracts,invoice_service_events,invoice_payments IN SHARE MODE;
END;
$$;

CREATE FUNCTION closing_monthly_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE frozen jsonb; monthly jsonb; y integer; source_hash text; source_entity text; target uuid;
BEGIN
  -- The exporter replays ALL service events before annual versions. Comparing
  -- historical snapshots to the final live state would destroy valid history.
  -- Owner capability alone is insufficient: require the exact original audit,
  -- never a restore observation or a client-provided timestamp cutoff.
  IF journal_restore_allowed() THEN
    IF TG_TABLE_NAME='closing_records' THEN source_entity:='closing'; target:=NEW.id;
    ELSE source_entity:='closing_event'; target:=NEW.closing_id; END IF;
    IF isfinite(NEW.created_at) IS DISTINCT FROM true OR NOT EXISTS(
      SELECT 1 FROM audit_events a WHERE a.tenant_id=NEW.tenant_id AND a.entity=source_entity AND a.entity_id=target
        AND a.action=source_entity||'.db.insert' AND a.actor=NEW.created_by AND a.before IS NULL
        -- JSON renders timestamptz in the session zone. Preserve every other
        -- field exactly, but compare this finite instant at native precision.
        AND a.after-'created_at'=to_jsonb(NEW)-'created_at'
        AND CASE WHEN jsonb_typeof(a.after->'created_at')='string'
          AND a.after->>'created_at' ~ '^[0-9]{4,6}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2}(:[0-9]{2})?)$'
          AND pg_input_is_valid(a.after->>'created_at','timestamptz')
        THEN isfinite((a.after->>'created_at')::timestamptz)
          AND (a.after->>'created_at')::timestamptz=NEW.created_at
        ELSE false END
    ) THEN RAISE EXCEPTION 'closing_restore_history_required' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  PERFORM closing_lock_sources();
  IF TG_TABLE_NAME='closing_records' THEN
    frozen:=NEW.snapshot; y:=NEW.year; source_hash:=NEW.source_hash;
  ELSE
    IF NEW.type<>'approved_preparation' THEN RETURN NEW; END IF;
    SELECT c.snapshot,c.year,c.source_hash INTO frozen,y,source_hash FROM closing_records c
      WHERE c.tenant_id=NEW.tenant_id AND c.id=NEW.closing_id;
    IF NOT FOUND THEN RETURN NEW; END IF;
  END IF;
  PERFORM closing_lock(NEW.tenant_id,y);
  monthly:=closing_monthly_report(NEW.tenant_id,y);
  IF frozen->'monthly_services' IS DISTINCT FROM monthly OR source_hash IS DISTINCT FROM
    encode(sha256(convert_to(closing_canonical_json(jsonb_build_object(
      'tenant_id',frozen->'tenant_id','year',frozen->'year','calculator_version',frozen->'calculator_version',
      'mapping',frozen->'mapping','sources',frozen->'sources','monthly_services',monthly,'booking_capture',frozen->'booking_capture')),'UTF8')),'hex')
  THEN RAISE EXCEPTION 'closing_stale' USING ERRCODE='23514'; END IF;
  IF TG_TABLE_NAME='closing_events' AND monthly->'blocking_issues'<>'[]'::jsonb THEN
    RAISE EXCEPTION 'closing_blocked' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER closing_records_monthly_guard BEFORE INSERT ON closing_records FOR EACH ROW EXECUTE FUNCTION closing_monthly_guard();
CREATE TRIGGER closing_events_monthly_guard BEFORE INSERT ON closing_events FOR EACH ROW EXECUTE FUNCTION closing_monthly_guard();

DO $$ DECLARE routine record; BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname IN ('closing_monthly_report','closing_monthly_guard','closing_lock_sources')
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END $$;
