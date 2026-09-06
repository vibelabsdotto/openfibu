-- Versioned annual-close PREPARATION, not completed HGB accounts or E-Bilanz.
CREATE FUNCTION closing_canonical_json(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE jsonb_typeof(value)
    WHEN 'object' THEN '{' || COALESCE((SELECT string_agg(to_jsonb(key)::text || ':' || closing_canonical_json(v), ',' ORDER BY key COLLATE "C") FROM jsonb_each(value) e(key,v)), '') || '}'
    WHEN 'array' THEN '[' || COALESCE((SELECT string_agg(closing_canonical_json(v), ',' ORDER BY n) FROM jsonb_array_elements(value) WITH ORDINALITY e(v,n)), '') || ']'
    WHEN 'number' THEN trim_scale(value::text::numeric)::text
    ELSE value::text END
$$;

CREATE FUNCTION closing_extra_sources(t uuid,y integer) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE result jsonb; disposals jsonb := '[]'::jsonb;
BEGIN
 -- Migration 0023 is additive and comes later. Resolve its relation at runtime
 -- so this migration also applies to an upgrade without disabling guards.
 IF to_regclass('asset_disposals') IS NOT NULL THEN
   EXECUTE 'SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.id),''[]''::jsonb) FROM asset_disposals d WHERE d.tenant_id=$1 AND d.disposed_at<=make_date($2,12,31)' INTO disposals USING t,y;
 END IF;
 SELECT jsonb_build_object('asset_disposals',disposals,
 'invoices',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoices i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_id=i.id AND b.type='entry' AND b.status IN ('posted','legacy','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb),
 'invoice_items',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoice_items i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_id=i.invoice_id AND b.type='entry' AND b.status IN ('posted','legacy','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb),
 'invoice_corrections',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoice_corrections i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_correction_id=i.id AND b.type='entry' AND b.status IN ('posted','legacy','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb)) INTO result;
 RETURN result;
END;
$$;
CREATE FUNCTION closing_lock_sources() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 LOCK TABLE bookings,chart_of_accounts,assets,asset_depreciations,asset_categories,booking_documents,documents,invoices,invoice_items,invoice_corrections IN SHARE MODE;
 IF to_regclass('asset_disposals') IS NOT NULL THEN EXECUTE 'LOCK TABLE asset_disposals IN SHARE MODE'; END IF;
END;
$$;
-- All calculator inputs and joined evidence identities, bounded by the as-of
-- year. Drafts remain an explicit approval blocker, never a posted balance.
CREATE FUNCTION closing_live_sources(t uuid, y integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object(
  'bookings', COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','legacy','reversed')), '[]'::jsonb),
  'drafts', COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status='draft'), '[]'::jsonb),
  'accounts', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM chart_of_accounts c WHERE c.tenant_id=t), '[]'::jsonb),
  'assets', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM assets a WHERE a.tenant_id=t AND a.acquired_at<=make_date(y,12,31)), '[]'::jsonb),
  'depreciations', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.asset_id,d.year) FROM asset_depreciations d JOIN assets a ON a.tenant_id=d.tenant_id AND a.id=d.asset_id WHERE d.tenant_id=t AND d.year<=y AND a.acquired_at<=make_date(y,12,31)), '[]'::jsonb),
  'asset_categories', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM asset_categories c WHERE EXISTS(SELECT 1 FROM assets a WHERE a.tenant_id=t AND a.category_id=c.id AND a.acquired_at<=make_date(y,12,31))), '[]'::jsonb),
  'document_links', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.booking_id,d.document_id) FROM booking_documents d JOIN bookings b ON b.tenant_id=d.tenant_id AND b.id=d.booking_id WHERE d.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','legacy','reversed')), '[]'::jsonb),
  'documents', COALESCE((SELECT jsonb_agg(to_jsonb(d)-'path' ORDER BY d.id) FROM documents d WHERE d.tenant_id=t AND EXISTS(SELECT 1 FROM booking_documents bd JOIN bookings b ON b.tenant_id=bd.tenant_id AND b.id=bd.booking_id WHERE bd.tenant_id=t AND bd.document_id=d.id AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','legacy','reversed'))), '[]'::jsonb)
 ) || closing_extra_sources(t,y)
$$;
CREATE FUNCTION closing_lock(t uuid, y integer) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('transaction_isolation') <> 'read committed' THEN RAISE EXCEPTION 'closing_requires_read_committed' USING ERRCODE='23514'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('closing:' || t::text || ':' || y::text,0));
END;
$$;
CREATE TABLE closing_records (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants(id), year integer NOT NULL CHECK(year BETWEEN 1900 AND 9998),
 version integer NOT NULL CHECK(version>0), replaces_id uuid,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 2000), created_by text NOT NULL CHECK(length(btrim(created_by)) BETWEEN 1 AND 320),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), snapshot jsonb NOT NULL,
 snapshot_hash text NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'), source_hash text NOT NULL CHECK(source_hash ~ '^[a-f0-9]{64}$'),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,year,version), FOREIGN KEY(tenant_id,replaces_id) REFERENCES closing_records(tenant_id,id),
 CHECK ((snapshot->>'year')::integer IS NOT DISTINCT FROM year AND snapshot->>'tenant_id' IS NOT DISTINCT FROM tenant_id::text
   AND snapshot->>'artifact_type' IS NOT DISTINCT FROM 'annual-close-preparation'
   AND snapshot->'completed_hgb' IS NOT DISTINCT FROM 'false'::jsonb AND snapshot->'submission_ready' IS NOT DISTINCT FROM 'false'::jsonb
   AND snapshot->'taxonomy' IS NOT DISTINCT FROM 'null'::jsonb AND jsonb_typeof(snapshot->'blocking_issues') IS NOT DISTINCT FROM 'array'
   AND jsonb_typeof(snapshot->'sources'->'bookings') IS NOT DISTINCT FROM 'array'
   AND jsonb_typeof(snapshot->'decisions') IS NOT DISTINCT FROM 'array'),
 CHECK (snapshot_hash=encode(sha256(convert_to(closing_canonical_json(snapshot),'UTF8')),'hex'))
);
CREATE UNIQUE INDEX closing_one_root ON closing_records(tenant_id,year) WHERE replaces_id IS NULL;
CREATE UNIQUE INDEX closing_one_successor ON closing_records(tenant_id,replaces_id) WHERE replaces_id IS NOT NULL;
CREATE TABLE closing_sources (
 tenant_id uuid NOT NULL, closing_id uuid NOT NULL, booking_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,closing_id,booking_id),
 FOREIGN KEY(tenant_id,closing_id) REFERENCES closing_records(tenant_id,id),
 FOREIGN KEY(tenant_id,booking_id) REFERENCES bookings(tenant_id,id)
);
CREATE TABLE closing_documents (
 tenant_id uuid NOT NULL, closing_id uuid NOT NULL, document_id uuid NOT NULL,
 content_base64 text NOT NULL, content_sha256 text NOT NULL CHECK(content_sha256 ~ '^[a-f0-9]{64}$'),
 bytes integer NOT NULL CHECK(bytes BETWEEN 1 AND 26214400), metadata jsonb NOT NULL,
 PRIMARY KEY(tenant_id,closing_id,document_id),
 FOREIGN KEY(tenant_id,closing_id) REFERENCES closing_records(tenant_id,id), FOREIGN KEY(tenant_id,document_id) REFERENCES documents(tenant_id,id),
 CHECK(octet_length(decode(content_base64,'base64'))=bytes),
 CHECK(encode(sha256(decode(content_base64,'base64')),'hex')=content_sha256)
);
CREATE TABLE closing_events (
 id uuid PRIMARY KEY, tenant_id uuid NOT NULL, closing_id uuid NOT NULL,
 type text NOT NULL CHECK(type IN ('approved_preparation','rejected')), document_id uuid NOT NULL,
 reference text NOT NULL CHECK(length(btrim(reference)) BETWEEN 1 AND 200), note text NOT NULL CHECK(length(btrim(note)) BETWEEN 1 AND 2000),
 created_by text NOT NULL CHECK(length(btrim(created_by)) BETWEEN 1 AND 320), created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,closing_id), FOREIGN KEY(tenant_id,closing_id) REFERENCES closing_records(tenant_id,id),
 FOREIGN KEY(tenant_id,closing_id,document_id) REFERENCES closing_documents(tenant_id,closing_id,document_id)
);
CREATE FUNCTION closing_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous closing_records%ROWTYPE;
BEGIN
 PERFORM closing_lock_sources();
 PERFORM closing_lock(NEW.tenant_id,NEW.year);
 SELECT * INTO previous FROM closing_records WHERE tenant_id=NEW.tenant_id AND year=NEW.year ORDER BY version DESC LIMIT 1;
 IF (FOUND AND (NEW.replaces_id IS DISTINCT FROM previous.id OR NEW.version<>previous.version+1))
    OR (previous.id IS NULL AND (NEW.replaces_id IS NOT NULL OR NEW.version<>1)) THEN RAISE EXCEPTION 'closing_version_conflict' USING ERRCODE='23514'; END IF;
 IF NOT journal_restore_allowed() AND NEW.snapshot->'sources' IS DISTINCT FROM closing_live_sources(NEW.tenant_id,NEW.year) THEN RAISE EXCEPTION 'closing_stale' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER closing_records_guard BEFORE INSERT ON closing_records FOR EACH ROW EXECUTE FUNCTION closing_record_guard();
CREATE FUNCTION closing_source_set_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; frozen jsonb; expected uuid[]; actual uuid[];
BEGIN
 target:=COALESCE(to_jsonb(NEW)->>'closing_id',to_jsonb(NEW)->>'id')::uuid;
 SELECT snapshot INTO frozen FROM closing_records WHERE tenant_id=NEW.tenant_id AND id=target;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT COALESCE(array_agg((v->>'id')::uuid ORDER BY (v->>'id')::uuid),ARRAY[]::uuid[]) INTO expected FROM jsonb_array_elements(frozen->'sources'->'bookings') v;
 SELECT COALESCE(array_agg(booking_id ORDER BY booking_id),ARRAY[]::uuid[]) INTO actual FROM closing_sources WHERE tenant_id=NEW.tenant_id AND closing_id=target;
 IF expected IS DISTINCT FROM actual THEN RAISE EXCEPTION 'closing_sources_mismatch' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM closing_sources s JOIN bookings b ON b.tenant_id=s.tenant_id AND b.id=s.booking_id WHERE s.tenant_id=NEW.tenant_id AND s.closing_id=target AND (b.type<>'entry' OR b.status NOT IN ('posted','legacy','reversed') OR b.booking_date>make_date((frozen->>'year')::integer,12,31))) THEN RAISE EXCEPTION 'closing_sources_invalid' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER closing_records_sources AFTER INSERT ON closing_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION closing_source_set_guard();
CREATE CONSTRAINT TRIGGER closing_sources_complete AFTER INSERT ON closing_sources DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION closing_source_set_guard();
CREATE FUNCTION closing_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d documents%ROWTYPE;
BEGIN
 SELECT * INTO d FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id FOR SHARE;
 IF FOUND AND (d.quarantined OR d.content_sha256 IS DISTINCT FROM NEW.content_sha256 OR d.bytes IS DISTINCT FROM NEW.bytes) THEN RAISE EXCEPTION 'closing_evidence_invalid' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER closing_documents_valid BEFORE INSERT ON closing_documents FOR EACH ROW EXECUTE FUNCTION closing_document_guard();
CREATE FUNCTION closing_evidence_set_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid; frozen jsonb;
BEGIN
 target:=COALESCE(to_jsonb(NEW)->>'closing_id',to_jsonb(NEW)->>'id')::uuid;
 SELECT snapshot INTO frozen FROM closing_records WHERE tenant_id=NEW.tenant_id AND id=target;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(frozen->'originals') d WHERE NOT EXISTS(SELECT 1 FROM closing_documents e WHERE e.tenant_id=NEW.tenant_id AND e.closing_id=target AND e.document_id=(d->>'document_id')::uuid AND e.content_sha256=d->>'content_sha256' AND e.bytes=(d->>'bytes')::integer AND e.metadata=d->'metadata')) THEN RAISE EXCEPTION 'closing_evidence_missing' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(frozen->'decisions') d WHERE NOT EXISTS(SELECT 1 FROM closing_documents e WHERE e.tenant_id=NEW.tenant_id AND e.closing_id=target AND e.document_id=(d->>'document_id')::uuid)) THEN RAISE EXCEPTION 'closing_evidence_missing' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM closing_documents e WHERE e.tenant_id=NEW.tenant_id AND e.closing_id=target
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(frozen->'decisions') d WHERE (d->>'document_id')::uuid=e.document_id)
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(frozen->'originals') d WHERE (d->>'document_id')::uuid=e.document_id)
   AND NOT EXISTS(SELECT 1 FROM closing_events v WHERE v.tenant_id=e.tenant_id AND v.closing_id=e.closing_id AND v.document_id=e.document_id)) THEN RAISE EXCEPTION 'closing_evidence_unrelated' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER closing_records_evidence AFTER INSERT ON closing_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION closing_evidence_set_guard();
CREATE CONSTRAINT TRIGGER closing_documents_set AFTER INSERT ON closing_documents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION closing_evidence_set_guard();
CREATE FUNCTION closing_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c closing_records%ROWTYPE;
BEGIN
 -- Hold the same relations as the calculator through commit, also for raw SQL.
 PERFORM closing_lock_sources();
 SELECT * INTO c FROM closing_records WHERE tenant_id=NEW.tenant_id AND id=NEW.closing_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 PERFORM closing_lock(NEW.tenant_id,c.year);
 IF EXISTS(SELECT 1 FROM closing_events WHERE tenant_id=NEW.tenant_id AND closing_id=NEW.closing_id) THEN RAISE EXCEPTION 'closing_event_conflict' USING ERRCODE='23514'; END IF;
 IF NEW.type='approved_preparation' THEN
   IF c.snapshot->'blocking_issues'<>'[]'::jsonb THEN RAISE EXCEPTION 'closing_blocked' USING ERRCODE='23514'; END IF;
   IF NOT journal_restore_allowed() THEN
     IF make_date(c.year,12,31)>=current_date THEN RAISE EXCEPTION 'closing_blocked' USING ERRCODE='23514'; END IF;
     IF EXISTS(SELECT 1 FROM closing_records WHERE tenant_id=c.tenant_id AND year=c.year AND version>c.version)
       OR c.snapshot->'sources' IS DISTINCT FROM closing_live_sources(c.tenant_id,c.year) THEN RAISE EXCEPTION 'closing_stale' USING ERRCODE='23514'; END IF;
   END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER closing_events_guard BEFORE INSERT ON closing_events FOR EACH ROW EXECUTE FUNCTION closing_event_guard();
CREATE FUNCTION closing_insert_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO audit_events(id,tenant_id,actor,action,entity,entity_id,reason,after)
 VALUES(gen_random_uuid(),NEW.tenant_id,COALESCE(to_jsonb(NEW)->>'created_by',NULLIF(current_setting('vibe.actor',true),''),current_user),
 TG_ARGV[0] || '.db.insert',TG_ARGV[0],COALESCE(to_jsonb(NEW)->>'closing_id',to_jsonb(NEW)->>'id')::uuid,
 COALESCE(to_jsonb(NEW)->>'reason',to_jsonb(NEW)->>'note',NULLIF(current_setting('vibe.reason',true),''),'Abschlussvorbereitung'),to_jsonb(NEW)-'content_base64');
 RETURN NULL;
END;
$$;
DO $$ DECLARE t text; e text; BEGIN
 FOR t,e IN SELECT * FROM (VALUES('closing_records','closing'),('closing_sources','closing_source'),('closing_documents','closing_document'),('closing_events','closing_event')) x(t,e) LOOP
   EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation()',t||'_immutable',t);
   EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation()',t||'_no_truncate',t);
   EXECUTE format('CREATE TRIGGER %I AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION closing_insert_audit(%L)',t||'_audit',t,e);
 END LOOP;
END $$;
