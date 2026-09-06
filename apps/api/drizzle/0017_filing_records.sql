-- Immutable externally documented UStVA filing records. No ELSTER transport.
-- Restore original documents/bookings first, records by ascending version,
-- then sources and events (submitted before terminal). Preserve audit first.
CREATE TABLE filing_records (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  kind text NOT NULL CHECK (kind = 'ustva'),
  period text NOT NULL CHECK (period ~ '^2026-(0[1-9]|1[0-2]|Q[1-4])$'),
  method text NOT NULL CHECK (method IN ('soll', 'ist')),
  version integer NOT NULL CHECK (version > 0),
  replaces_id uuid,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  created_by text NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind, period, version),
  FOREIGN KEY (tenant_id, replaces_id) REFERENCES filing_records(tenant_id, id),
  CHECK (id IS DISTINCT FROM replaces_id),
  CHECK ((snapshot->>'period') IS NOT DISTINCT FROM period
    AND (snapshot->>'method') IS NOT DISTINCT FROM method
    AND (snapshot->>'snapshot_hash') IS NOT DISTINCT FROM snapshot_hash
    AND jsonb_typeof(snapshot->'source_rows') IS NOT DISTINCT FROM 'array')
);
CREATE UNIQUE INDEX filing_records_one_root ON filing_records(tenant_id, kind, period) WHERE replaces_id IS NULL;
CREATE UNIQUE INDEX filing_records_one_successor ON filing_records(tenant_id, replaces_id) WHERE replaces_id IS NOT NULL;
CREATE INDEX filing_records_list ON filing_records(tenant_id, created_at DESC, id DESC);

CREATE TABLE filing_sources (
  tenant_id uuid NOT NULL,
  filing_id uuid NOT NULL,
  booking_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, filing_id, booking_id),
  FOREIGN KEY (tenant_id, filing_id) REFERENCES filing_records(tenant_id, id),
  FOREIGN KEY (tenant_id, booking_id) REFERENCES bookings(tenant_id, id)
);

CREATE TABLE filing_events (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  filing_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('submitted', 'accepted', 'rejected')),
  document_id uuid NOT NULL,
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[a-f0-9]{64}$'),
  document_bytes bigint NOT NULL CHECK (document_bytes BETWEEN 1 AND 26214400),
  reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 200),
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
  created_by text NOT NULL CHECK (length(btrim(created_by)) BETWEEN 1 AND 320),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, filing_id) REFERENCES filing_records(tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES documents(tenant_id, id)
);
CREATE UNIQUE INDEX filing_events_one_submission ON filing_events(tenant_id, filing_id) WHERE type = 'submitted';
CREATE UNIQUE INDEX filing_events_one_terminal ON filing_events(tenant_id, filing_id) WHERE type IN ('accepted', 'rejected');
CREATE INDEX filing_events_history ON filing_events(tenant_id, filing_id, created_at, id);

CREATE FUNCTION filing_lock(t uuid, k text, p text) RETURNS void LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'filing_requires_read_committed' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('filing:' || t::text || ':' || k || ':' || p, 0));
END;
$$;

CREATE FUNCTION filing_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous filing_records%ROWTYPE;
BEGIN
  PERFORM filing_lock(NEW.tenant_id, NEW.kind, NEW.period);
  SELECT * INTO previous FROM filing_records
    WHERE tenant_id=NEW.tenant_id AND kind=NEW.kind AND period=NEW.period
    ORDER BY version DESC LIMIT 1;
  IF FOUND THEN
    IF NEW.replaces_id IS DISTINCT FROM previous.id OR NEW.version <> previous.version + 1 THEN
      RAISE EXCEPTION 'filing_version_conflict' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.replaces_id IS NOT NULL OR NEW.version <> 1 THEN
    RAISE EXCEPTION 'filing_version_conflict' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER filing_records_version BEFORE INSERT ON filing_records FOR EACH ROW EXECUTE FUNCTION filing_version_guard();

CREATE FUNCTION filing_event_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE record filing_records%ROWTYPE; evidence documents%ROWTYPE;
BEGIN
  SELECT * INTO record FROM filing_records WHERE tenant_id=NEW.tenant_id AND id=NEW.filing_id;
  IF NOT FOUND THEN RETURN NEW; END IF; -- composite FK reports absent/foreign parent
  PERFORM filing_lock(NEW.tenant_id, record.kind, record.period);
  IF NEW.type = 'submitted' THEN
    -- Current-version and journal freshness are live API checks. A faithful
    -- backup restore may already contain successors when it inserts the
    -- original historical submission. Cardinality/state/FKs still apply.
    IF EXISTS (SELECT 1 FROM filing_events WHERE tenant_id=NEW.tenant_id AND filing_id=NEW.filing_id) THEN
      RAISE EXCEPTION 'filing_event_conflict' USING ERRCODE = '23514';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM filing_events WHERE tenant_id=NEW.tenant_id AND filing_id=NEW.filing_id AND type='submitted')
    OR EXISTS (SELECT 1 FROM filing_events WHERE tenant_id=NEW.tenant_id AND filing_id=NEW.filing_id AND type IN ('accepted','rejected')) THEN
    RAISE EXCEPTION 'filing_event_conflict' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO evidence FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id FOR SHARE;
  IF FOUND AND (evidence.quarantined OR COALESCE(evidence.path,'')='' OR
      evidence.content_sha256 IS DISTINCT FROM NEW.document_sha256 OR evidence.bytes IS DISTINCT FROM NEW.document_bytes) THEN
    RAISE EXCEPTION 'filing_evidence_invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER filing_events_state BEFORE INSERT ON filing_events FOR EACH ROW EXECUTE FUNCTION filing_event_guard();

-- The source set is part of the frozen snapshot. Deferred checking permits
-- records and all source rows to be restored/created in the same transaction,
-- but never a committed incomplete set or a later unrelated source append.
CREATE FUNCTION filing_source_set_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE identity uuid; frozen jsonb; expected uuid[]; actual uuid[];
BEGIN
  identity := COALESCE(to_jsonb(NEW)->>'filing_id', to_jsonb(NEW)->>'id')::uuid;
  SELECT snapshot INTO frozen FROM filing_records WHERE tenant_id=NEW.tenant_id AND id=identity;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(array_agg((value->>'id')::uuid ORDER BY (value->>'id')::uuid), ARRAY[]::uuid[])
    INTO expected FROM jsonb_array_elements(frozen->'source_rows');
  SELECT COALESCE(array_agg(booking_id ORDER BY booking_id), ARRAY[]::uuid[])
    INTO actual FROM filing_sources WHERE tenant_id=NEW.tenant_id AND filing_id=identity;
  IF expected IS DISTINCT FROM actual THEN
    RAISE EXCEPTION 'filing_sources_mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER filing_records_source_set AFTER INSERT ON filing_records
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION filing_source_set_guard();
CREATE CONSTRAINT TRIGGER filing_sources_complete AFTER INSERT ON filing_sources
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION filing_source_set_guard();

CREATE FUNCTION filing_insert_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE value jsonb; key text; entity_name text;
BEGIN
  value := to_jsonb(NEW);
  key := COALESCE(value->>'id', (value->>'filing_id') || ':' || (value->>'booking_id'));
  entity_name := TG_ARGV[0];
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,after)
  VALUES (md5(TG_TABLE_NAME || ':insert:' || (value->>'tenant_id') || ':' || key)::uuid,
    NEW.tenant_id, clock_timestamp(), COALESCE(value->>'created_by', NULLIF(current_setting('vibe.actor',true),''),session_user),
    entity_name || '.db.insert', entity_name, COALESCE(value->>'id',value->>'filing_id')::uuid,
    COALESCE(value->>'reason',value->>'note',NULLIF(current_setting('vibe.reason',true),''),'Ursprungsbuchung verknüpft'),value)
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END;
$$;
CREATE TRIGGER filing_records_audit AFTER INSERT ON filing_records FOR EACH ROW EXECUTE FUNCTION filing_insert_audit('filing');
CREATE TRIGGER filing_sources_audit AFTER INSERT ON filing_sources FOR EACH ROW EXECUTE FUNCTION filing_insert_audit('filing_source');
CREATE TRIGGER filing_events_audit AFTER INSERT ON filing_events FOR EACH ROW EXECUTE FUNCTION filing_insert_audit('filing_event');

CREATE TRIGGER filing_records_immutable BEFORE UPDATE OR DELETE ON filing_records FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER filing_sources_immutable BEFORE UPDATE OR DELETE ON filing_sources FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER filing_events_immutable BEFORE UPDATE OR DELETE ON filing_events FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER filing_records_no_truncate BEFORE TRUNCATE ON filing_records FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER filing_sources_no_truncate BEFORE TRUNCATE ON filing_sources FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER filing_events_no_truncate BEFORE TRUNCATE ON filing_events FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
