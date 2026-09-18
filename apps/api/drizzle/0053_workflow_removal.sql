-- Retain original rows and bytes. No financial row/snapshot changes, no erasure.
CREATE TABLE workflow_removals (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  entity_kind text NOT NULL CHECK(entity_kind IN ('document','booking','invoice','contact','category','skr','bank_account','article','number_range','invoice_template','trip','worktime','reminder','closing','filing','asset')),
  entity_id uuid NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor text NOT NULL CHECK(length(btrim(actor)) BETWEEN 1 AND 320),
  original_state jsonb NOT NULL CHECK(jsonb_typeof(original_state)='object'),
  restored_at timestamptz,
  restored_by text,
  PRIMARY KEY(tenant_id,entity_kind,entity_id),
  CHECK(isfinite(archived_at) AND isfinite(restored_at)),
  CHECK((restored_at IS NULL AND restored_by IS NULL) OR (entity_kind='booking' AND restored_at>=archived_at AND length(btrim(restored_by)) BETWEEN 1 AND 320))
);
CREATE INDEX workflow_removals_archive ON workflow_removals(tenant_id,entity_kind,archived_at,entity_id) WHERE restored_at IS NULL;

CREATE FUNCTION va_workflow_table(k text) RETURNS regclass LANGUAGE plpgsql STABLE AS $$
DECLARE n text;
BEGIN
  n:=CASE k WHEN 'document' THEN 'documents' WHEN 'booking' THEN 'bookings' WHEN 'invoice' THEN 'invoices'
    WHEN 'contact' THEN 'contacts' WHEN 'category' THEN 'categories' WHEN 'skr' THEN 'chart_of_accounts'
    WHEN 'bank_account' THEN 'bank_accounts' WHEN 'article' THEN 'articles' WHEN 'number_range' THEN 'number_ranges'
    WHEN 'invoice_template' THEN 'invoice_templates' WHEN 'trip' THEN 'trips' WHEN 'worktime' THEN 'work_times'
    WHEN 'reminder' THEN 'reminders' WHEN 'closing' THEN 'closing_records' WHEN 'filing' THEN 'filing_records' WHEN 'asset' THEN 'assets' END;
  IF n IS NULL THEN RAISE EXCEPTION 'workflow_kind_unknown' USING ERRCODE='23514'; END IF;
  RETURN n::regclass;
END $$;
CREATE FUNCTION va_workflow_kind(n text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE n WHEN 'documents' THEN 'document' WHEN 'bookings' THEN 'booking' WHEN 'invoices' THEN 'invoice'
    WHEN 'contacts' THEN 'contact' WHEN 'categories' THEN 'category' WHEN 'chart_of_accounts' THEN 'skr'
    WHEN 'bank_accounts' THEN 'bank_account' WHEN 'articles' THEN 'article' WHEN 'number_ranges' THEN 'number_range'
    WHEN 'invoice_templates' THEN 'invoice_template' WHEN 'trips' THEN 'trip' WHEN 'work_times' THEN 'worktime'
    WHEN 'reminders' THEN 'reminder' WHEN 'closing_records' THEN 'closing' WHEN 'filing_records' THEN 'filing' WHEN 'assets' THEN 'asset' END
$$;
CREATE FUNCTION va_workflow_is_removed(t uuid,k text,i uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM workflow_removals WHERE tenant_id=t AND entity_kind=k AND entity_id=i AND restored_at IS NULL)
$$;

-- Follow dependent uses, never an undirected bank/source connected component.
-- JSON is compared as exact scalar text. Only typed business-table UUIDs are cast.
-- Unknown/unreadable/RLS-protected references fail closed, including CASCADE FKs.
CREATE FUNCTION va_workflow_protected(t uuid,tab regclass,v jsonb,seen text[] DEFAULT '{}') RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE n text; ns oid; token text; fk record; child jsonb; why text; owner_table regclass; owner_column text;
BEGIN
  SELECT relname,relnamespace INTO n,ns FROM pg_class WHERE oid=tab;
  token:=tab::oid::text||':'||v::text;
  IF token=ANY(seen) THEN RETURN NULL; END IF;
  IF cardinality(seen)>64 THEN RETURN 'unverifiable_reference'; END IF;
  seen:=seen||token;
  IF v->>'tenant_id' IS DISTINCT FROM t::text THEN RETURN 'foreign_tenant_reference'; END IF;
  IF n='bookings' AND (v->>'status' IS DISTINCT FROM 'draft' OR v->>'reversal_of' IS NOT NULL OR v->>'reversed_by' IS NOT NULL) THEN RETURN 'posted_booking'; END IF;
  IF n='invoices' AND (v->>'status' IS DISTINCT FROM 'draft' OR nullif(v->>'number','') IS NOT NULL
    OR v->>'finalized_xml' IS NOT NULL OR v->>'finalized_pdf_b64' IS NOT NULL OR v->>'xml_sha256' IS NOT NULL OR v->>'pdf_sha256' IS NOT NULL) THEN RETURN 'issued_invoice'; END IF;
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
    EXISTS(SELECT 1 FROM invoices r WHERE r.tenant_id=t AND r.status<>'draft'
      AND NOT(n='invoices' AND r.id::text=v->>'id') AND jsonb_path_exists(to_jsonb(r),'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
    OR EXISTS(SELECT 1 FROM invoice_items it JOIN invoices r ON r.tenant_id=it.tenant_id AND r.id=it.invoice_id
      WHERE r.tenant_id=t AND r.status<>'draft' AND jsonb_path_exists(to_jsonb(it),'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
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
    'invoice_attachments','invoice_items','contact_addresses','company_details','person_details','contact_type_links','person_roles','bank_account_links']) THEN RETURN 'unverifiable_reference'; END IF;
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
END $$;

CREATE FUNCTION va_workflow_delete_reason(t uuid,k text,i uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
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
END $$;
CREATE FUNCTION va_workflow_removal_state(t uuid,k text,i uuid) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE r workflow_removals%ROWTYPE; why text;
BEGIN
  SELECT * INTO r FROM workflow_removals WHERE tenant_id=t AND entity_kind=k AND entity_id=i;
  why:=CASE WHEN r.entity_id IS NOT NULL AND r.restored_at IS NULL THEN 'archived' ELSE va_workflow_delete_reason(t,k,i) END;
  RETURN jsonb_build_object('exists',why IS DISTINCT FROM 'not_found','archived',r.entity_id IS NOT NULL AND r.restored_at IS NULL,
    'archived_at',CASE WHEN r.restored_at IS NULL THEN r.archived_at ELSE NULL END,'can_delete',why IS NULL,'delete_block_reason',why);
END $$;

CREATE FUNCTION va_workflow_removal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tab regclass; v jsonb; why text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'workflow_history_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  tab:=va_workflow_table(NEW.entity_kind);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',tab) INTO v USING NEW.tenant_id,NEW.entity_id;
  IF v IS NULL THEN RAISE EXCEPTION 'workflow_target_missing' USING ERRCODE='23503'; END IF;
  -- Exact authenticated backup restore inserts markers after retained targets.
  IF TG_OP='INSERT' AND journal_restore_allowed() THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    IF ROW(NEW.tenant_id,NEW.entity_kind,NEW.entity_id) IS DISTINCT FROM ROW(OLD.tenant_id,OLD.entity_kind,OLD.entity_id) THEN RAISE EXCEPTION 'workflow_identity_immutable' USING ERRCODE='23514'; END IF;
    IF OLD.restored_at IS NULL AND NEW.restored_at IS NOT NULL THEN
      IF NEW.entity_kind<>'booking' OR v->>'type'<>'bank' OR v->>'status'<>'draft'
        OR (to_jsonb(NEW)-ARRAY['restored_at','restored_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['restored_at','restored_by'])
        OR NOT EXISTS(SELECT 1 FROM bank_transactions b WHERE b.tenant_id=NEW.tenant_id AND b.booking_id=NEW.entity_id AND b.status='imported') THEN
        RAISE EXCEPTION 'workflow_restore_forbidden' USING ERRCODE='23514'; END IF;
      why:=va_workflow_delete_reason(NEW.tenant_id,NEW.entity_kind,NEW.entity_id);
      IF why IS NOT NULL THEN RAISE EXCEPTION 'workflow_restore_blocked' USING ERRCODE='23514',DETAIL=why; END IF;
      NEW.restored_at:=clock_timestamp(); RETURN NEW;
    END IF;
    IF OLD.restored_at IS NULL OR NEW.restored_at IS NOT NULL THEN RAISE EXCEPTION 'workflow_history_immutable' USING ERRCODE='23514'; END IF;
  ELSIF NEW.restored_at IS NOT NULL THEN RAISE EXCEPTION 'workflow_restore_forbidden' USING ERRCODE='23514'; END IF;
  why:=va_workflow_delete_reason(NEW.tenant_id,NEW.entity_kind,NEW.entity_id);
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
END $$;
CREATE TRIGGER workflow_removal_guard BEFORE INSERT OR UPDATE OR DELETE ON workflow_removals FOR EACH ROW EXECUTE FUNCTION va_workflow_removal_guard();
CREATE TRIGGER workflow_removals_no_truncate BEFORE TRUNCATE ON workflow_removals FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE FUNCTION va_workflow_removal_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
  VALUES(gen_random_uuid(),NEW.tenant_id,clock_timestamp(),COALESCE(NEW.restored_by,NEW.actor),
    CASE WHEN NEW.restored_at IS NULL THEN 'workflow.archive' ELSE 'workflow.restore' END,NEW.entity_kind,NEW.entity_id,
    'Original und Identität bleiben erhalten',CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE NEW.original_state END,to_jsonb(NEW));
  RETURN NULL;
END $$;
CREATE TRIGGER workflow_removal_audit AFTER INSERT OR UPDATE ON workflow_removals FOR EACH ROW EXECUTE FUNCTION va_workflow_removal_audit();

CREATE FUNCTION va_remove_workflow_record(t uuid,k text,i uuid,a text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE tab regclass; v jsonb;
BEGIN
  PERFORM journal_lock_tenant(t); tab:=va_workflow_table(k);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',tab) INTO v USING t,i;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  IF NOT va_workflow_is_removed(t,k,i) THEN
    INSERT INTO workflow_removals(tenant_id,entity_kind,entity_id,actor,original_state) VALUES(t,k,i,a,v)
      ON CONFLICT(tenant_id,entity_kind,entity_id) DO UPDATE SET actor=excluded.actor,restored_at=NULL,restored_by=NULL;
  END IF;
  RETURN va_workflow_removal_state(t,k,i);
END $$;
CREATE FUNCTION va_restore_workflow_record(t uuid,k text,i uuid,a text) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(t);
  IF k<>'booking' OR NOT EXISTS(SELECT 1 FROM bookings b JOIN bank_transactions bt ON bt.tenant_id=b.tenant_id AND bt.booking_id=b.id
    WHERE b.tenant_id=t AND b.id=i AND b.type='bank' AND b.status='draft' AND bt.status='imported') THEN RAISE EXCEPTION 'workflow_restore_forbidden' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM bookings WHERE tenant_id=t AND id=i FOR UPDATE;
  UPDATE workflow_removals SET restored_at=clock_timestamp(),restored_by=a WHERE tenant_id=t AND entity_kind=k AND entity_id=i AND restored_at IS NULL;
  RETURN va_workflow_removal_state(t,k,i);
END $$;

-- Freeze archived rows and nested working contents, while existing original
-- evidence stays usable. Restoring historical data uses the existing capability.
CREATE FUNCTION va_workflow_record_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v jsonb; oldv jsonb; k text; fk record; removed boolean; owner_column text;
BEGIN
  v:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  oldv:=CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  IF TG_OP='INSERT' AND journal_restore_allowed() THEN RETURN NEW; END IF;
  PERFORM journal_lock_tenant((v->>'tenant_id')::uuid);
  k:=va_workflow_kind(TG_TABLE_NAME);
  IF TG_OP<>'INSERT' AND k IS NOT NULL AND EXISTS(SELECT 1 FROM workflow_removals WHERE tenant_id::text=oldv->>'tenant_id'
    AND entity_kind=k AND entity_id::text=oldv->>'id' AND restored_at IS NULL) THEN
    RAISE EXCEPTION 'workflow_record_archived' USING ERRCODE='23514',DETAIL='archived'; END IF;
  owner_column:=CASE WHEN TG_TABLE_NAME IN ('booking_documents','booking_evidence') THEN 'booking_id'
    WHEN TG_TABLE_NAME IN ('invoice_items','invoice_attachments') THEN 'invoice_id'
    WHEN TG_TABLE_NAME IN ('contact_addresses','company_details','person_details','contact_type_links','person_roles') THEN 'contact_id' END;
  IF owner_column IS NOT NULL AND EXISTS(SELECT 1 FROM workflow_removals WHERE tenant_id::text=v->>'tenant_id'
    AND entity_kind=CASE owner_column WHEN 'booking_id' THEN 'booking' WHEN 'invoice_id' THEN 'invoice' ELSE 'contact' END
    AND (entity_id::text=v->>owner_column OR entity_id::text=oldv->>owner_column) AND restored_at IS NULL) THEN
    RAISE EXCEPTION 'workflow_record_archived' USING ERRCODE='23514',DETAIL='archived'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  -- New/changed references cannot assign removed working identities. Preserved
  -- document references do not invalidate originals or already attached drafts.
  FOR fk IN SELECT DISTINCT r.relname,a.attname FROM pg_constraint c JOIN pg_class r ON r.oid=c.confrelid
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) key(source,target)
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=key.source
    JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=key.target
    WHERE c.contype='f' AND c.conrelid=TG_RELID AND b.attname='id' AND r.relname<>'documents' AND va_workflow_kind(r.relname) IS NOT NULL LOOP
    IF v->>fk.attname IS NOT NULL AND (oldv IS NULL OR v->>fk.attname IS DISTINCT FROM oldv->>fk.attname)
      AND EXISTS(SELECT 1 FROM workflow_removals WHERE tenant_id::text=v->>'tenant_id' AND entity_kind=va_workflow_kind(fk.relname)
        AND entity_id::text=v->>fk.attname AND restored_at IS NULL) THEN
      RAISE EXCEPTION 'workflow_reference_archived' USING ERRCODE='23514',DETAIL='archived_reference'; END IF;
  END LOOP;
  RETURN NEW;
END $$;
DO $$ DECLARE n text; routine record; BEGIN
  FOREACH n IN ARRAY ARRAY['documents','bookings','invoices','contacts','categories','chart_of_accounts','bank_accounts','articles','number_ranges',
    'invoice_templates','trips','work_times','reminders','closing_records','filing_records','assets',
    'booking_documents','booking_evidence','invoice_items','invoice_attachments','contact_addresses','company_details','person_details','contact_type_links','person_roles',
    'invoice_payments','invoice_refunds','invoice_service_contracts','invoice_service_events','closing_events','filing_events','asset_depreciations','asset_disposals','bank_account_links','bank_sources','bank_transactions'] LOOP
    EXECUTE format('CREATE TRIGGER aaa_workflow_record_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION va_workflow_record_guard()',n);
  END LOOP;
  FOR routine IN SELECT p.oid::regprocedure identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname LIKE 'va_%workflow%' LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO %I,pg_catalog,pg_temp',routine.identity,current_schema());
  END LOOP;
END $$;

-- Only future live calculations exclude removed drafts. Existing snapshot JSON
-- and hashes are never rewritten. Pin exact installed fragments before editing.
DO $$ DECLARE routine regprocedure; body text; definition text; old text; updated text; BEGIN
  routine:='booking_bank_lifecycle(bookings,date)'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  old:='FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id';
  IF strpos(body,old)=0 THEN RAISE EXCEPTION 'workflow_bank_lifecycle_drift'; END IF;
  updated:=replace(body,old,old||' AND NOT va_workflow_is_removed(e.tenant_id,''booking'',e.id)');
  updated:=replace(updated,'FROM bookings c WHERE c.tenant_id=e.tenant_id AND c.parent_booking_id=e.id','FROM bookings c WHERE c.tenant_id=e.tenant_id AND c.parent_booking_id=e.id AND NOT va_workflow_is_removed(c.tenant_id,''booking'',c.id)');
  EXECUTE replace(definition,body,updated);
  routine:='closing_capture_sources(uuid,integer)'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  old:='WHERE b.tenant_id=t AND (';
  IF strpos(body,old)=0 THEN RAISE EXCEPTION 'workflow_closing_capture_drift'; END IF;
  updated:=replace(body,old,'WHERE b.tenant_id=t AND NOT va_workflow_is_removed(b.tenant_id,''booking'',b.id) AND (');
  updated:=replace(updated,'FROM bookings e WHERE e.tenant_id=t AND e.parent_booking_id IN','FROM bookings e WHERE e.tenant_id=t AND NOT va_workflow_is_removed(e.tenant_id,''booking'',e.id) AND e.parent_booking_id IN');
  EXECUTE replace(definition,body,updated);
END $$;
