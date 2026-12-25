-- Dateien liegen nur noch im Dokumentenspeicher. Die Datenbank kennt Pfad,
-- SHA-256, Groesse und Typ. Diese Migration aendert nur das Schema: neue Tabelle
-- fuer ausgestellte Dateien, Bytespalten duerfen leer sein, Regeln pruefen Hash,
-- Groesse und Verweis statt der Bytes. Vorhandene Bytes bleiben stehen; sie
-- zieht der Befehl files:move um. Bis dahin liefert die API beide Formen aus.
CREATE TABLE IF NOT EXISTS "stored_files" (
	"tenant_id" uuid NOT NULL,
	"sha256" text NOT NULL,
	"bytes" bigint NOT NULL,
	"media_type" text NOT NULL,
	"path" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stored_files_tenant_id_sha256_pk" PRIMARY KEY("tenant_id","sha256"),
	CONSTRAINT "stored_files_path_unique" UNIQUE("path"),
	CONSTRAINT "stored_files_sha256_check" CHECK ("stored_files"."sha256" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "stored_files_bytes_check" CHECK ("stored_files"."bytes" > 0),
	CONSTRAINT "stored_files_path_check" CHECK ("stored_files"."path" <> '')
);
--> statement-breakpoint
ALTER TABLE "invoice_tax_supplements" DROP CONSTRAINT IF EXISTS "invoice_tax_supplements_finalized_pdf_b64_check";--> statement-breakpoint
ALTER TABLE "invoice_service_contracts" DROP CONSTRAINT IF EXISTS "invoice_service_contracts_check";--> statement-breakpoint
ALTER TABLE "invoice_service_events" DROP CONSTRAINT IF EXISTS "invoice_service_events_check2";--> statement-breakpoint
ALTER TABLE "closing_documents" DROP CONSTRAINT IF EXISTS "closing_documents_check";--> statement-breakpoint
ALTER TABLE "closing_documents" DROP CONSTRAINT IF EXISTS "closing_documents_check1";--> statement-breakpoint
ALTER TABLE "invoice_corrections" DROP CONSTRAINT IF EXISTS "invoice_corrections_pdf_hash";--> statement-breakpoint
ALTER TABLE "invoice_corrections" DROP CONSTRAINT IF EXISTS "invoice_corrections_xml_hash";--> statement-breakpoint
ALTER TABLE "invoice_corrections" ALTER COLUMN "finalized_pdf_b64" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_tax_supplements" ALTER COLUMN "finalized_pdf_b64" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_service_contracts" ALTER COLUMN "content_base64" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_service_events" ALTER COLUMN "content_base64" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "booking_evidence" ALTER COLUMN "content_base64" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "closing_documents" ALTER COLUMN "content_base64" DROP NOT NULL;--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='stored_files'::regclass AND conname='stored_files_tenant_id_tenants_id_fk') THEN
    ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_events_record_idx" ON "audit_events" USING btree ("tenant_id","entity_id","occurred_at","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_events_mentions_idx" ON "audit_events" USING gin ((coalesce(jsonb_path_query_array("before",'$.** ? (@ like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")'),'[]'::jsonb) || coalesce(jsonb_path_query_array("after",'$.** ? (@ like_regex "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")'),'[]'::jsonb)));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_documents_document_idx" ON "booking_documents" USING btree ("tenant_id","document_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bookings_tenant_date_idx" ON "bookings" USING btree ("tenant_id","booking_date","id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "bookings_invoice_idx" ON "bookings" USING btree ("tenant_id","invoice_id") WHERE "bookings"."invoice_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "booking_evidence_document_idx" ON "booking_evidence" USING btree ("tenant_id","document_id");
--> statement-breakpoint
-- Der Nachweis verweist auf das Dokument; eine Kopie gibt es nicht mehr.
CREATE OR REPLACE FUNCTION public.booking_evidence_valid(e booking_evidence)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT EXISTS(SELECT 1 FROM documents d JOIN booking_documents l ON l.tenant_id=d.tenant_id AND l.document_id=d.id
    WHERE d.tenant_id=e.tenant_id AND d.id=e.document_id AND l.booking_id=e.booking_id
      AND d.content_sha256=e.document_sha256 AND d.bytes=e.document_bytes
      AND d.path<>'')
$function$;
--> statement-breakpoint
-- Eine PDF-Rechnung ohne XML erkennt man am fehlenden XML-Hash.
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
    OR (b.posting_kind IN ('invoice-revenue','invoice-vat') AND EXISTS(SELECT 1 FROM invoices i WHERE i.tenant_id=b.tenant_id AND i.id=b.invoice_id AND i.status<>'draft' AND i.pdf_sha256 IS NOT NULL AND (i.xml_sha256 IS NOT NULL OR (i.invoice_format='pdf' AND i.pdf_business_case='domestic-standard' AND i.pdf_recipient_consent AND i.xml_sha256 IS NULL))))
    OR (b.posting_kind IN ('invoice-payment','invoice-overpayment','invoice-vat-transfer') AND EXISTS(SELECT 1 FROM invoice_payments p WHERE p.tenant_id=b.tenant_id AND p.id=b.invoice_payment_id AND p.invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability') AND EXISTS(SELECT 1 FROM invoice_corrections c WHERE c.tenant_id=b.tenant_id AND c.id=b.invoice_correction_id AND c.original_invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-refund','invoice-refund-vat','invoice-overpayment-refund') AND EXISTS(SELECT 1 FROM invoice_refunds r WHERE r.tenant_id=b.tenant_id AND r.id=b.invoice_refund_id AND r.invoice_id=b.invoice_id))
    OR (b.posting_kind='asset-depreciation' AND EXISTS(SELECT 1 FROM asset_depreciations a WHERE a.tenant_id=b.tenant_id AND a.booking_id=b.id))
    OR (b.posting_kind IN ('asset-disposal-depreciation','asset-disposal-residual') AND EXISTS(SELECT 1 FROM asset_disposals a WHERE a.tenant_id=b.tenant_id AND CASE WHEN b.posting_kind='asset-disposal-depreciation' THEN a.depreciation_booking_id ELSE a.residual_booking_id END=b.id))
) END
$function$;
--> statement-breakpoint
-- Das Protokoll nennt Hash und Groesse, keine Dateibytes. Alte Zeilen bleiben.
CREATE OR REPLACE FUNCTION public.journal_row_audit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE previous jsonb; following jsonb; value jsonb; entity_name text;
BEGIN
  previous := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD)-ARRAY['content_base64','finalized_pdf_b64','finalized_xml','pdf_b64'] END;
  following := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW)-ARRAY['content_base64','finalized_pdf_b64','finalized_xml','pdf_b64'] END;
  value := COALESCE(following, previous);
  entity_name := TG_ARGV[0];
  INSERT INTO audit_events (id, tenant_id, occurred_at, actor, action, entity, entity_id, reason, before, after)
  VALUES (gen_random_uuid(), (value->>'tenant_id')::uuid, clock_timestamp(),
    COALESCE(NULLIF(current_setting('vibe.actor', true), ''), current_user),
    entity_name || '.db.' || lower(TG_OP),
    entity_name, COALESCE(value->>'id', value->>'booking_id')::uuid,
    COALESCE(NULLIF(current_setting('vibe.reason', true), ''), value->>'note', 'database write'),
    previous, following);
  RETURN NULL;
END;
$function$;
--> statement-breakpoint
-- Abschlussquellen nennen ausgestellte Dateien ueber ihren Hash.
CREATE OR REPLACE FUNCTION public.closing_extra_sources(t uuid, y integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE result jsonb; disposals jsonb := '[]'::jsonb;
BEGIN
 -- Migration 0023 is additive and comes later. Resolve its relation at runtime
 -- so this migration also applies to an upgrade without disabling guards.
 IF to_regclass('asset_disposals') IS NOT NULL THEN
   EXECUTE 'SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.id),''[]''::jsonb) FROM asset_disposals d WHERE d.tenant_id=$1 AND d.disposed_at<=make_date($2,12,31)' INTO disposals USING t,y;
 END IF;
 SELECT jsonb_build_object('asset_disposals',disposals,
 'invoices',COALESCE((SELECT jsonb_agg(to_jsonb(i)-ARRAY['finalized_pdf_b64','finalized_xml'] ORDER BY i.id) FROM invoices i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_id=i.id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb),
 'invoice_items',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoice_items i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_id=i.invoice_id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb),
 'invoice_corrections',COALESCE((SELECT jsonb_agg(to_jsonb(i)-ARRAY['finalized_pdf_b64','finalized_xml'] ORDER BY i.id) FROM invoice_corrections i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_correction_id=i.id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb)) INTO result;
 RETURN result;
END;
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
BEGIN
  FOR c IN SELECT * FROM invoice_service_contracts WHERE tenant_id=t ORDER BY invoice_id LOOP
    SELECT jsonb_build_object(
      'id',i.id,'number',i.number,'issue_date',i.issue_date,'delivery_date',i.delivery_date,
      'due_date',i.due_date,'payment_terms',i.payment_terms,'seller_snapshot',i.seller_snapshot,
      'buyer_snapshot',i.buyer_snapshot,'net_total',i.net_total::text,'tax_total',i.tax_total::text,
      'gross_total',i.gross_total::text,'document_type',i.document_type,'invoice_format',i.invoice_format,
      'pdf_business_case',i.pdf_business_case,'pdf_recipient_consent',i.pdf_recipient_consent,
      'pdf_sha256',i.pdf_sha256,
      'xml_sha256',i.xml_sha256)
    INTO invoice FROM invoices i WHERE i.tenant_id=t AND i.id=c.invoice_id;
    events := '[]'; state := c.initial_state;
    FOR e IN SELECT * FROM invoice_service_events WHERE tenant_id=t AND invoice_id=c.invoice_id ORDER BY version LOOP
      -- Drizzle raw queries return PostgreSQL timestamp text, not JSON's ISO T.
      events := events || jsonb_build_array((to_jsonb(e)-'content_base64')||jsonb_build_object('created_at',e.created_at::text));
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
    IF invoice->>'pdf_sha256' IS NULL THEN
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
      'booking_evidence',COALESCE((SELECT jsonb_agg(to_jsonb(r)-'content_base64' ORDER BY r.id) FROM reviews r),'[]'),
      'document_links',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.booking_id,d.document_id) FROM links d),'[]'),
      'documents',COALESCE((SELECT jsonb_agg(to_jsonb(d)-'path' ORDER BY d.id) FROM documents d WHERE d.tenant_id=t AND d.id IN (
        SELECT c.document_id UNION SELECT document_id FROM ev UNION SELECT document_id FROM links UNION SELECT document_id FROM reviews)),'[]'),
      'accounts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'framework',a.framework,'number',a.number,'name',a.name) ORDER BY a.id)
        FROM chart_of_accounts a WHERE a.tenant_id=t AND a.id IN (SELECT value::uuid FROM jsonb_each_text(c.account_ids) UNION SELECT coa_id FROM banks)),'[]')
    ) INTO related;
    sources := sources || jsonb_build_array(jsonb_build_object('contract',(to_jsonb(c)-'content_base64')||jsonb_build_object('created_at',c.created_at::text),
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
-- Ausgestellt ist, was einen Datei-Hash hat.
CREATE OR REPLACE FUNCTION public.va_workflow_invoice_issued(t uuid, v jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT COALESCE(v->>'status','') NOT IN ('draft','cancelled')
    OR v->>'xml_sha256' IS NOT NULL OR v->>'pdf_sha256' IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM audit_events a WHERE a.tenant_id=t AND a.entity_id::text=v->>'id'
        AND a.entity IN ('invoice','quote') AND (
          a.action IN ('invoice.finalize','invoice.send','quote.send')
          OR a.before->>'status' IN ('final','sent','paid','partial','overdue','accepted','declined','expired')
          OR a.after->>'status' IN ('final','sent','paid','partial','overdue','accepted','declined','expired')
        )
    )
$function$;
--> statement-breakpoint
-- Auch Abschluss- und Abgabeunterlagen halten ihren Beleg fest.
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
    OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM closing_documents r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM filing_events r WHERE r.tenant_id=t AND r.document_id=i) THEN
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
