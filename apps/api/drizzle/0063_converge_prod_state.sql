-- Converge a diverged database to the canonical post-0062 state.
--
-- Background (measured 2026-09-21): production applied 0001-0052, then
-- received 0053-0055-era objects out of band (manual reset) and never ran
-- 0056-0062, whose hash-pinned guards fail closed on its bodies. Development
-- applied the full chain. This file converges production to development's
-- exact installed state without any pins: every statement is conditional
-- (IF NOT EXISTS / IF EXISTS / CREATE OR REPLACE) and therefore a no-op on
-- databases that already match. It supersedes 0053-0062 on diverged
-- databases; those files stay in history untouched. No business rows are
-- inserted, updated, or deleted; only schema objects (columns, constraints,
-- indexes, routines, triggers, configs) converge. Slop tables trips and
-- work_times (removed by 0060 on converged databases) are dropped if present.
-- Apply in the migration runner's transaction, never piecemeal.
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS journal_draft_version text
--> statement-breakpoint
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS journal_group_id uuid
--> statement-breakpoint
ALTER TABLE invoice_pending_tax_attempts ADD COLUMN IF NOT EXISTS cc text[] NOT NULL DEFAULT ARRAY[]::text[]
--> statement-breakpoint
ALTER TABLE invoice_pending_tax_attempts ADD COLUMN IF NOT EXISTS bcc text[] NOT NULL DEFAULT ARRAY[]::text[]
--> statement-breakpoint
ALTER TABLE invoice_tax_supplement_attempts ADD COLUMN IF NOT EXISTS cc text[] NOT NULL DEFAULT ARRAY[]::text[]
--> statement-breakpoint
ALTER TABLE invoice_tax_supplement_attempts ADD COLUMN IF NOT EXISTS bcc text[] NOT NULL DEFAULT ARRAY[]::text[]
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='invoice_pending_tax_attempts_cc_check') THEN ALTER TABLE invoice_pending_tax_attempts ADD CONSTRAINT invoice_pending_tax_attempts_cc_check CHECK (cardinality(cc) <= 10 AND array_position(cc, NULL) IS NULL AND array_to_string(cc, ',') !~ '[[:cntrl:][:space:]]'); END IF; END $$
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='invoice_pending_tax_attempts_bcc_check') THEN ALTER TABLE invoice_pending_tax_attempts ADD CONSTRAINT invoice_pending_tax_attempts_bcc_check CHECK (cardinality(bcc) <= 10 AND array_position(bcc, NULL) IS NULL AND array_to_string(bcc, ',') !~ '[[:cntrl:][:space:]]'); END IF; END $$
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='invoice_pending_tax_attempts_copy_limit_check') THEN ALTER TABLE invoice_pending_tax_attempts ADD CONSTRAINT invoice_pending_tax_attempts_copy_limit_check CHECK (cardinality(cc) + cardinality(bcc) <= 10); END IF; END $$
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='invoice_tax_supplement_attempts_cc_check') THEN ALTER TABLE invoice_tax_supplement_attempts ADD CONSTRAINT invoice_tax_supplement_attempts_cc_check CHECK (cardinality(cc) <= 10 AND array_position(cc, NULL) IS NULL AND array_to_string(cc, ',') !~ '[[:cntrl:][:space:]]'); END IF; END $$
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='invoice_tax_supplement_attempts_bcc_check') THEN ALTER TABLE invoice_tax_supplement_attempts ADD CONSTRAINT invoice_tax_supplement_attempts_bcc_check CHECK (cardinality(bcc) <= 10 AND array_position(bcc, NULL) IS NULL AND array_to_string(bcc, ',') !~ '[[:cntrl:][:space:]]'); END IF; END $$
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='invoice_tax_supplement_attempts_copy_limit_check') THEN ALTER TABLE invoice_tax_supplement_attempts ADD CONSTRAINT invoice_tax_supplement_attempts_copy_limit_check CHECK (cardinality(cc) + cardinality(bcc) <= 10); END IF; END $$
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='bookings_journal_draft_check') THEN ALTER TABLE bookings ADD CONSTRAINT bookings_journal_draft_check CHECK ((journal_draft_version IS NULL AND journal_group_id IS NULL) OR (journal_draft_version IS NOT NULL AND journal_draft_version='period-lock-v1' AND journal_group_id IS NOT NULL AND type='entry')); END IF; END $$
--> statement-breakpoint
ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_tax_source_role_check
--> statement-breakpoint
ALTER TABLE bookings ADD CONSTRAINT bookings_tax_source_role_check CHECK ((posting_kind='manual-tax')=(tax_source_booking_id IS NOT NULL) AND (tax_source_booking_id IS NULL OR (tax_source_booking_id<>id AND type='entry' AND (status IN ('posted','reversed') OR (status='draft' AND journal_draft_version IS NOT NULL AND journal_draft_version='period-lock-v1' AND journal_group_id IS NOT NULL)))))
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS bookings_journal_group_idx ON bookings(tenant_id,journal_group_id)
--> statement-breakpoint
DROP TABLE IF EXISTS trips
--> statement-breakpoint
DROP TABLE IF EXISTS work_times
--> statement-breakpoint
DROP FUNCTION IF EXISTS va_remove_workflow_record(uuid,text,uuid,text)
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_booking_json(b bookings)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT to_jsonb(b)
    - CASE WHEN b.journal_draft_version IS NULL THEN ARRAY['journal_draft_version','journal_group_id'] ELSE ARRAY[]::text[] END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_evidence_snapshot(b bookings)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT (journal_booking_json(b)-ARRAY['status','posted_at','updated_at','reversed_by'])
    - CASE WHEN b.bank_account_id IS NULL THEN ARRAY['bank_account_id'] ELSE ARRAY[]::text[] END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.capital_classification_snapshot(b bookings, e booking_evidence)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET "TimeZone" TO 'UTC'
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT jsonb_build_object('version',1,'booking',journal_booking_json(b)
    - CASE WHEN b.bank_account_id IS NULL THEN ARRAY['bank_account_id'] ELSE ARRAY[]::text[] END,
    'evidence',to_jsonb(e)-'content_base64',
    'accounts',(SELECT jsonb_agg(jsonb_build_object('id',a.id,'tenant_id',a.tenant_id,'framework',a.framework,'number',a.number) ORDER BY a.id)
      FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id IN (b.coa_id,b.counter_coa_id)))
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.closing_capture_sources(t uuid, y integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  WITH RECURSIVE relevant AS MATERIALIZED (
    SELECT b.* FROM bookings b
    LEFT JOIN LATERAL (SELECT a.after->>'booking_date' AS business_date FROM audit_events a
      WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND a.action='booking.db.insert'
      ORDER BY a.occurred_at,a.id LIMIT 1) cap ON true
    WHERE b.tenant_id=t AND NOT va_workflow_is_removed(b.tenant_id,'booking',b.id) AND (COALESCE(cap.business_date,b.booking_date::text)<=make_date(y,12,31)::text
      OR (b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('draft','posted','reversed')))
  ), allocation_family AS (
    SELECT e.id,e.reversed_by FROM bookings e WHERE e.tenant_id=t AND NOT va_workflow_is_removed(e.tenant_id,'booking',e.id) AND e.parent_booking_id IN (SELECT id FROM relevant WHERE type='bank')
    UNION
    SELECT r.id,r.reversed_by FROM bookings r JOIN allocation_family f ON r.id=f.reversed_by WHERE r.tenant_id=t
  )
  SELECT jsonb_build_object(
    'lifecycle_version','bank-source-v2',
    'bank_accounts',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM bank_accounts a WHERE a.tenant_id=t),'[]'::jsonb),
    'allocation_inputs',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM bookings e WHERE e.tenant_id=t AND
      e.id IN (SELECT id FROM allocation_family)),'[]'::jsonb),
    'bank_lifecycles',COALESCE((SELECT jsonb_agg(jsonb_build_object('booking_id',b.id)||booking_bank_lifecycle(b,make_date(y,12,31)) ORDER BY b.id)
      FROM bookings b JOIN relevant r ON r.id=b.id WHERE b.type='bank'),'[]'::jsonb),
    'bookings',COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM relevant b),'[]'::jsonb),
    'policies',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at,p.id) FROM booking_capture_policies p WHERE p.tenant_id=t),'[]'::jsonb),
    'reviews',COALESCE((SELECT jsonb_agg(to_jsonb(e)-'content_base64' ORDER BY e.reviewed_at,e.id)
      FROM booking_evidence e WHERE e.tenant_id=t AND e.booking_id IN (SELECT id FROM relevant)),'[]'::jsonb),
    'approval_blocking_ids',COALESCE((SELECT jsonb_agg(b.id ORDER BY b.id) FROM bookings b JOIN relevant r ON r.id=b.id
      WHERE (b.type='entry' AND b.status IN ('draft')) OR booking_evidence_status(b)='missing' OR
        (b.type='bank' AND booking_bank_lifecycle(b,make_date(y,12,31))->>'journal_status'<>'posted')),'[]'::jsonb))
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.closing_live_sources(t uuid, y integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
 SELECT jsonb_build_object(
  'bookings', COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','reversed')), '[]'::jsonb),
  'drafts', COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status='draft' AND NOT va_workflow_is_removed(b.tenant_id,'booking',b.id)), '[]'::jsonb),
  'accounts', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM chart_of_accounts c WHERE c.tenant_id=t), '[]'::jsonb),
  'assets', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM assets a WHERE a.tenant_id=t AND a.acquired_at<=make_date(y,12,31)), '[]'::jsonb),
  'depreciations', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.asset_id,d.year) FROM asset_depreciations d JOIN assets a ON a.tenant_id=d.tenant_id AND a.id=d.asset_id WHERE d.tenant_id=t AND d.year<=y AND a.acquired_at<=make_date(y,12,31)), '[]'::jsonb),
  'asset_categories', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM asset_categories c WHERE EXISTS(SELECT 1 FROM assets a WHERE a.tenant_id=t AND a.category_id=c.id AND a.acquired_at<=make_date(y,12,31))), '[]'::jsonb),
  'document_links', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.booking_id,d.document_id) FROM booking_documents d JOIN bookings b ON b.tenant_id=d.tenant_id AND b.id=d.booking_id WHERE d.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','reversed')), '[]'::jsonb),
  'documents', COALESCE((SELECT jsonb_agg(to_jsonb(d)-'path' ORDER BY d.id) FROM documents d WHERE d.tenant_id=t AND EXISTS(SELECT 1 FROM booking_documents bd JOIN bookings b ON b.tenant_id=bd.tenant_id AND b.id=bd.booking_id WHERE bd.tenant_id=t AND bd.document_id=d.id AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','reversed'))), '[]'::jsonb)
 ) || closing_extra_sources(t,y)
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.closing_monthly_report(t uuid, y integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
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
        IF fact->>'date' BETWEEN first_day AND last_day
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) p
          WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=e.tenant_id
            AND b.id=(p->>'id')::uuid AND b.monthly_service_event_id=e.id
            AND b.status IN ('posted','reversed'))) THEN
          basis := basis+(fact->>'basis')::numeric; tax := tax+(fact->>'tax')::numeric;
        END IF;
      END LOOP;
      IF e.command->>'date' BETWEEN first_day AND last_day
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) p
          WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=e.tenant_id
            AND b.id=(p->>'id')::uuid AND b.monthly_service_event_id=e.id
            AND b.status IN ('posted','reversed'))) THEN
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
      'source_banks',COALESCE((SELECT jsonb_agg(journal_booking_json(b)||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) ORDER BY b.id) FROM banks b),'[]'),
      'invoice_payments',COALESCE((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text) ORDER BY p.id) FROM invoice_payments p WHERE p.tenant_id=t AND p.id IN (SELECT invoice_payment_id FROM ev)),'[]'),
      'journal',COALESCE((SELECT jsonb_agg(journal_booking_json(b)||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) ORDER BY b.id) FROM journal b),'[]'),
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_disposal_booking_json(b bookings)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE WHEN b.journal_draft_version IS NULL THEN journal_booking_json(b)
    ELSE journal_booking_json(b)-ARRAY['status','posted_at','updated_at','reversed_by'] END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.asset_disposal_snapshot(tid uuid, aid uuid, did uuid, iid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT jsonb_build_object('version',1,'convention','monthly-including-disposal-month-v1',
    'asset_id',a.id,'inventory_number',a.inventory_number,'acquired_at',a.acquired_at,'cost',a.cost,'method',a.method,
    'useful_life_years',a.useful_life_years,'declining_rate_pct',a.declining_rate_pct,
    'plan_version',a.plan_version,'plan_snapshot',a.plan_snapshot,'acquisition_booking_id',a.booking_id,
    'fixed_asset_coa_id',a.fixed_asset_coa_id,'depreciation_coa_id',a.depreciation_coa_id,
    'prior_depreciations',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.year) FROM asset_depreciations p WHERE p.tenant_id=tid AND p.asset_id=aid),'[]'::jsonb),
    'document',jsonb_build_object('id',d.id,'number',d.number,'date',d.date,'sha256',d.content_sha256,'bytes',d.bytes),
    'sale_invoice',(SELECT jsonb_build_object('id',i.id,'number',i.number,'issue_date',i.issue_date,'delivery_date',i.delivery_date,
      'net_total',i.net_total,'tax_total',i.tax_total,'gross_total',i.gross_total,'pdf_sha256',i.pdf_sha256,'xml_sha256',i.xml_sha256)
      FROM invoices i WHERE i.tenant_id=tid AND i.id=iid),
    'sale_journal',COALESCE((SELECT jsonb_agg(journal_disposal_booking_json(b) ORDER BY b.id) FROM bookings b
      WHERE b.tenant_id=tid AND b.invoice_id=iid AND b.posting_kind IN ('invoice-revenue','invoice-vat')),'[]'::jsonb))
  FROM assets a JOIN documents d ON d.tenant_id=a.tenant_id AND d.id=did WHERE a.tenant_id=tid AND a.id=aid
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_generated_document_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS(SELECT 1 FROM booking_documents d JOIN bookings b ON b.tenant_id=d.tenant_id AND b.id=d.booking_id
    WHERE d.tenant_id=OLD.tenant_id AND d.document_id=OLD.id
      AND (b.journal_draft_version='period-lock-v1' OR EXISTS(SELECT 1 FROM bookings c
        WHERE c.tenant_id=b.tenant_id AND c.journal_draft_version='period-lock-v1'
          AND (c.tax_source_booking_id=b.id OR c.parent_booking_id=b.id)))) THEN
    IF TG_OP='DELETE' OR to_jsonb(OLD) IS DISTINCT FROM to_jsonb(NEW) THEN
      RAISE EXCEPTION 'generated_draft_document_immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_generated_link_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=OLD.tenant_id AND b.id=OLD.booking_id
    AND (b.journal_draft_version='period-lock-v1' OR EXISTS(SELECT 1 FROM bookings c
      WHERE c.tenant_id=b.tenant_id AND c.journal_draft_version='period-lock-v1'
        AND (c.tax_source_booking_id=b.id OR c.parent_booking_id=b.id)))) THEN
    RAISE EXCEPTION 'generated_draft_link_immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_period_lock_transition(before_row bookings, after_row bookings)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT COALESCE(current_setting('accounting.period_lock',true)='on'
    AND before_row.status='draft' AND before_row.posted_at IS NULL
    AND after_row.status='posted' AND after_row.posted_at IS NOT NULL
    AND (to_jsonb(before_row)-ARRAY['status','posted_at','updated_at'])
      = (to_jsonb(after_row)-ARRAY['status','posted_at','updated_at']),false)
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.asset_disposal_source_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE target uuid;
BEGIN
  PERFORM journal_lock_tenant(COALESCE(OLD.tenant_id,NEW.tenant_id));
  IF TG_TABLE_NAME='bookings' THEN
    IF TG_OP='UPDATE' AND journal_period_lock_transition(OLD,NEW) THEN RETURN NEW; END IF;
    IF TG_OP='INSERT' AND NEW.posting_kind IN ('invoice-revenue','invoice-vat') AND NEW.reversal_of IS NULL
      AND EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=NEW.tenant_id AND sale_invoice_id=NEW.invoice_id) THEN
      RAISE EXCEPTION 'asset_disposal_sale_source_immutable' USING ERRCODE='23514';
    END IF;
    target := CASE WHEN TG_OP='INSERT' THEN NEW.reversal_of ELSE OLD.id END;
    IF target IS NOT NULL AND EXISTS(SELECT 1 FROM asset_disposals d WHERE d.tenant_id=NEW.tenant_id
      AND (d.depreciation_booking_id=target OR d.residual_booking_id=target
        OR EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=d.tenant_id AND b.id=target AND b.invoice_id=d.sale_invoice_id AND b.posting_kind IN ('invoice-revenue','invoice-vat')))) THEN
      IF TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.reversed_by IS DISTINCT FROM OLD.reversed_by THEN
        RAISE EXCEPTION 'asset_coordinated_reversal_required' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME='documents' THEN
    IF EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) THEN
      RAISE EXCEPTION 'asset_disposal_evidence_immutable' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='chart_of_accounts' THEN
    IF ROW(NEW.id,NEW.tenant_id,NEW.number,NEW.framework) IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.number,OLD.framework)
      AND EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=OLD.tenant_id AND residual_coa_id=OLD.id) THEN
      RAISE EXCEPTION 'asset_account_identity_immutable' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='invoices' THEN
    IF NEW.status='cancelled' AND EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=OLD.tenant_id AND sale_invoice_id=OLD.id) THEN
      RAISE EXCEPTION 'asset_coordinated_reversal_required' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.asset_journal_reversal_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE target uuid;
BEGIN
  IF TG_OP='UPDATE' AND journal_period_lock_transition(OLD,NEW) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.reversal_of IS NULL THEN RETURN NEW; END IF;
    target := NEW.reversal_of;
  ELSE
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.reversed_by IS NOT DISTINCT FROM OLD.reversed_by
      AND NEW.reversal_of IS NOT DISTINCT FROM OLD.reversal_of THEN RETURN NEW; END IF;
    target := OLD.id;
  END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF EXISTS (
    WITH RECURSIVE family(id, parent_booking_id) AS (
      SELECT id, parent_booking_id FROM bookings WHERE tenant_id = NEW.tenant_id AND id = target
      UNION
      SELECT b.id, b.parent_booking_id FROM bookings b JOIN family f ON b.id = f.parent_booking_id OR b.parent_booking_id = f.id
      WHERE b.tenant_id = NEW.tenant_id
    )
    SELECT 1 FROM family f WHERE EXISTS (
      SELECT 1 FROM assets a WHERE a.tenant_id = NEW.tenant_id AND a.booking_id = f.id
    ) OR EXISTS (
      SELECT 1 FROM asset_depreciations d WHERE d.tenant_id = NEW.tenant_id AND d.booking_id = f.id
    )
  ) THEN RAISE EXCEPTION 'asset_coordinated_reversal_required' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_protected_draft(b bookings)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT COALESCE(b.type='entry' AND b.status='draft' AND b.posted_at IS NULL
    AND b.journal_draft_version='period-lock-v1' AND b.journal_group_id IS NOT NULL,false)
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_period_lock_write_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE protected boolean;
BEGIN
  PERFORM journal_lock_tenant(CASE WHEN TG_OP='INSERT' THEN NEW.tenant_id ELSE OLD.tenant_id END);
  IF TG_OP='INSERT' THEN
    -- The existing authenticated backup restore remains the sole historical import.
    IF journal_restore_allowed() THEN RETURN NEW; END IF;
    IF NEW.type='entry' AND (NEW.status<>'draft' OR NEW.posted_at IS NOT NULL OR NEW.reversed_by IS NOT NULL) THEN
      RAISE EXCEPTION 'new_entry_requires_draft' USING ERRCODE='23514';
    END IF;
    IF NEW.type='entry' AND (NEW.reversal_of IS NOT NULL OR NEW.tax_source_booking_id IS NOT NULL
      OR NEW.invoice_id IS NOT NULL OR NEW.invoice_payment_id IS NOT NULL OR NEW.invoice_correction_id IS NOT NULL
      OR NEW.invoice_refund_id IS NOT NULL OR NEW.monthly_service_event_id IS NOT NULL
      OR NEW.posting_kind LIKE 'invoice-%' OR NEW.posting_kind LIKE 'asset-%'
      OR NEW.posting_kind LIKE 'monthly-service-%') AND NOT journal_protected_draft(NEW) THEN
      RAISE EXCEPTION 'generated_draft_identity_required' USING ERRCODE='23514';
    END IF;
    IF journal_protected_draft(NEW) AND (NEW.coa_id IS NULL OR NEW.counter_coa_id IS NULL
      OR NEW.coa_id=NEW.counter_coa_id OR NEW.amount=0) THEN
      RAISE EXCEPTION 'generated_draft_accounts_required' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  protected := OLD.journal_draft_version IS NOT NULL OR EXISTS(
    SELECT 1 FROM bookings c WHERE c.tenant_id=OLD.tenant_id AND c.journal_draft_version='period-lock-v1'
      AND (c.tax_source_booking_id=OLD.id OR c.parent_booking_id=OLD.id));
  IF TG_OP='DELETE' THEN
    IF protected THEN RAISE EXCEPTION 'generated_draft_immutable' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  IF ROW(NEW.journal_draft_version,NEW.journal_group_id) IS DISTINCT FROM ROW(OLD.journal_draft_version,OLD.journal_group_id) THEN
    RAISE EXCEPTION 'journal_draft_identity_immutable' USING ERRCODE='23514';
  END IF;
  IF (OLD.status='draft' AND NEW.status='posted') OR (OLD.status='posted' AND NEW.status='reversed') THEN
    IF current_setting('accounting.period_lock',true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'period_lock_required' USING ERRCODE='23514';
    END IF;
  END IF;
  IF OLD.status='draft' AND NEW.posted_at IS NOT NULL AND NEW.status<>'posted' THEN
    RAISE EXCEPTION 'draft_posted_at_invalid' USING ERRCODE='23514';
  END IF;
  IF protected AND OLD.status='draft' THEN
    IF NOT ((to_jsonb(OLD)-ARRAY['status','posted_at','updated_at']) = (to_jsonb(NEW)-ARRAY['status','posted_at','updated_at'])
      AND NEW.status IN ('draft','posted') AND (NEW.status<>'draft' OR NEW.posted_at IS NULL)) THEN
      RAISE EXCEPTION 'generated_draft_immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_source_ready(b bookings)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT b.status='posted' OR journal_protected_draft(b)
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.asset_disposal_link_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE a assets%ROWTYPE; doc documents%ROWTYPE; inv invoices%ROWTYPE; rev bookings%ROWTYPE;
  amounts jsonb; residual_number text; b bookings%ROWTYPE; leg integer;
BEGIN
  SELECT * INTO STRICT a FROM assets WHERE tenant_id=NEW.tenant_id AND id=NEW.asset_id;
  amounts := asset_disposal_values(a,NEW.disposed_at);
  IF a.parent_id IS NOT NULL OR EXISTS(SELECT 1 FROM assets WHERE tenant_id=a.tenant_id AND parent_id=a.id) THEN
    RAISE EXCEPTION 'asset_disposal_special_case_unsupported' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM asset_depreciations WHERE tenant_id=a.tenant_id AND asset_id=a.id AND year>=extract(year FROM NEW.disposed_at)::integer) THEN
    RAISE EXCEPTION 'asset_disposal_depreciation_conflict' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(a.plan_snapshot) p WHERE (p->>'year')::integer<extract(year FROM NEW.disposed_at)::integer
    AND (p->>'amount')::numeric>0 AND NOT EXISTS(SELECT 1 FROM asset_depreciations d WHERE d.tenant_id=a.tenant_id AND d.asset_id=a.id AND d.year=(p->>'year')::integer AND d.booking_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'asset_prior_depreciation_missing' USING ERRCODE='23514';
  END IF;
  IF NEW.book_value_start<>(amounts->>'book_value_start')::bigint OR NEW.depreciation_amount<>(amounts->>'depreciation_amount')::bigint
    OR NEW.residual_book_value<>(amounts->>'residual_book_value')::bigint THEN
    RAISE EXCEPTION 'asset_disposal_reconciliation_required' USING ERRCODE='23514';
  END IF;
  SELECT * INTO doc FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
  IF doc.id IS NULL OR COALESCE(doc.path,'')='' OR doc.content_sha256 IS DISTINCT FROM NEW.document_sha256
    OR doc.bytes IS DISTINCT FROM NEW.document_bytes THEN
    RAISE EXCEPTION 'asset_disposal_evidence_invalid' USING ERRCODE='23514';
  END IF;
  residual_number := '6895';
  IF NEW.kind='invoiced-sale' THEN
    SELECT * INTO inv FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.sale_invoice_id;
    SELECT * INTO rev FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.sale_revenue_booking_id;
    IF inv.id IS NULL OR inv.document_type<>'invoice' OR inv.status NOT IN ('final','sent','partial','paid','overdue')
      OR inv.delivery_date IS DISTINCT FROM NEW.disposed_at OR inv.issue_date IS DISTINCT FROM NEW.disposed_at
      OR inv.net_total<=0 OR inv.net_total>9007199254740991 OR inv.gross_total<>inv.net_total+inv.tax_total
      OR inv.pdf_sha256 IS NULL OR inv.xml_sha256 IS NULL
      OR inv.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(inv.finalized_pdf_b64,'base64')),'hex')
      OR inv.xml_sha256 IS DISTINCT FROM encode(sha256(convert_to(inv.finalized_xml,'UTF8')),'hex')
      OR EXISTS(SELECT 1 FROM invoice_corrections WHERE tenant_id=NEW.tenant_id AND original_invoice_id=inv.id)
      OR (SELECT count(*) FROM invoice_items WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id)<>1
      OR NOT EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id AND quantity=1
        AND net_price=inv.net_total AND regexp_split_to_array(description,'[^[:alnum:]-]+') @> ARRAY[a.inventory_number]
        AND tax_rate=rev.tax_rate AND tax_rate IN (7,19))
      OR rev.id IS NULL OR rev.invoice_id IS DISTINCT FROM inv.id OR rev.posting_kind<>'invoice-revenue'
      OR NOT journal_source_ready(rev) OR rev.reversal_of IS NOT NULL OR rev.reversed_by IS NOT NULL OR rev.currency<>'EUR'
      OR rev.amount<>inv.net_total OR rev.tax_amount<>inv.tax_total OR rev.booking_date<>NEW.disposed_at
      OR COALESCE(rev.tax_date,rev.booking_date)<>NEW.disposed_at
      OR rev.document_number<>inv.number OR rev.parent_booking_id IS NOT NULL
      OR rev.tax_rate NOT IN (7,19)
      OR rev.tax_category IS DISTINCT FROM 'domestic-sale' OR rev.tax_rate_status<>'known'
      OR inv.tax_total<>round(inv.net_total::numeric*rev.tax_rate/100/100)*100
      OR COALESCE(inv.seller_snapshot->>'tax_method','soll') NOT IN ('soll','ist')
      OR NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=rev.coa_id AND framework='04' AND number IN ('1200','10000'))
      OR NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=rev.counter_coa_id AND framework='04'
        AND ((rev.tax_rate=19 AND number IN ('4400','4845','6885')) OR (rev.tax_rate=7 AND number='4300')))
      OR rev.type<>'entry' OR rev.invoice_payment_id IS NOT NULL OR rev.invoice_correction_id IS NOT NULL
      OR (SELECT count(*) FROM bookings WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id AND posting_kind='invoice-revenue')<>1
      OR (SELECT count(*) FROM bookings WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id AND posting_kind='invoice-vat')<>1
      OR NOT EXISTS(SELECT 1 FROM bookings v JOIN chart_of_accounts c ON c.tenant_id=v.tenant_id AND c.id=v.counter_coa_id
        WHERE v.tenant_id=NEW.tenant_id AND v.invoice_id=inv.id AND v.posting_kind='invoice-vat'
        AND journal_source_ready(v) AND v.reversal_of IS NULL AND v.reversed_by IS NULL AND v.amount=inv.tax_total AND v.coa_id=rev.coa_id AND v.currency='EUR'
        AND v.type='entry' AND v.booking_date=NEW.disposed_at AND COALESCE(v.tax_date,v.booking_date)=NEW.disposed_at
        AND v.tax_rate IS NULL AND v.tax_rate_status='not-applicable' AND v.tax_amount=0 AND v.tax_category IS NULL AND v.parent_booking_id IS NULL
        AND v.invoice_payment_id IS NULL AND v.invoice_correction_id IS NULL
        AND c.framework='04' AND c.number=CASE WHEN COALESCE(inv.seller_snapshot->>'tax_method','soll')='ist'
          THEN CASE WHEN rev.tax_rate=7 THEN '3811' ELSE '3816' END ELSE CASE WHEN rev.tax_rate=7 THEN '3801' ELSE '3806' END END) THEN
      RAISE EXCEPTION 'asset_disposal_sale_evidence_invalid' USING ERRCODE='23514';
    END IF;
    IF inv.net_total>=NEW.residual_book_value THEN residual_number := '4855'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.residual_coa_id AND framework='04' AND number=residual_number) THEN
    RAISE EXCEPTION 'asset_disposal_accounts_invalid' USING ERRCODE='23514';
  END IF;
  IF NEW.snapshot IS DISTINCT FROM asset_disposal_snapshot(NEW.tenant_id,NEW.asset_id,NEW.document_id,NEW.sale_invoice_id) THEN
    RAISE EXCEPTION 'asset_disposal_snapshot_invalid' USING ERRCODE='23514';
  END IF;
  FOR leg IN 1..2 LOOP
    SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=CASE WHEN leg=1 THEN NEW.depreciation_booking_id ELSE NEW.residual_booking_id END;
    IF (CASE WHEN leg=1 THEN NEW.depreciation_amount ELSE NEW.residual_book_value END)>0 THEN
      IF b.id IS NULL OR NOT journal_source_ready(b) OR b.type<>'entry' OR b.currency<>'EUR' OR b.tax_amount<>0 OR b.tax_rate IS NOT NULL
        OR b.tax_rate_status<>'not-applicable' OR b.tax_category IS NOT NULL OR b.booking_date<>NEW.disposed_at OR COALESCE(b.tax_date,b.booking_date)<>NEW.disposed_at
        OR b.amount<>(CASE WHEN leg=1 THEN NEW.depreciation_amount ELSE NEW.residual_book_value END)
        OR b.coa_id IS DISTINCT FROM (CASE WHEN leg=1 THEN a.depreciation_coa_id ELSE NEW.residual_coa_id END)
        OR b.counter_coa_id IS DISTINCT FROM a.fixed_asset_coa_id
        OR b.posting_kind<>(CASE WHEN leg=1 THEN 'asset-disposal-depreciation' ELSE 'asset-disposal-residual' END)
        OR b.reversal_of IS NOT NULL OR b.reversed_by IS NOT NULL OR b.parent_booking_id IS NOT NULL
        OR b.invoice_id IS NOT NULL OR b.invoice_payment_id IS NOT NULL OR b.invoice_correction_id IS NOT NULL
        OR NOT EXISTS(SELECT 1 FROM booking_documents WHERE tenant_id=NEW.tenant_id AND booking_id=b.id AND document_id=NEW.document_id) THEN
        RAISE EXCEPTION 'asset_disposal_reconciliation_required' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.asset_validate_plan(a assets)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE item jsonb; expected_year integer; remaining numeric; amount numeric; start_value numeric; end_value numeric;
BEGIN
  IF a.plan_snapshot IS NULL THEN RETURN; END IF;
  IF jsonb_typeof(a.plan_snapshot) <> 'array' THEN
    RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
  END IF;
  IF jsonb_array_length(a.plan_snapshot) = 0 OR jsonb_array_length(a.plan_snapshot) > 1201
    OR a.cost NOT BETWEEN 1 AND 9007199254740991
    OR a.basis_amount IS DISTINCT FROM a.cost
    OR a.basis_year IS DISTINCT FROM extract(year FROM a.acquired_at)::integer
    OR a.plan_version <> 1 OR a.disposal_year IS NOT NULL OR a.disposal_residual IS NOT NULL
    OR a.method NOT IN ('linear', 'declining', 'gwg') THEN
    RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
  END IF;
  remaining := a.basis_amount; expected_year := a.basis_year;
  FOR item IN SELECT value FROM jsonb_array_elements(a.plan_snapshot) LOOP
    IF jsonb_typeof(item->'year') IS DISTINCT FROM 'number'
      OR jsonb_typeof(item->'amount') IS DISTINCT FROM 'number'
      OR jsonb_typeof(item->'bookValueStart') IS DISTINCT FROM 'number'
      OR jsonb_typeof(item->'bookValueEnd') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
    END IF;
    amount := (item->>'amount')::numeric;
    start_value := (item->>'bookValueStart')::numeric;
    end_value := (item->>'bookValueEnd')::numeric;
    IF (item->>'year')::numeric <> expected_year OR amount <> trunc(amount)
      OR amount < 0 OR start_value <> remaining OR end_value <> remaining - amount OR end_value < 0 THEN
      RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
    END IF;
    remaining := end_value; expected_year := expected_year + 1;
  END LOOP;
  IF remaining <> 0 THEN RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM chart_of_accounts f JOIN chart_of_accounts d ON d.tenant_id = f.tenant_id
    WHERE f.tenant_id = a.tenant_id AND f.id = a.fixed_asset_coa_id AND d.id = a.depreciation_coa_id
      AND f.framework = '04' AND d.framework = '04'
      AND ((a.method = 'gwg' AND f.number = '670' AND d.number = '6260')
        OR (a.method <> 'gwg' AND f.number IN ('470', '500') AND d.number = '6220'))
  ) THEN RAISE EXCEPTION 'asset_accounts_invalid' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM bookings b WHERE b.tenant_id = a.tenant_id AND b.id = a.booking_id
      AND b.type = 'entry' AND journal_source_ready(b) AND b.currency = 'EUR'
      AND b.coa_id = a.fixed_asset_coa_id AND b.counter_coa_id IS NOT NULL AND b.counter_coa_id <> b.coa_id
      AND booking_acquisition_cost(b) = a.cost AND b.booking_date = a.acquired_at
      AND b.reversal_of IS NULL AND b.posting_kind NOT IN ('import', 'asset-depreciation')
  ) THEN RAISE EXCEPTION 'asset_acquisition_mismatch' USING ERRCODE = '23514'; END IF;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.asset_depreciation_link_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE a assets%ROWTYPE; b bookings%ROWTYPE; planned jsonb;
BEGIN
  SELECT * INTO STRICT a FROM assets WHERE tenant_id = NEW.tenant_id AND id = NEW.asset_id;
  IF a.plan_snapshot IS NULL THEN
    IF NEW.booking_id IS NOT NULL THEN RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514'; END IF;
    RETURN NULL;
  END IF;
  PERFORM asset_validate_plan(a);
  SELECT value INTO planned FROM jsonb_array_elements(a.plan_snapshot) WHERE (value->>'year')::integer = NEW.year;
  SELECT * INTO b FROM bookings WHERE tenant_id = NEW.tenant_id AND id = NEW.booking_id;
  IF planned IS NULL OR NEW.booking_id IS NULL OR b.id IS NULL
    OR NEW.amount <= 0 OR NEW.amount::numeric IS DISTINCT FROM (planned->>'amount')::numeric
    OR NEW.book_value_start::numeric IS DISTINCT FROM (planned->>'bookValueStart')::numeric
    OR NEW.book_value_end::numeric IS DISTINCT FROM (planned->>'bookValueEnd')::numeric
    OR b.type <> 'entry' OR NOT journal_source_ready(b) OR b.posting_kind <> 'asset-depreciation'
    OR b.currency <> 'EUR' OR b.amount <> NEW.amount OR b.tax_amount <> 0 OR b.tax_rate IS NOT NULL
    OR b.tax_rate_status<>'not-applicable' OR b.tax_category IS NOT NULL
    OR b.coa_id IS DISTINCT FROM a.depreciation_coa_id OR b.counter_coa_id IS DISTINCT FROM a.fixed_asset_coa_id
    OR b.booking_date <> make_date(NEW.year, 12, 31)
    OR COALESCE(b.tax_date, b.booking_date) <> make_date(NEW.year, 12, 31)
    OR b.reversal_of IS NOT NULL OR b.reversed_by IS NOT NULL THEN
    RAISE EXCEPTION 'asset_journal_reconciliation_required' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(a.plan_snapshot) p
    WHERE (p->>'year')::integer < NEW.year AND (p->>'amount')::numeric > 0
      AND NOT EXISTS (SELECT 1 FROM asset_depreciations d WHERE d.tenant_id = a.tenant_id
        AND d.asset_id = a.id AND d.year = (p->>'year')::integer AND d.booking_id IS NOT NULL)
  ) THEN RAISE EXCEPTION 'asset_prior_depreciation_missing' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_tax_components_valid(s bookings)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE plan jsonb; leg record; c bookings%ROWTYPE; prior bookings%ROWTYPE; next bookings%ROWTYPE;
BEGIN
  IF (s.status NOT IN ('posted','reversed') AND NOT (s.status='draft' AND s.posted_at IS NULL
      AND (journal_protected_draft(s) OR EXISTS(SELECT 1 FROM bookings d
        WHERE d.tenant_id=s.tenant_id AND d.tax_source_booking_id=s.id AND journal_protected_draft(d)))))
      OR s.tax_source_booking_id IS NOT NULL THEN RETURN false; END IF;
  plan:=booking_tax_component_plan(s);
  IF jsonb_array_length(plan->'blocking_issues')<>0 THEN RETURN false; END IF;
  IF (SELECT count(*) FROM bookings WHERE tenant_id=s.tenant_id AND tax_source_booking_id=s.id)<>jsonb_array_length(plan->'components') THEN RETURN false; END IF;
  FOR leg IN SELECT * FROM jsonb_to_recordset(plan->'components') AS p(coa_id uuid,counter_coa_id uuid,amount numeric,parent_booking_id uuid,component text) LOOP
    SELECT * INTO c FROM bookings WHERE tenant_id=s.tenant_id AND tax_source_booking_id=s.id AND coa_id=leg.coa_id AND counter_coa_id=leg.counter_coa_id;
    IF NOT FOUND OR c.type<>'entry' OR c.posting_kind<>'manual-tax' OR c.status IS DISTINCT FROM s.status OR (CASE WHEN s.status='draft'
        THEN NOT journal_protected_draft(c) ELSE c.posted_at IS NULL END)
      OR c.amount::numeric<>leg.amount OR c.parent_booking_id IS DISTINCT FROM leg.parent_booking_id
      OR ROW(c.booking_date,c.tax_date,c.currency,c.contact_id,c.category_id,c.document_number,c.foreign_iban)
        IS DISTINCT FROM ROW(s.booking_date,s.tax_date,s.currency,s.contact_id,s.category_id,s.document_number,s.foreign_iban)
      OR c.bank_account_id IS NOT NULL OR c.invoice_id IS NOT NULL OR c.invoice_payment_id IS NOT NULL OR c.invoice_correction_id IS NOT NULL
      OR c.invoice_refund_id IS NOT NULL OR c.monthly_service_event_id IS NOT NULL
      OR c.tax_category IS NOT NULL OR c.tax_subcase IS NOT NULL OR c.tax_rate IS NOT NULL OR c.tax_amount<>0
      OR c.tax_rate_status<>'not-applicable' OR c.input_tax_deduction<>'not-applicable'
      OR c.input_tax_deduction_percent IS NOT NULL OR c.input_tax_deduction_basis IS NOT NULL OR c.input_tax_deduction_reason IS NOT NULL
      OR c.tax_context<>'{}'::jsonb OR c.tax_model_version<>'datev-v1' OR c.tax_rule_version<>'datev-v1-2026.1' THEN RETURN false; END IF;
    IF s.reversal_of IS NULL THEN
      IF c.reversal_of IS NOT NULL THEN RETURN false; END IF;
    ELSE
      SELECT * INTO prior FROM bookings WHERE tenant_id=s.tenant_id AND id=c.reversal_of;
      IF NOT FOUND OR prior.tax_source_booking_id IS DISTINCT FROM s.reversal_of OR prior.posting_kind<>'manual-tax'
        OR (CASE WHEN s.status='draft' THEN NOT journal_source_ready(prior) OR prior.reversed_by IS NOT NULL
        ELSE prior.status<>'reversed' OR prior.reversed_by IS DISTINCT FROM c.id END)
        OR ROW(prior.coa_id,prior.counter_coa_id) IS DISTINCT FROM ROW(c.coa_id,c.counter_coa_id)
        OR prior.amount::numeric<>-c.amount::numeric THEN RETURN false; END IF;
    END IF;
    IF s.status='reversed' THEN
      SELECT * INTO next FROM bookings WHERE tenant_id=s.tenant_id AND id=c.reversed_by;
      IF NOT FOUND OR next.tax_source_booking_id IS DISTINCT FROM s.reversed_by OR next.posting_kind<>'manual-tax'
        OR next.reversal_of IS DISTINCT FROM c.id OR next.status NOT IN ('posted','reversed')
        OR ROW(next.coa_id,next.counter_coa_id) IS DISTINCT FROM ROW(c.coa_id,c.counter_coa_id)
        OR next.amount::numeric<>-c.amount::numeric THEN RETURN false; END IF;
    ELSIF c.reversed_by IS NOT NULL THEN RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_evidence_generated(b bookings)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE WHEN b.posting_kind='manual-tax' THEN EXISTS(
    SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.tax_source_booking_id
      AND booking_tax_components_valid(s) AND booking_evidence_status(s)<>'missing'
  ) ELSE (
    (b.reversal_of IS NOT NULL AND EXISTS(SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.reversal_of AND ((s.reversed_by=b.id AND s.status='reversed') OR
        (journal_protected_draft(b) AND journal_source_ready(s) AND s.reversed_by IS NULL))))
    OR (b.posting_kind IN ('invoice-revenue','invoice-vat') AND EXISTS(SELECT 1 FROM invoices i WHERE i.tenant_id=b.tenant_id AND i.id=b.invoice_id AND i.status<>'draft' AND i.pdf_sha256 IS NOT NULL AND (i.xml_sha256 IS NOT NULL OR (i.invoice_format='pdf' AND i.pdf_business_case='domestic-standard' AND i.pdf_recipient_consent AND i.finalized_xml IS NULL AND i.xml_sha256 IS NULL))))
    OR (b.posting_kind IN ('invoice-payment','invoice-overpayment','invoice-vat-transfer') AND EXISTS(SELECT 1 FROM invoice_payments p WHERE p.tenant_id=b.tenant_id AND p.id=b.invoice_payment_id AND p.invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability') AND EXISTS(SELECT 1 FROM invoice_corrections c WHERE c.tenant_id=b.tenant_id AND c.id=b.invoice_correction_id AND c.original_invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-refund','invoice-refund-vat','invoice-overpayment-refund') AND EXISTS(SELECT 1 FROM invoice_refunds r WHERE r.tenant_id=b.tenant_id AND r.id=b.invoice_refund_id AND r.invoice_id=b.invoice_id))
    OR (b.posting_kind='asset-depreciation' AND EXISTS(SELECT 1 FROM asset_depreciations a WHERE a.tenant_id=b.tenant_id AND a.booking_id=b.id))
    OR (b.posting_kind IN ('asset-disposal-depreciation','asset-disposal-residual') AND EXISTS(SELECT 1 FROM asset_disposals a WHERE a.tenant_id=b.tenant_id AND CASE WHEN b.posting_kind='asset-disposal-depreciation' THEN a.depreciation_booking_id ELSE a.residual_booking_id END=b.id))
) END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_tax_post_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE b bookings%ROWTYPE; generated boolean; debit chart_of_accounts%ROWTYPE; credit chart_of_accounts%ROWTYPE;
  plan jsonb;
BEGIN
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
  IF NOT FOUND OR (b.status='draft' AND NOT journal_protected_draft(b)) THEN RETURN NULL; END IF;
  IF abs(b.amount::numeric)>9007199254740991 OR abs(b.tax_amount::numeric)>9007199254740991 THEN
    RAISE EXCEPTION 'unsafe_money_amount' USING ERRCODE='23514';
  END IF;
  SELECT * INTO debit FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND id=b.coa_id;
  SELECT * INTO credit FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND id=b.counter_coa_id;
  IF b.currency<>'EUR' THEN
    RAISE EXCEPTION 'tax_case_posting_scope_unsupported' USING ERRCODE='23514';
  END IF;
  IF NOT isfinite(b.booking_date) OR NOT isfinite(COALESCE(b.tax_date,b.booking_date))
    OR extract(year FROM COALESCE(b.tax_date,b.booking_date))<>2026 THEN
    RAISE EXCEPTION 'tax_rule_period_unsupported' USING ERRCODE='23514';
  END IF;
  IF b.posting_kind='manual-tax' THEN
    IF NOT EXISTS(SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.tax_source_booking_id
      AND booking_tax_components_valid(s) AND booking_evidence_status(s)<>'missing') THEN
      RAISE EXCEPTION 'tax_component_source_invalid' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  generated := b.posting_kind IN ('invoice-revenue','invoice-vat','invoice-payment','invoice-vat-transfer','invoice-overpayment',
    'invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability',
    'invoice-refund','invoice-refund-vat','invoice-overpayment-refund','asset-depreciation','asset-disposal-depreciation','asset-disposal-residual',
    'monthly-service-receipt','monthly-service-complete','monthly-service-cancel','monthly-service-refund');
  IF generated AND NOT (booking_evidence_generated(b) OR
    (b.posting_kind LIKE 'monthly-service-%' AND EXISTS(SELECT 1 FROM invoice_service_events e
      WHERE e.tenant_id=b.tenant_id AND e.id=b.monthly_service_event_id AND e.invoice_id=b.invoice_id))) THEN
    RAISE EXCEPTION 'tax_component_source_required' USING ERRCODE='23514';
  END IF;
  IF b.tax_category IS NULL THEN
    IF b.tax_rate_status<>'not-applicable' OR b.tax_rate IS NOT NULL OR b.tax_amount<>0 OR b.tax_subcase IS NOT NULL
      OR b.input_tax_deduction<>'not-applicable' OR b.input_tax_deduction_percent IS NOT NULL THEN
      RAISE EXCEPTION 'tax_case_required' USING ERRCODE='23514';
    END IF;
    IF generated AND b.posting_kind NOT IN ('invoice-revenue','invoice-payment','invoice-credit-unpaid','invoice-refund') THEN
      RETURN NULL;
    END IF;
    IF b.posting_kind='payment' AND debit.framework=credit.framework AND (
      (debit.framework='04' AND (
        (debit.number ~ '^18[0-9]{2}$' AND (credit.number ~ '^18[0-9]{2}$|^[1-9][0-9]{4}$' OR credit.number IN ('1298','1360','1460','3300'))) OR
        (credit.number ~ '^18[0-9]{2}$' AND (debit.number ~ '^18[0-9]{2}$|^[1-9][0-9]{4}$' OR debit.number IN ('1298','1360','1460','3300'))))) OR
      (debit.framework='03' AND (
        (debit.number ~ '^12[0-9]{2}$' AND (credit.number ~ '^12[0-9]{2}$|^[1-9][0-9]{4}$' OR credit.number='1360')) OR
        (credit.number ~ '^12[0-9]{2}$' AND (debit.number ~ '^12[0-9]{2}$|^[1-9][0-9]{4}$' OR debit.number='1360'))))
    ) THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'tax_case_required' USING ERRCODE='23514';
  END IF;
  IF b.tax_category NOT IN ('domestic-sale','domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service','non-taxable-outside-exchange') THEN
    RAISE EXCEPTION 'tax_case_posting_unsupported: %',b.tax_category USING ERRCODE='23514';
  END IF;
  IF b.tax_category='non-taxable-outside-exchange' THEN
    IF b.tax_subcase IS DISTINCT FROM 'share-capital-contribution' OR b.tax_rate_status<>'not-applicable'
      OR b.tax_rate IS NOT NULL OR b.tax_amount<>0 OR b.input_tax_deduction<>'not-applicable'
      OR b.input_tax_deduction_percent IS NOT NULL
      OR (b.amount<0 AND b.reversal_of IS NULL)
      OR debit.framework IS DISTINCT FROM '04' OR credit.framework IS DISTINCT FROM '04'
      OR NOT ((b.posting_kind='manual' AND debit.number='1298' AND credit.number='2900')
        OR (b.posting_kind='payment' AND debit.number='1800' AND credit.number='1298'))
      THEN
      RAISE EXCEPTION 'invalid_share_capital_contribution' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  IF b.posting_kind='payment' OR (NOT generated AND b.posting_kind NOT IN ('manual','import')) THEN
    RAISE EXCEPTION 'tax_case_posting_role_invalid' USING ERRCODE='23514';
  END IF;
  IF b.tax_rate_status<>'known' OR b.tax_rate IS NULL
    OR b.input_tax_deduction='unknown' THEN
    RAISE EXCEPTION 'tax_case_incomplete' USING ERRCODE='23514';
  END IF;
  IF ((b.input_tax_deduction='to-apportion') OR (b.input_tax_deduction='deductible' AND b.input_tax_deduction_percent<100)) AND (b.input_tax_deduction_percent IS NULL
    OR NULLIF(btrim(b.input_tax_deduction_basis),'') IS NULL OR NULLIF(btrim(b.input_tax_deduction_reason),'') IS NULL) THEN
    RAISE EXCEPTION 'input_tax_apportionment_unconfirmed' USING ERRCODE='23514';
  END IF;
  IF (b.input_tax_deduction='not-deductible' AND b.input_tax_deduction_percent IS NOT NULL AND b.input_tax_deduction_percent<>0)
    OR (b.input_tax_deduction='not-applicable' AND b.input_tax_deduction_percent IS NOT NULL) THEN
    RAISE EXCEPTION 'input_tax_deduction_conflict' USING ERRCODE='23514';
  END IF;
  IF b.tax_category='domestic-sale' THEN
    IF b.input_tax_deduction<>'not-applicable' OR b.tax_rate NOT IN (7,19) OR (b.tax_subcase IS NOT NULL AND b.tax_subcase<>'ordinary')
      OR (generated AND b.posting_kind NOT IN ('invoice-revenue','invoice-payment','invoice-credit-unpaid','invoice-refund')) THEN
      RAISE EXCEPTION 'domestic_sale_tax_combination_invalid' USING ERRCODE='23514';
    END IF;
  ELSIF b.tax_category='domestic-purchase' THEN
    IF generated OR b.tax_rate NOT IN (7,19) OR (b.tax_subcase IS NOT NULL AND b.tax_subcase<>'ordinary') OR b.input_tax_deduction NOT IN ('deductible','not-deductible','to-apportion') THEN
      RAISE EXCEPTION 'domestic_purchase_tax_combination_invalid' USING ERRCODE='23514';
    END IF;
  ELSE
    IF generated OR b.tax_rate<>19 OR b.input_tax_deduction NOT IN ('deductible','not-deductible','to-apportion')
      OR b.tax_date IS NULL OR b.tax_context->>'tax_country' IS DISTINCT FROM 'DE' OR b.tax_context->>'reporting_scheme' IS DISTINCT FROM 'ustva'
      OR COALESCE(b.tax_context->>'supplier_country','') !~ '^[A-Z]{2}$'
      OR b.tax_context->>'supplier_country'='DE'
      OR (b.tax_category='rc-incoming-eu-service' AND (COALESCE(b.tax_subcase,'b2b-service')<>'b2b-service'
        OR regexp_replace(lower(COALESCE(b.tax_context->>'legal_basis','')),'[[:space:]]','','g') !~ '§?13b(abs[.]?1|[(]1[)])'))
      OR (b.tax_category='rc-incoming-foreign-service' AND (COALESCE(b.tax_subcase,'other-service')<>'other-service'
        OR regexp_replace(lower(COALESCE(b.tax_context->>'legal_basis','')),'[[:space:]]','','g') !~ '§?13b(abs[.]?2|[(]2[)])nr[.]?1'))
      OR (b.tax_category='rc-incoming-eu-service' AND NOT (b.tax_context->>'supplier_country'=ANY(ARRAY[
        'AT','BE','BG','HR','CY','CZ','DK','EE','ES','FI','FR','GR','HU','IE','IT','LT','LU','LV','MT','NL','PL','PT','RO','SE','SI','SK']))) THEN
      RAISE EXCEPTION 'reverse_charge_context_incomplete' USING ERRCODE='23514';
    END IF;
  END IF;
  IF b.tax_category IN ('domestic-sale','domestic-purchase') AND (
    (b.tax_context ? 'tax_country' AND b.tax_context->>'tax_country'<>'DE') OR
    (b.tax_context ? 'reporting_scheme' AND b.tax_context->>'reporting_scheme'<>'ustva')) THEN
    RAISE EXCEPTION 'domestic_tax_context_mismatch' USING ERRCODE='23514';
  END IF;
  IF (b.tax_context ? 'tax_profile_valid_from' AND (b.tax_context->>'tax_profile_valid_from')::date>COALESCE(b.tax_date,b.booking_date))
    OR (b.tax_context ? 'tax_profile_valid_to' AND (b.tax_context->>'tax_profile_valid_to')::date<COALESCE(b.tax_date,b.booking_date)) THEN
    RAISE EXCEPTION 'tax_profile_period_mismatch' USING ERRCODE='23514';
  END IF;
  IF b.tax_context ?| ARRAY['tax_components','calculation_basis','valuation_basis','correction_direction','original_tax_period'] THEN
    RAISE EXCEPTION 'special_tax_calculation_unsupported' USING ERRCODE='23514';
  END IF;
  IF b.posting_kind IN ('manual','import') THEN
    plan:=booking_tax_component_plan(b);
    IF jsonb_array_length(plan->'blocking_issues')<>0 THEN
      RAISE EXCEPTION '%',plan->'blocking_issues'->0->>'code' USING ERRCODE='23514';
    END IF;
    IF NOT booking_tax_components_valid(b) THEN
      RAISE EXCEPTION 'tax_components_incomplete' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoice_credit_ledger_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE c invoice_corrections%ROWTYPE; i invoices%ROWTYPE; correction_id uuid; g record; leg record; paid_gross bigint; paid_tax bigint; expected integer:=0; matches integer; debtor uuid; liability uuid; vat uuid; expected_legs jsonb:='[]'::jsonb;
BEGIN
  IF TG_TABLE_NAME='invoice_corrections' THEN correction_id:=NEW.id;
  ELSE
    IF NEW.posting_kind NOT LIKE 'invoice-credit-%' THEN RETURN NULL; END IF;
    correction_id:=NEW.invoice_correction_id;
  END IF;
  SELECT * INTO c FROM invoice_corrections WHERE tenant_id=NEW.tenant_id AND id=correction_id;
  IF c.legal_ground IS NULL THEN
    IF TG_TABLE_NAME='bookings' THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  SELECT * INTO i FROM invoices WHERE tenant_id=c.tenant_id AND id=c.original_invoice_id;
  IF NOT FOUND OR i.status<>'cancelled' OR i.document_type<>'invoice' OR ROW(i.net_total,i.tax_total,i.gross_total) IS DISTINCT FROM ROW(c.net_total,c.tax_total,c.gross_total) OR i.seller_snapshot->>'country' IS DISTINCT FROM 'DE' OR i.buyer_snapshot->>'country' IS DISTINCT FROM 'DE' OR coalesce(i.seller_snapshot->>'tax_method','soll') NOT IN ('soll','ist') THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  SELECT id INTO debtor FROM chart_of_accounts WHERE tenant_id=c.tenant_id AND framework='04' AND number='10000';
  SELECT id INTO liability FROM chart_of_accounts WHERE tenant_id=c.tenant_id AND framework='04' AND number='3500';
  IF c.net_total IS DISTINCT FROM (SELECT sum(amount) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_id=i.id AND posting_kind='invoice-revenue' AND journal_source_ready(bookings) AND reversal_of IS NULL) THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  FOR g IN SELECT b.amount AS net,b.tax_amount AS tax,b.tax_rate,b.counter_coa_id AS revenue FROM bookings b JOIN chart_of_accounts a ON a.tenant_id=b.tenant_id AND a.id=b.counter_coa_id WHERE b.tenant_id=c.tenant_id AND b.invoice_id=i.id AND b.posting_kind='invoice-revenue' AND journal_source_ready(b) AND b.reversal_of IS NULL AND a.framework='04' LOOP
    IF g.tax_rate NOT IN (7,19) THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
    SELECT coalesce(sum(amount),0),coalesce(sum(tax_amount),0) INTO paid_gross,paid_tax FROM bookings WHERE tenant_id=c.tenant_id AND invoice_id=i.id AND posting_kind='invoice-payment' AND tax_rate=g.tax_rate AND journal_source_ready(bookings) AND reversal_of IS NULL;
    SELECT id INTO vat FROM chart_of_accounts WHERE tenant_id=c.tenant_id AND framework='04' AND number=(CASE WHEN coalesce(i.seller_snapshot->>'tax_method','soll')='ist' THEN CASE WHEN g.tax_rate=7 THEN '3811' ELSE '3816' END ELSE CASE WHEN g.tax_rate=7 THEN '3801' ELSE '3806' END END);
    FOR leg IN SELECT * FROM (VALUES
      ('invoice-credit-unpaid',debtor,g.revenue,-(g.net-paid_gross+paid_tax),-(g.tax-paid_tax),g.tax_rate,'domestic-sale'::text),
      ('invoice-credit-paid',debtor,g.revenue,-(paid_gross-paid_tax),0,NULL::numeric,NULL::text),
      ('invoice-credit-vat',debtor,vat,-(g.tax-paid_tax),0,NULL::numeric,NULL::text),
      ('invoice-credit-vat-pending',c.vat_pending_account_id,debtor,paid_tax,0,NULL::numeric,NULL::text),
      ('invoice-credit-liability',debtor,liability,paid_gross,0,NULL::numeric,NULL::text)
    ) AS v(kind,debit,credit,amount,tax,rate,category) WHERE v.amount<>0 LOOP
      expected:=expected+1;
      expected_legs:=expected_legs||jsonb_build_array(jsonb_build_object('kind',leg.kind,'debit',leg.debit,'credit',leg.credit,'amount',leg.amount,'tax',leg.tax,'rate',leg.rate,'category',leg.category));
      SELECT count(*) INTO matches FROM bookings b WHERE b.tenant_id=c.tenant_id AND b.invoice_correction_id=c.id AND b.posting_kind=leg.kind AND b.coa_id=leg.debit AND b.counter_coa_id=leg.credit AND b.amount=leg.amount AND b.tax_amount=leg.tax AND b.tax_rate IS NOT DISTINCT FROM leg.rate AND b.tax_category IS NOT DISTINCT FROM leg.category;
      -- Equal paid gross in separate rates can yield identical liability pairs.
      -- Accountwise exact totals and overall count below still bind those pairs.
      IF matches<1 THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT value FROM jsonb_array_elements(expected_legs) EXCEPT ALL SELECT jsonb_build_object('kind',b.posting_kind,'debit',b.coa_id,'credit',b.counter_coa_id,'amount',b.amount,'tax',b.tax_amount,'rate',b.tax_rate,'category',b.tax_category) FROM bookings b WHERE b.tenant_id=c.tenant_id AND b.invoice_correction_id=c.id AND b.posting_kind LIKE 'invoice-credit-%') THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  IF expected=0 OR expected<>(SELECT count(*) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_correction_id=c.id AND posting_kind LIKE 'invoice-credit-%') OR EXISTS(
    SELECT 1 FROM bookings b WHERE b.tenant_id=c.tenant_id AND b.invoice_correction_id=c.id AND b.posting_kind LIKE 'invoice-credit-%' AND (b.invoice_id IS DISTINCT FROM i.id OR b.invoice_payment_id IS NOT NULL OR b.invoice_refund_id IS NOT NULL OR b.parent_booking_id IS NOT NULL OR NOT journal_source_ready(b) OR b.type<>'entry' OR b.currency<>'EUR' OR b.reversal_of IS NOT NULL OR b.booking_date<>c.issue_date OR b.tax_date IS DISTINCT FROM c.issue_date OR NOT EXISTS(SELECT 1 FROM booking_documents d WHERE d.tenant_id=b.tenant_id AND d.booking_id=b.id AND d.document_id=c.document_id))) THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  IF (SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_correction_id=c.id AND posting_kind IN ('invoice-credit-paid','invoice-credit-unpaid'))<>-c.net_total OR
    (SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_correction_id=c.id AND posting_kind='invoice-credit-liability')<>(SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_id=i.id AND posting_kind='invoice-payment') THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM audit_events WHERE tenant_id=c.tenant_id AND action IN ('invoice.credit','restore.invoice.credit') AND "after"->>'correction_id'=c.id::text) THEN RAISE EXCEPTION 'credit_audit_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoice_pending_tax_relations_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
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
    NOT EXISTS(SELECT 1 FROM bookings WHERE tenant_id=tid AND invoice_id=target AND posting_kind='invoice-revenue' AND journal_source_ready(bookings)) OR
    NOT EXISTS(SELECT 1 FROM bookings WHERE tenant_id=tid AND invoice_id=target AND posting_kind='invoice-vat' AND journal_source_ready(bookings)) OR
    EXISTS(SELECT 1 FROM bookings WHERE tenant_id=tid AND invoice_id=target AND posting_kind IN ('invoice-revenue','invoice-vat') AND
      (booking_date IS DISTINCT FROM i.delivery_date OR tax_date IS DISTINCT FROM i.delivery_date OR currency<>'EUR' OR NOT journal_source_ready(bookings)))
  ) THEN RAISE EXCEPTION 'pending_tax_journal_period_mismatch' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoice_refund_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE p invoice_payments%ROWTYPE; c invoice_corrections%ROWTYPE; a jsonb; b bookings%ROWTYPE; previous_gross numeric; previous_tax numeric; total numeric := 0; i invoices%ROWTYPE;
BEGIN
  SELECT * INTO i FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.invoice_id FOR UPDATE;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT * INTO p FROM invoice_payments WHERE tenant_id=NEW.tenant_id AND id=NEW.source_payment_id;
  IF NOT FOUND OR p.invoice_id <> NEW.invoice_id OR NEW.refunded_at < p.paid_at OR NEW.refunded_at > current_date THEN
    RAISE EXCEPTION 'invalid_refund_source_or_date' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_periods WHERE tenant_id=NEW.tenant_id AND locked AND period=to_char(NEW.refunded_at,'YYYY-MM')) THEN
    RAISE EXCEPTION 'period_locked' USING ERRCODE='23514';
  END IF;
  IF NEW.kind='consideration' THEN
    SELECT * INTO c FROM invoice_corrections WHERE tenant_id=NEW.tenant_id AND id=NEW.correction_id;
    IF NOT FOUND OR c.original_invoice_id<>NEW.invoice_id OR c.legal_ground IS DISTINCT FROM 'agreed_repayment' OR i.status<>'cancelled' OR NEW.refunded_at<c.issue_date THEN
      RAISE EXCEPTION 'invalid_refund_correction' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id AND content_sha256=NEW.document_sha256 AND bytes>0 AND path<>'') THEN
    RAISE EXCEPTION 'refund_evidence_required' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM bank_accounts ba JOIN chart_of_accounts ca ON ca.tenant_id=ba.tenant_id AND ca.number=ba.skr_account WHERE ba.tenant_id=NEW.tenant_id AND ba.id=NEW.bank_account_id AND ca.id=NEW.bank_coa_id AND ca.framework='04' AND ((ca.number::text ~ '^16[0-2][0-9]$') OR ca.number::text ~ '^18[0-5][0-9]$')) THEN
    RAISE EXCEPTION 'invalid_refund_bank' USING ERRCODE='23514';
  END IF;
  IF NEW.source_booking_id IS NOT NULL THEN
    SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.source_booking_id FOR UPDATE;
    IF NOT FOUND OR b.type<>'bank' OR b.status<>'draft' OR b.currency<>'EUR' OR b.amount<>-NEW.amount OR b.booking_date<>NEW.refunded_at OR b.coa_id IS DISTINCT FROM NEW.bank_coa_id OR EXISTS(SELECT 1 FROM bookings WHERE tenant_id=NEW.tenant_id AND parent_booking_id=b.id) THEN
      RAISE EXCEPTION 'invalid_refund_bank_source' USING ERRCODE='23514';
    END IF;
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(NEW.allocations)) <> (SELECT count(DISTINCT value->>'source_booking_id') FROM jsonb_array_elements(NEW.allocations)) THEN
    RAISE EXCEPTION 'duplicate_refund_allocation' USING ERRCODE='23514';
  END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(NEW.allocations) LOOP
    IF jsonb_typeof(a) IS DISTINCT FROM 'object' OR NOT (a ?& ARRAY['source_booking_id','rate','gross','net','tax']) OR EXISTS(
      SELECT 1 FROM jsonb_each(a) e WHERE e.key IN ('rate','gross','net','tax') AND (jsonb_typeof(e.value)<>'number' OR (e.value::text)::numeric<>trunc((e.value::text)::numeric) OR (e.value::text)::numeric<0 OR (e.value::text)::numeric>9007199254740991)) THEN
      RAISE EXCEPTION 'invalid_refund_allocation' USING ERRCODE='23514';
    END IF;
    SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=(a->>'source_booking_id')::uuid;
    IF NOT FOUND OR b.invoice_id IS DISTINCT FROM NEW.invoice_id OR b.invoice_payment_id IS DISTINCT FROM NEW.source_payment_id OR NOT journal_source_ready(b) OR b.reversal_of IS NOT NULL OR b.amount<=0 OR b.posting_kind<>(CASE WHEN NEW.kind='consideration' THEN 'invoice-payment' ELSE 'invoice-overpayment' END) OR (CASE WHEN NEW.kind='overpayment' THEN b.tax_rate IS NOT NULL OR (a->>'rate')::numeric IS DISTINCT FROM 0 ELSE b.tax_rate IS DISTINCT FROM (a->>'rate')::numeric END) OR (a->>'gross')::numeric<=0 OR (a->>'net')::numeric+(a->>'tax')::numeric<>(a->>'gross')::numeric THEN
      RAISE EXCEPTION 'invalid_refund_allocation' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(sum((x->>'gross')::numeric),0),coalesce(sum((x->>'tax')::numeric),0) INTO previous_gross,previous_tax
      FROM invoice_refunds r CROSS JOIN LATERAL jsonb_array_elements(r.allocations) x WHERE r.tenant_id=NEW.tenant_id AND x->>'source_booking_id'=b.id::text;
    IF previous_gross+(a->>'gross')::numeric>b.amount OR (a->>'tax')::numeric <> floor((b.tax_amount::numeric*(previous_gross+(a->>'gross')::numeric)*2+b.amount)/(2*b.amount))-previous_tax THEN
      RAISE EXCEPTION 'refund_exceeds_source_or_tax' USING ERRCODE='23514';
    END IF;
    total := total+(a->>'gross')::numeric;
  END LOOP;
  IF total<>NEW.amount THEN RAISE EXCEPTION 'refund_allocation_total' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoice_refund_ledger_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE r invoice_refunds%ROWTYPE; refund_id uuid; a jsonb; expected integer; matched integer; pending uuid;
BEGIN
  IF TG_TABLE_NAME='invoice_refunds' THEN refund_id:=NEW.id; ELSE refund_id:=NEW.invoice_refund_id; END IF;
  IF refund_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO r FROM invoice_refunds WHERE tenant_id=NEW.tenant_id AND id=refund_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514'; END IF;
  SELECT vat_pending_account_id INTO pending FROM invoice_corrections WHERE tenant_id=r.tenant_id AND id=r.correction_id;
  expected:=jsonb_array_length(r.allocations)+(SELECT count(*) FROM jsonb_array_elements(r.allocations) x WHERE (x->>'tax')::numeric<>0);
  IF (SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=r.tenant_id AND invoice_refund_id=r.id AND posting_kind IN ('invoice-refund','invoice-overpayment-refund'))<>-r.amount OR expected<>(SELECT count(*) FROM bookings WHERE tenant_id=r.tenant_id AND invoice_refund_id=r.id) OR EXISTS(
    SELECT 1 FROM bookings b WHERE b.tenant_id=r.tenant_id AND b.invoice_refund_id=r.id AND (
      b.invoice_id IS DISTINCT FROM r.invoice_id OR b.invoice_payment_id IS DISTINCT FROM r.source_payment_id OR b.invoice_correction_id IS DISTINCT FROM r.correction_id OR b.type<>'entry' OR NOT journal_source_ready(b) OR b.currency<>'EUR' OR b.reversal_of IS NOT NULL OR b.booking_date<>r.refunded_at OR b.tax_date IS DISTINCT FROM r.refunded_at OR NOT EXISTS(SELECT 1 FROM booking_documents d WHERE d.tenant_id=b.tenant_id AND d.booking_id=b.id AND d.document_id=r.document_id))) THEN
    RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514';
  END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(r.allocations) LOOP
    SELECT count(*) INTO matched FROM bookings b JOIN chart_of_accounts c ON c.tenant_id=b.tenant_id AND c.id=b.counter_coa_id
      WHERE b.tenant_id=r.tenant_id AND b.invoice_refund_id=r.id AND b.posting_kind=(CASE WHEN r.kind='consideration' THEN 'invoice-refund' ELSE 'invoice-overpayment-refund' END)
      AND b.coa_id=r.bank_coa_id AND c.framework='04' AND c.number='3500' AND b.amount=-(a->>'gross')::bigint AND b.tax_amount=-(a->>'tax')::bigint AND b.tax_rate IS NOT DISTINCT FROM (CASE WHEN r.kind='overpayment' THEN NULL::numeric ELSE (a->>'rate')::numeric END) AND b.parent_booking_id IS NOT DISTINCT FROM r.source_booking_id
      AND b.tax_category IS NOT DISTINCT FROM (CASE WHEN r.kind='overpayment' THEN NULL::text ELSE 'domestic-sale' END);
    IF matched<>1 THEN RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514'; END IF;
    IF (a->>'tax')::numeric<>0 THEN
      SELECT count(*) INTO matched FROM bookings b JOIN chart_of_accounts c ON c.tenant_id=b.tenant_id AND c.id=b.coa_id
        WHERE b.tenant_id=r.tenant_id AND b.invoice_refund_id=r.id AND b.posting_kind='invoice-refund-vat' AND c.framework='04' AND c.number=(CASE WHEN (a->>'rate')::numeric=7 THEN '3801' ELSE '3806' END)
        AND b.counter_coa_id=pending AND b.amount=(a->>'tax')::bigint AND b.tax_amount=0 AND b.tax_rate IS NULL AND b.tax_rate_status='not-applicable' AND b.tax_category IS NULL AND b.parent_booking_id IS NULL;
      IF matched<>1 THEN RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514'; END IF;
    END IF;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM audit_events WHERE tenant_id=r.tenant_id AND action IN ('invoice.refund','restore.invoice.refund') AND "after"->>'refund_id'=r.id::text) THEN RAISE EXCEPTION 'refund_audit_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_generated_source_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE b bookings%ROWTYPE; s bookings%ROWTYPE;
BEGIN
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
  IF NOT FOUND OR b.journal_draft_version IS NULL THEN RETURN NULL; END IF;
  IF b.status='draft' AND NOT journal_protected_draft(b) THEN
    RAISE EXCEPTION 'generated_draft_state_invalid' USING ERRCODE='23514';
  END IF;
  IF NOT (booking_evidence_generated(b) OR (b.posting_kind LIKE 'monthly-service-%' AND EXISTS(
    SELECT 1 FROM invoice_service_events e WHERE e.tenant_id=b.tenant_id AND e.id=b.monthly_service_event_id AND e.invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('manual','import') AND b.tax_source_booking_id IS NULL
      AND booking_tax_components_valid(b) AND booking_evidence_status(b)<>'missing'
      AND (EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=b.tenant_id AND c.tax_source_booking_id=b.id
          AND c.journal_draft_version='period-lock-v1' AND c.journal_group_id=b.journal_group_id)
        OR EXISTS(SELECT 1 FROM assets a WHERE a.tenant_id=b.tenant_id AND a.booking_id=b.id)))) THEN
    RAISE EXCEPTION 'generated_draft_source_required' USING ERRCODE='23514';
  END IF;
  IF b.tax_source_booking_id IS NOT NULL THEN
    SELECT * INTO s FROM bookings WHERE tenant_id=b.tenant_id AND id=b.tax_source_booking_id;
    IF NOT FOUND OR NOT booking_tax_components_valid(s)
      OR (s.journal_draft_version IS NOT NULL AND b.journal_group_id IS DISTINCT FROM s.journal_group_id) THEN
      RAISE EXCEPTION 'tax_component_source_invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  -- A group cannot be partly posted. Historical rows have no group identity.
  IF EXISTS(SELECT 1 FROM bookings g WHERE g.tenant_id=b.tenant_id AND g.journal_group_id=b.journal_group_id
    AND ((g.status='draft') IS DISTINCT FROM (b.status='draft'))) THEN
    RAISE EXCEPTION 'journal_group_partial_posting' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.journal_reversal_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE current_row bookings%ROWTYPE; origin bookings%ROWTYPE; reversal bookings%ROWTYPE;
BEGIN
  SELECT * INTO current_row FROM bookings WHERE id = NEW.id AND tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF current_row.reversal_of IS NOT NULL THEN
    SELECT * INTO origin FROM bookings WHERE id = current_row.reversal_of AND tenant_id = current_row.tenant_id;
    IF NOT FOUND OR (CASE WHEN journal_protected_draft(current_row)
        THEN NOT journal_source_ready(origin) OR origin.reversed_by IS NOT NULL
        ELSE origin.status<>'reversed' OR origin.reversed_by IS DISTINCT FROM current_row.id
          OR current_row.status NOT IN ('posted','reversed') END) OR origin.id = current_row.id
      OR current_row.amount::numeric <> -origin.amount::numeric
      OR current_row.tax_amount::numeric <> -origin.tax_amount::numeric
      OR booking_tax_fields(current_row) IS DISTINCT FROM booking_tax_fields(origin)
      OR ((current_row.tax_source_booking_id IS NULL) IS DISTINCT FROM (origin.tax_source_booking_id IS NULL))
      OR (current_row.tax_source_booking_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM bookings s
        WHERE s.tenant_id=current_row.tenant_id AND s.id=current_row.tax_source_booking_id
          AND s.reversal_of=origin.tax_source_booking_id AND s.posting_kind='manual' AND s.tax_source_booking_id IS NULL))
      OR ROW(current_row.type, current_row.coa_id, current_row.counter_coa_id,
             current_row.currency, current_row.tax_rate, current_row.tax_category, current_row.posting_kind,
             current_row.contact_id, current_row.category_id, current_row.document_number)
        IS DISTINCT FROM ROW(origin.type, origin.coa_id, origin.counter_coa_id,
             origin.currency, origin.tax_rate, origin.tax_category, origin.posting_kind,
             origin.contact_id, origin.category_id, origin.document_number)
    THEN RAISE EXCEPTION 'invalid_reversal' USING ERRCODE = '23514'; END IF;
  END IF;
  IF current_row.status = 'reversed' OR current_row.reversed_by IS NOT NULL THEN
    SELECT * INTO reversal FROM bookings WHERE id = current_row.reversed_by AND tenant_id = current_row.tenant_id;
    IF NOT FOUND OR current_row.status <> 'reversed' OR reversal.reversal_of IS DISTINCT FROM current_row.id
      OR reversal.status NOT IN ('posted','reversed')
      OR reversal.amount::numeric <> -current_row.amount::numeric
      OR reversal.tax_amount::numeric <> -current_row.tax_amount::numeric
    THEN RAISE EXCEPTION 'invalid_reversal' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.monthly_service_journal_complete()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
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
      OR NOT journal_source_ready(b) OR b.type<>'entry' OR b.currency<>'EUR' OR b.reversal_of IS NOT NULL
      OR b.amount IS DISTINCT FROM (p->>'amount')::bigint OR b.amount<=0 OR b.amount%100<>0
      OR b.booking_date IS DISTINCT FROM (e.command->>'date')::date OR b.tax_date IS DISTINCT FROM b.booking_date
      OR b.coa_id IS DISTINCT FROM (p->>'debit_id')::uuid OR b.counter_coa_id IS DISTINCT FROM (p->>'credit_id')::uuid
      OR b.tax_amount<>0 OR b.tax_rate IS NOT NULL OR b.tax_rate_status<>'not-applicable' OR b.tax_category IS NOT NULL OR b.posting_kind IS DISTINCT FROM 'monthly-service-'||(e.command->>'type')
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.monthly_service_source_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF TG_TABLE_NAME='documents' AND (
    EXISTS(SELECT 1 FROM invoice_service_contracts WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) OR
    EXISTS(SELECT 1 FROM invoice_service_events WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id)) THEN
    IF TG_OP='DELETE' OR (to_jsonb(OLD)-'updated_at') IS DISTINCT FROM (to_jsonb(NEW)-'updated_at') THEN
      RAISE EXCEPTION 'monthly_evidence_immutable' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='bookings' THEN
    IF TG_OP='UPDATE' AND journal_protected_draft(OLD)
      AND journal_period_lock_transition(OLD,NEW) THEN RETURN NEW; END IF;
    IF EXISTS(SELECT 1 FROM invoice_service_events WHERE tenant_id=OLD.tenant_id AND (source_bank_id=OLD.id OR id=OLD.monthly_service_event_id)) THEN
      RAISE EXCEPTION 'monthly_booking_immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_workflow_delete_active()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT COALESCE(current_setting('vibe.delete', true) = 'on', false)
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoice_required_fields_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF TG_TABLE_NAME='invoice_required_field_requests' THEN
    IF TG_OP='DELETE' AND va_workflow_delete_active() THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'invoice_request_identity_locked' USING ERRCODE='23514';
  ELSIF TG_TABLE_NAME='invoices' THEN
    IF OLD.status <> 'draft' AND (NEW.payment_terms,NEW.seller_contact_id,NEW.draft_version) IS DISTINCT FROM (OLD.payment_terms,OLD.seller_contact_id,OLD.draft_version) THEN
      RAISE EXCEPTION 'invoice_required_fields_locked' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='invoice_items' THEN
    IF EXISTS(SELECT 1 FROM invoices WHERE tenant_id=OLD.tenant_id AND id=OLD.invoice_id AND status<>'draft') AND NEW.tax_exemption_reason IS DISTINCT FROM OLD.tax_exemption_reason THEN
      RAISE EXCEPTION 'invoice_required_fields_locked' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.invoice_template_identity_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
BEGIN
  IF TG_TABLE_NAME='invoice_templates' THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'template_identity_locked' USING ERRCODE='23514'; END IF;
    IF (NEW.id,NEW.tenant_id,NEW.idempotency_key,NEW.request_hash) IS DISTINCT FROM
       (OLD.id,OLD.tenant_id,OLD.idempotency_key,OLD.request_hash) THEN
      RAISE EXCEPTION 'template_identity_locked' USING ERRCODE='23514';
    END IF;
  ELSE
    IF OLD.source_template_id IS NOT NULL THEN
      IF TG_OP='DELETE' AND va_workflow_delete_active() THEN RETURN OLD; END IF;
      IF (NEW.id,NEW.tenant_id,NEW.source_template_id,NEW.template_month,NEW.idempotency_key,NEW.template_request_hash) IS DISTINCT FROM
         (OLD.id,OLD.tenant_id,OLD.source_template_id,OLD.template_month,OLD.idempotency_key,OLD.template_request_hash) THEN
        RAISE EXCEPTION 'template_draft_identity_locked' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_workflow_protected(t uuid, tab regclass, v jsonb, seen text[] DEFAULT '{}'::text[])
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE n text; ns oid; token text; fk record; child jsonb; why text; owner_table regclass; owner_column text;
BEGIN
  SELECT relname,relnamespace INTO n,ns FROM pg_class WHERE oid=tab;
  token:=tab::oid::text||':'||v::text;
  IF token=ANY(seen) THEN RETURN NULL; END IF;
  IF cardinality(seen)>64 THEN RETURN 'unverifiable_reference'; END IF;
  seen:=seen||token;
  IF v->>'tenant_id' IS DISTINCT FROM t::text THEN RETURN 'foreign_tenant_reference'; END IF;
  IF n='bookings' AND v->>'journal_draft_version' IS NOT NULL THEN RETURN 'generated_draft'; END IF;
  IF n='bookings' AND (v->>'status' IS DISTINCT FROM 'draft' OR v->>'reversal_of' IS NOT NULL OR v->>'reversed_by' IS NOT NULL) THEN RETURN 'posted_booking'; END IF;
  IF n='invoices' AND va_workflow_invoice_issued(t,v) THEN RETURN 'issued_invoice'; END IF;
  IF n=ANY(ARRAY['invoice_payments','invoice_refunds','invoice_corrections','invoice_service_contracts','invoice_service_events',
    'invoice_tax_supplements','invoice_tax_supplement_attempts','invoice_tax_supplement_outcomes','invoice_pending_tax_attempts','invoice_pending_tax_outcomes',
    'asset_depreciations','asset_disposals','booking_capital_classifications','filing_events','closing_events']) THEN RETURN 'final_use'; END IF;
  IF n='reminders' AND v->>'sent_at' IS NOT NULL THEN RETURN 'sent_record'; END IF;
  -- Archived snapshots protect their sources even if the snapshot is withdrawn.
  IF v->>'id' IS NOT NULL AND (
    EXISTS(SELECT 1 FROM closing_records r WHERE r.tenant_id=t AND NOT(n='closing_records' AND r.id::text=v->>'id')
      AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
    OR EXISTS(SELECT 1 FROM filing_records r WHERE r.tenant_id=t AND NOT(n='filing_records' AND r.id::text=v->>'id')
      AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
    OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
  ) THEN RETURN 'retained_snapshot'; END IF;
  IF v->>'id' IS NOT NULL AND (
    EXISTS(SELECT 1 FROM invoices r WHERE r.tenant_id=t AND va_workflow_invoice_issued(t,to_jsonb(r))
      AND NOT(n='invoices' AND r.id::text=v->>'id') AND jsonb_path_exists(to_jsonb(r),'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
    OR EXISTS(SELECT 1 FROM invoice_items it JOIN invoices r ON r.tenant_id=it.tenant_id AND r.id=it.invoice_id
      WHERE r.tenant_id=t AND va_workflow_invoice_issued(t,to_jsonb(r)) AND jsonb_path_exists(to_jsonb(it),'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
  ) THEN RETURN 'issued_invoice'; END IF;
  IF n='documents' AND nullif(v->>'path','') IS NOT NULL AND (
    EXISTS(SELECT 1 FROM closing_records r WHERE r.tenant_id=t AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $path)',jsonb_build_object('path',v->>'path')))
    OR EXISTS(SELECT 1 FROM filing_records r WHERE r.tenant_id=t AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $path)',jsonb_build_object('path',v->>'path')))
  ) THEN RETURN 'retained_snapshot'; END IF;
  IF n='bookings' AND v->>'invoice_id' IS NOT NULL THEN
    SELECT to_jsonb(r) INTO child FROM invoices r WHERE r.tenant_id=t AND r.id::text=v->>'invoice_id';
    IF child IS NULL THEN RETURN 'unverifiable_reference'; END IF;
    why:=va_workflow_protected(t,'invoices',child,seen); IF why IS NOT NULL THEN RETURN why; END IF;
  END IF;
  -- These link rows belong to the named working record, not to all its sources.
  owner_table:=CASE WHEN n IN ('booking_documents','booking_evidence','bank_transactions','assets') THEN 'bookings'::regclass
    WHEN n IN ('invoice_attachments','invoice_items','reminders') THEN 'invoices'::regclass END;
  owner_column:=CASE WHEN owner_table='bookings'::regclass THEN 'booking_id' ELSE 'invoice_id' END;
  IF owner_table IS NOT NULL AND v->>owner_column IS NOT NULL THEN
    EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE r.tenant_id=$1 AND r.id::text=$2',owner_table) INTO child USING t,v->>owner_column;
    IF child IS NULL THEN RETURN 'unverifiable_reference'; END IF;
    why:=va_workflow_protected(t,owner_table,child,seen); IF why IS NOT NULL THEN RETURN why; END IF;
  END IF;
  IF n IN ('filing_sources','closing_sources','closing_documents') THEN RETURN 'retained_snapshot'; END IF;
  IF va_workflow_kind(n) IS NULL AND n<>ALL(ARRAY['booking_documents','booking_evidence','bank_transactions','bank_sources',
    'invoice_attachments','invoice_items','invoice_required_field_requests','contact_addresses','company_details','person_details','contact_type_links','person_roles','bank_account_links']) THEN RETURN 'unverifiable_reference'; END IF;
  FOR fk IN
    SELECT c.oid,r.oid AS relation,r.relname,r.relnamespace,r.relrowsecurity,r.relforcerowsecurity,
      string_agg(format('r.%I::text=($1->>%L)',a.attname,b.attname),' AND ' ORDER BY key.position) AS predicate
    FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY key(source,target,position)
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=key.source
    JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=key.target
    WHERE c.contype='f' AND c.confrelid=tab
    GROUP BY c.oid,r.oid ORDER BY c.oid
  LOOP
    IF n='closing_records' AND fk.relname IN ('closing_sources','closing_documents') THEN CONTINUE; END IF;
    IF n='filing_records' AND fk.relname='filing_sources' THEN CONTINUE; END IF;
    IF fk.relrowsecurity OR fk.relforcerowsecurity OR NOT has_schema_privilege(fk.relnamespace,'USAGE') OR NOT has_table_privilege(fk.relation,'SELECT') THEN RETURN 'unverifiable_reference'; END IF;
    FOR child IN EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE %s',fk.relation::regclass,fk.predicate) USING v LOOP
      IF fk.relnamespace<>ns THEN RETURN 'unverifiable_reference'; END IF;
      -- A retained import's raw occurrence is not a financial use of its head.
      why:=va_workflow_protected(t,fk.relation::regclass,child,seen);
      IF why IS NOT NULL THEN RETURN why; END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_workflow_archive_reason(t uuid, k text, i uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v jsonb; tab regclass;
BEGIN
  tab:=va_workflow_table(k);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',tab) INTO v USING t,i;
  IF v IS NULL THEN RETURN 'not_found'; END IF;
  IF k='skr' AND v->>'is_default'='true' THEN RETURN 'system_record'; END IF;
  IF k='bank_account' AND v->>'is_cash'='true' THEN RETURN 'system_record'; END IF;
  IF k='contact' AND EXISTS(SELECT 1 FROM contact_type_links WHERE tenant_id=t AND contact_id=i AND type='own') THEN RETURN 'system_record'; END IF;
  IF k='number_range' AND (v->>'current')::bigint>0 THEN RETURN 'issued_number_range'; END IF;
  RETURN va_workflow_protected(t,tab,v);
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_workflow_delete_reason(t uuid, k text, i uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v jsonb; tab regclass; fk record; used boolean; why text;
BEGIN

  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) INTO v USING t,i;
  IF v IS NULL THEN RETURN 'not_found'; END IF;
  -- Entfernte Datensätze sind Archivbestand; es gibt keinen zweiten Löschweg.
  IF va_workflow_is_removed(t,k,i) THEN RETURN 'archived'; END IF;
  IF k NOT IN ('booking','invoice','document') THEN
    IF k IN ('closing','filing') THEN RETURN 'retained_snapshot'; END IF;
    IF k='invoice_template' THEN RETURN 'retained_identity'; END IF;
    why:=va_workflow_archive_reason(t,k,i);
    IF why IS NOT NULL THEN RETURN why; END IF;
    tab:=va_workflow_table(k);
    -- No implicit CASCADE/SET NULL into another record, including unknown FKs.
    FOR fk IN
      SELECT c.oid,r.oid AS relation,r.relnamespace,r.relrowsecurity,r.relforcerowsecurity,
        string_agg(format('r.%I::text=($1->>%L)',a.attname,b.attname),' AND ' ORDER BY key.position) AS predicate
      FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
      CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY key(source,target,position)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=key.source
      JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=key.target
      WHERE c.contype='f' AND c.confrelid=tab GROUP BY c.oid,r.oid
    LOOP
      IF fk.relrowsecurity OR fk.relforcerowsecurity OR NOT has_schema_privilege(fk.relnamespace,'USAGE')
        OR NOT has_table_privilege(fk.relation,'SELECT') THEN RETURN 'unverifiable_reference'; END IF;
      EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s r WHERE %s)',fk.relation::regclass,fk.predicate) INTO used USING v;
      IF used THEN RETURN 'protected_reference'; END IF;
    END LOOP;
    IF EXISTS(SELECT 1 FROM audit_events r WHERE r.tenant_id=t
      AND NOT (r.entity IN (k,(SELECT relname FROM pg_class WHERE oid=tab)) AND r.entity_id=i)
      AND (jsonb_path_exists(r.before,'$.** ? (@ == $id)',jsonb_build_object('id',i::text))
        OR jsonb_path_exists(r.after,'$.** ? (@ == $id)',jsonb_build_object('id',i::text)))) THEN
      RETURN 'retained_evidence'; END IF;
    RETURN NULL;
  END IF;
  IF k='booking' THEN
    IF v->>'journal_draft_version' IS NOT NULL OR EXISTS(SELECT 1 FROM bookings c
      WHERE c.tenant_id=t AND c.journal_draft_version='period-lock-v1'
        AND (c.tax_source_booking_id=i OR c.parent_booking_id=i)) THEN RETURN 'generated_draft'; END IF;
    -- Nur echte, nie festgeschriebene Kopf-Entwürfe ohne Kinder und ohne
    -- festgeschriebene oder fachlich verwendete Herkünfte. Archived Kinder
    -- blockieren ebenfalls: ihr Wächter verbietet jede Kaskade.
    IF v->>'status' IS DISTINCT FROM 'draft' OR v->>'posted_at' IS NOT NULL THEN RETURN 'posted_booking'; END IF;
    IF v->>'reversal_of' IS NOT NULL OR v->>'reversed_by' IS NOT NULL
      OR v->>'tax_source_booking_id' IS NOT NULL THEN RETURN 'posted_booking'; END IF;
    IF EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=t AND c.parent_booking_id=i) THEN
      RETURN 'has_children'; END IF;
    IF EXISTS(SELECT 1 FROM bank_transactions r WHERE r.tenant_id=t AND r.booking_id=i)
      OR v->>'invoice_id' IS NOT NULL OR v->>'invoice_payment_id' IS NOT NULL
      OR v->>'invoice_correction_id' IS NOT NULL OR v->>'monthly_service_event_id' IS NOT NULL
      OR EXISTS(SELECT 1 FROM invoice_payments r WHERE r.tenant_id=t AND r.booking_id=i)
      OR EXISTS(SELECT 1 FROM booking_capital_classifications r WHERE r.tenant_id=t AND r.booking_id=i)
      OR EXISTS(SELECT 1 FROM invoice_service_events r WHERE r.tenant_id=t AND r.source_bank_id=i)
      OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t
        AND (r.sale_revenue_booking_id=i OR r.depreciation_booking_id=i OR r.residual_booking_id=i))
      OR EXISTS(SELECT 1 FROM assets r WHERE r.tenant_id=t AND r.booking_id=i)
      -- Ein verknüpfter Beleg, der als Monatsleistungsnachweis dient, wird
      -- vom Monatswächter geschützt; der Purge darf ihn nicht berühren.
      OR EXISTS(SELECT 1 FROM booking_documents bd JOIN invoice_service_events se
        ON se.tenant_id=bd.tenant_id AND se.document_id=bd.document_id
        WHERE bd.tenant_id=t AND bd.booking_id=i) THEN
      RETURN 'final_use'; END IF;
    RETURN NULL;
  END IF;
  IF k='invoice' THEN
    -- Ausgestellte oder versandte Rechnungen/Angebote bleiben im Korrekturweg.
    IF va_workflow_invoice_issued(t,v) THEN RETURN 'issued_invoice'; END IF;
    -- Eine vorbereitete Steueranmeldung am Entwurf ist meldefähiger Zustand.
    IF v->>'pending_tax' IS NOT NULL THEN RETURN 'final_use'; END IF;
    IF EXISTS(SELECT 1 FROM invoices r WHERE r.tenant_id=t AND r.source_quote_id=i) THEN
      RETURN 'quote_in_use'; END IF;
    IF EXISTS(SELECT 1 FROM bookings r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_payments r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_attachments r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_corrections r WHERE r.tenant_id=t AND r.original_invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_refunds r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_service_contracts r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_service_events r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_tax_supplements r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_tax_supplement_attempts r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM invoice_pending_tax_attempts r WHERE r.tenant_id=t AND r.invoice_id=i)
      OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t AND r.sale_invoice_id=i) THEN
      RETURN 'final_use'; END IF;
    -- Gesendete Erinnerungen bleiben Historie; archivierte Entwurfs-Erinnerungen
    -- sind Archivbestand und dürfen nicht kaskadiert werden.
    IF EXISTS(SELECT 1 FROM reminders r WHERE r.tenant_id=t AND r.invoice_id=i AND r.sent_at IS NOT NULL) THEN
      RETURN 'sent_record'; END IF;
    IF EXISTS(SELECT 1 FROM reminders r WHERE r.tenant_id=t AND r.invoice_id=i
      AND va_workflow_is_removed(t,'reminder',r.id)) THEN
      RETURN 'has_children'; END IF;
    RETURN NULL;
  END IF;
  -- Nur gewöhnliche Belege; Bankquellen und Rechnungsanhänge bleiben Originale.
  IF v->>'kind' IS DISTINCT FROM 'document' THEN RETURN 'document_bank_source'; END IF;
  IF EXISTS(SELECT 1 FROM bank_sources r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM booking_documents r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM booking_evidence r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM booking_capital_classifications r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM invoice_attachments r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM invoice_corrections r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM invoice_refunds r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM invoice_service_contracts r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM invoice_service_events r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t AND r.document_id=i) THEN
    RETURN 'retained_evidence'; END IF;
  -- Fremde Auditzeilen nennen den Beleg weiter. Eigene create/update-Ereignisse
  -- des Belegs zählen nicht als Verwendung; das entspricht der bisherigen
  -- Löschfreigabe vor diesem Purge.
  IF EXISTS(SELECT 1 FROM audit_events r WHERE r.tenant_id=t
      AND NOT (r.entity='document' AND r.entity_id=i AND r.action IN ('create','update'))
      AND NOT (
        ((r.entity='booking_document' AND r.action IN ('booking_document.db.insert','booking_document.db.delete'))
          OR (r.entity='booking_evidence' AND r.action IN ('booking_evidence.db.insert','booking_evidence.db.delete')
            AND COALESCE(r.before,r.after)->'booking_snapshot'->>'id'
              =COALESCE(r.before->>'booking_id',r.after->>'booking_id')))
        AND NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t
          AND b.id::text=COALESCE(r.before->>'booking_id',r.after->>'booking_id'))
        AND EXISTS(SELECT 1 FROM audit_events d WHERE d.tenant_id=t AND d.entity='booking'
          AND d.entity_id::text=COALESCE(r.before->>'booking_id',r.after->>'booking_id')
          AND d.action IN ('booking.purge','booking.delete')
          AND d.before->>'status'='draft' AND d.before->>'posted_at' IS NULL
          AND (d.after->>'purged'='true' OR d.after->>'deleted'='true'))
        AND NOT EXISTS(SELECT 1 FROM audit_events h WHERE h.tenant_id=t AND h.entity='booking'
          AND h.entity_id::text=COALESCE(r.before->>'booking_id',r.after->>'booking_id')
          AND (h.before->>'status' IN ('posted','reversed')
            OR h.after->>'status' IN ('posted','reversed')
            OR h.before->>'posted_at' IS NOT NULL OR h.after->>'posted_at' IS NOT NULL)))
      AND (r.entity_id=i
        OR jsonb_path_exists(r.before,'$.** ? (@ == $id)',jsonb_build_object('id',i::text))
        OR jsonb_path_exists(r.after,'$.** ? (@ == $id)',jsonb_build_object('id',i::text)))) THEN
    RETURN 'retained_evidence'; END IF;
  -- Archivierte Abschluss-/Abgabeakten und Anlagenplan-Snapshots nennen die
  -- Datei weiter; ihre Originale bleiben erhalten.
  IF EXISTS(SELECT 1 FROM closing_records r WHERE r.tenant_id=t
      AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id || ($path != null && @ == $path))',
        jsonb_build_object('id',i::text,'path',v->>'path')))
    OR EXISTS(SELECT 1 FROM filing_records r WHERE r.tenant_id=t
      AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id || ($path != null && @ == $path))',
        jsonb_build_object('id',i::text,'path',v->>'path')))
    OR EXISTS(SELECT 1 FROM assets r WHERE r.tenant_id=t
      AND jsonb_path_exists(r.plan_snapshot,'$.** ? (@ == $id)',jsonb_build_object('id',i::text))) THEN
    RETURN 'retained_snapshot'; END IF;
  RETURN NULL;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_evidence_write_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE b bookings%ROWTYPE; d documents%ROWTYPE; actor text;
BEGIN
  IF TG_OP='DELETE' THEN
    -- A caller-controlled flag alone never authorizes standalone evidence loss.
    -- At transaction end the exact draft must be gone, with its purge audit.
    IF TG_WHEN='AFTER' THEN
      IF EXISTS(SELECT 1 FROM bookings WHERE tenant_id=OLD.tenant_id AND id=OLD.booking_id)
        OR NOT EXISTS(SELECT 1 FROM audit_events WHERE tenant_id=OLD.tenant_id
          AND entity='booking' AND entity_id=OLD.booking_id AND action IN ('booking.purge','booking.delete')
          AND before->>'status'='draft' AND before->>'posted_at' IS NULL
          AND (after->>'deleted'='true' OR after->>'purged'='true')) THEN
        RAISE EXCEPTION 'booking_evidence_immutable' USING ERRCODE='23514',DETAIL='retained_evidence';
      END IF;
      RETURN NULL;
    END IF;
    PERFORM journal_lock_tenant(OLD.tenant_id);
    PERFORM 1 FROM bookings WHERE tenant_id=OLD.tenant_id AND id=OLD.booking_id FOR UPDATE;
    IF va_workflow_delete_active()
      AND current_setting('vibe.delete_booking',true)=OLD.tenant_id::text||':'||OLD.booking_id::text
      AND va_workflow_delete_reason(OLD.tenant_id,'booking',OLD.booking_id) IS NULL THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'booking_evidence_immutable' USING ERRCODE='23514',DETAIL='retained_evidence'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.booking_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'booking_evidence_booking_missing' USING ERRCODE='23514'; END IF;
  SELECT * INTO d FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id FOR SHARE;
  IF NOT FOUND OR (NOT journal_restore_allowed() AND d.path='')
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
  IF NEW.kind='internal_exception' AND (NOT NEW.no_input_vat OR b.tax_amount<>0 OR (b.tax_rate_status='unknown' OR COALESCE(b.tax_rate,0)<>0 OR b.input_tax_deduction IN ('deductible','to-apportion','unknown'))
    OR EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id IN (b.coa_id,b.counter_coa_id) AND ((a.framework='04' AND a.number ~ '^140[0-9]$') OR (a.framework='03' AND a.number ~ '^157[0-9]$')))) THEN
    RAISE EXCEPTION 'booking_internal_evidence_no_vat' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_delete_workflow_record(t uuid, k text, i uuid, a text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v jsonb; why text; previous_booking text;
BEGIN
  PERFORM journal_lock_tenant(t);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',va_workflow_table(k))
    INTO v USING t,i;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  -- Lock the relation before catalog admission.
  EXECUTE format('LOCK TABLE %s IN ROW EXCLUSIVE MODE',va_workflow_table(k));
  why:=va_workflow_delete_reason(t,k,i);
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'workflow_delete_blocked' USING ERRCODE='23514',DETAIL=why;
  END IF;
  PERFORM set_config('vibe.delete','on',true);
  IF k='booking' THEN
    -- Delete evidence first, so the immutable link guard needs no exception.
    -- The existing audit trigger retains its complete before-image atomically.
    previous_booking := current_setting('vibe.delete_booking',true);
    PERFORM set_config('vibe.delete_booking',t::text||':'||i::text,true);
    DELETE FROM booking_evidence WHERE tenant_id=t AND booking_id=i;
    PERFORM set_config('vibe.delete_booking',COALESCE(previous_booking,''),true);
    DELETE FROM booking_documents WHERE tenant_id=t AND booking_id=i;
    DELETE FROM bookings WHERE tenant_id=t AND id=i;
  ELSIF k='invoice' THEN
    -- Draft requests, Anlagen und ungesendete Erinnerungen gehören zum Entwurf;
    -- ihre Wächter geben den Purge-DELETE über das Flag frei.
    DELETE FROM invoice_required_field_requests WHERE tenant_id=t AND invoice_id=i;
    DELETE FROM invoice_attachments WHERE tenant_id=t AND invoice_id=i;
    DELETE FROM reminders WHERE tenant_id=t AND invoice_id=i AND sent_at IS NULL;
    DELETE FROM invoices WHERE tenant_id=t AND id=i;
  ELSE
    EXECUTE format('DELETE FROM %s WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) USING t,i;
  END IF;
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
  VALUES(gen_random_uuid(),t,clock_timestamp(),COALESCE(NULLIF(btrim(a),''),'unknown'),
    k||'.delete',
    k,i,'Endgültige Löschung eines nie festgeschriebenen Entwurfs',v,
    jsonb_build_object('id',i::text,'deleted',true,'path',v->>'path'));
  RETURN jsonb_build_object('deleted',true,'id',i::text,'path',COALESCE(v->>'path',''));
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_workflow_delete_state(t uuid, k text, i uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v jsonb; why text;
BEGIN
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) INTO v USING t,i;
  IF v IS NULL THEN RETURN jsonb_build_object('exists',false,'deleted',false,'can_delete',false,'delete_block_reason','not_found'); END IF;
  IF va_workflow_is_removed(t,k,i) THEN
    RETURN jsonb_build_object('exists',true,'deleted',false,'can_delete',false,'delete_block_reason','archived');
  END IF;
  why:=va_workflow_delete_reason(t,k,i);
  RETURN jsonb_build_object('exists',true,'deleted',false,'can_delete',why IS NULL,'delete_block_reason',why);
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_workflow_removal_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE tab regclass; v jsonb; why text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'workflow_history_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  tab:=va_workflow_table(NEW.entity_kind);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',tab) INTO v USING NEW.tenant_id,NEW.entity_id;
  IF v IS NULL THEN RAISE EXCEPTION 'workflow_target_missing' USING ERRCODE='23503'; END IF;
  -- Exact authenticated backup restore inserts markers after retained targets.
  IF TG_OP='INSERT' AND journal_restore_allowed() THEN RETURN NEW; END IF;
  IF NEW.entity_kind<>'booking' OR NOT EXISTS(SELECT 1 FROM bank_transactions bt
    WHERE bt.tenant_id=NEW.tenant_id AND bt.booking_id=NEW.entity_id AND bt.status='imported') THEN
    RAISE EXCEPTION 'archive_operation_removed' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW.tenant_id,NEW.entity_kind,NEW.entity_id) IS DISTINCT FROM ROW(OLD.tenant_id,OLD.entity_kind,OLD.entity_id) THEN RAISE EXCEPTION 'workflow_identity_immutable' USING ERRCODE='23514'; END IF;
    IF OLD.restored_at IS NULL AND NEW.restored_at IS NOT NULL THEN
      IF NEW.entity_kind<>'booking' OR v->>'type'<>'bank' OR v->>'status'<>'draft'
        OR (to_jsonb(NEW)-ARRAY['restored_at','restored_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['restored_at','restored_by'])
        OR NOT EXISTS(SELECT 1 FROM bank_transactions b WHERE b.tenant_id=NEW.tenant_id AND b.booking_id=NEW.entity_id AND b.status='imported') THEN
        RAISE EXCEPTION 'workflow_restore_forbidden' USING ERRCODE='23514'; END IF;
      why:=va_workflow_archive_reason(NEW.tenant_id,NEW.entity_kind,NEW.entity_id);
      IF why IS NOT NULL THEN RAISE EXCEPTION 'workflow_restore_blocked' USING ERRCODE='23514',DETAIL=why; END IF;
      NEW.restored_at:=clock_timestamp(); RETURN NEW;
    END IF;
    IF OLD.restored_at IS NULL OR NEW.restored_at IS NOT NULL THEN RAISE EXCEPTION 'workflow_history_immutable' USING ERRCODE='23514'; END IF;
  ELSIF NEW.restored_at IS NOT NULL THEN RAISE EXCEPTION 'workflow_restore_forbidden' USING ERRCODE='23514'; END IF;
  why:=va_workflow_archive_reason(NEW.tenant_id,NEW.entity_kind,NEW.entity_id);
  IF why IS NOT NULL THEN RAISE EXCEPTION 'workflow_removal_blocked' USING ERRCODE='23514',DETAIL=why; END IF;
  NEW.archived_at:=clock_timestamp(); NEW.original_state:=v; NEW.restored_at:=NULL; NEW.restored_by:=NULL;
  -- Detach only active draft children. Originals, siblings and their links stay.
  IF NEW.entity_kind='booking' THEN
    UPDATE bookings b SET parent_booking_id=CASE WHEN b.parent_booking_id=NEW.entity_id THEN NULL ELSE b.parent_booking_id END,
      updated_at=clock_timestamp()
      WHERE b.tenant_id=NEW.tenant_id AND b.parent_booking_id=NEW.entity_id AND b.status='draft'
        AND NOT va_workflow_is_removed(b.tenant_id,'booking',b.id);
  END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_workflow_removal_state(t uuid, k text, i uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE r workflow_removals%ROWTYPE; why text;
BEGIN
  SELECT * INTO r FROM workflow_removals WHERE tenant_id=t AND entity_kind=k AND entity_id=i;
  why:=CASE WHEN r.entity_id IS NOT NULL AND r.restored_at IS NULL THEN 'archived' ELSE va_workflow_archive_reason(t,k,i) END;
  RETURN jsonb_build_object('exists',why IS DISTINCT FROM 'not_found','archived',r.entity_id IS NOT NULL AND r.restored_at IS NULL,
    'archived_at',CASE WHEN r.restored_at IS NULL THEN r.archived_at ELSE NULL END,'can_delete',va_workflow_delete_reason(t,k,i) IS NULL,
        'delete_block_reason',va_workflow_delete_reason(t,k,i));
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.va_withdraw_imported_booking(t uuid, k text, i uuid, a text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE tab regclass; v jsonb;
BEGIN
  PERFORM journal_lock_tenant(t);
  IF k<>'booking' OR NOT EXISTS(SELECT 1 FROM bookings b JOIN bank_transactions bt
    ON bt.tenant_id=b.tenant_id AND bt.booking_id=b.id
    WHERE b.tenant_id=t AND b.id=i AND b.type='bank' AND bt.status='imported') THEN
    RAISE EXCEPTION 'import_withdrawal_only' USING ERRCODE='23514',DETAIL='protected_reference';
  END IF;
  tab:=va_workflow_table(k);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',tab) INTO v USING t,i;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  IF NOT va_workflow_is_removed(t,k,i) THEN
    INSERT INTO workflow_removals(tenant_id,entity_kind,entity_id,actor,original_state) VALUES(t,k,i,a,v)
      ON CONFLICT(tenant_id,entity_kind,entity_id) DO UPDATE SET actor=excluded.actor,restored_at=NULL,restored_by=NULL;
  END IF;
  RETURN va_workflow_removal_state(t,k,i);
END $function$;
--> statement-breakpoint
ALTER FUNCTION asset_disposal_link_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION banking_account_link_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION banking_connection_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION banking_import_evidence_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION banking_original_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION banking_run_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION banking_source_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION banking_transaction_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_acquisition_cost(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_bank_lifecycle(b bookings, cutoff date) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_document_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_link_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_owner(t uuid, actor text) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_policy_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_post_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_snapshot(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_status(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_valid(e booking_evidence) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_evidence_write_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_tax_capture_valid(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_tax_component_plan(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_tax_components_valid(s bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_tax_context_valid(ctx jsonb) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_tax_fields(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION booking_tax_post_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION capital_classification_eligible(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION capital_classification_journal_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION capital_classification_snapshot(b bookings, e booking_evidence) SET TimeZone TO 'UTC'
--> statement-breakpoint
ALTER FUNCTION capital_classification_snapshot(b bookings, e booking_evidence) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION capital_classification_valid(c booking_capital_classifications) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION capital_classification_write_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION closing_capture_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION closing_capture_reviewed(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION closing_capture_sources(t uuid, y integer) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION closing_lock_sources() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION closing_monthly_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION closing_monthly_report(t uuid, y integer) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_original_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_payment_terms_valid(value jsonb, reusable boolean) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_pending_tax_delivery_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_pending_tax_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_pending_tax_item_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_pending_tax_relations_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_required_fields_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION invoice_template_identity_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_begin_restore(reason text) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_booking_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_booking_json(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_disposal_booking_json(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_document_link_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_generated_document_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_generated_link_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_generated_source_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_lock_tenant(t uuid) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_number_allocation_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_number_range_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_period_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_period_lock_transition(before_row bookings, after_row bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_period_lock_write_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_protected_draft(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_reject_mutation() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_restore_allowed() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_restore_audit_observation() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_reversal_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_reversal_source_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_row_audit() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION journal_source_ready(b bookings) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION masterdata_bank_number_used(t uuid, account_number text) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION masterdata_contact_child_audit() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION masterdata_contact_child_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION masterdata_referenced(target regclass, target_id uuid) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION masterdata_write_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_account_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_bank_alias_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_bank_claim_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_bank_link_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_journal_complete() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_pair(item text, day text, debit text, credit text, amount bigint) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_payment_complete() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_ratio(a bigint, n bigint, d bigint) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_source_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_transition_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION monthly_service_write_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION tax_supplement_delivery_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION tax_supplement_write_guard() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_delete_workflow_record(t uuid, k text, i uuid, a text) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_restore_workflow_record(t uuid, k text, i uuid, a text) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_withdraw_imported_booking(t uuid, k text, i uuid, a text) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_workflow_archive_reason(t uuid, k text, i uuid) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_workflow_delete_active() SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_workflow_delete_reason(t uuid, k text, i uuid) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_workflow_delete_state(t uuid, k text, i uuid) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
ALTER FUNCTION va_workflow_invoice_issued(t uuid, v jsonb) SET search_path TO public, pg_catalog, pg_temp
--> statement-breakpoint
DROP TRIGGER IF EXISTS booking_documents_generated_guard ON booking_documents
--> statement-breakpoint
CREATE TRIGGER booking_documents_generated_guard BEFORE DELETE OR UPDATE ON public.booking_documents FOR EACH ROW EXECUTE FUNCTION journal_generated_link_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS booking_evidence_delete_audit ON booking_evidence
--> statement-breakpoint
CREATE TRIGGER booking_evidence_delete_audit AFTER DELETE ON public.booking_evidence FOR EACH ROW EXECUTE FUNCTION journal_row_audit('booking_evidence');
--> statement-breakpoint
DROP TRIGGER IF EXISTS booking_evidence_delete_complete ON booking_evidence
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER booking_evidence_delete_complete AFTER DELETE ON public.booking_evidence DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking_evidence_write_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS booking_evidence_generated_guard ON booking_evidence
--> statement-breakpoint
CREATE TRIGGER booking_evidence_generated_guard BEFORE DELETE OR UPDATE ON public.booking_evidence FOR EACH ROW EXECUTE FUNCTION journal_generated_link_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS bookings_generated_source_guard ON bookings
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER bookings_generated_source_guard AFTER INSERT OR UPDATE ON public.bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_generated_source_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS bookings_period_lock_write_guard ON bookings
--> statement-breakpoint
CREATE TRIGGER bookings_period_lock_write_guard BEFORE INSERT OR DELETE OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION journal_period_lock_write_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS documents_generated_draft_guard ON documents
--> statement-breakpoint
CREATE TRIGGER documents_generated_draft_guard BEFORE DELETE OR UPDATE ON public.documents FOR EACH ROW EXECUTE FUNCTION journal_generated_document_guard();
