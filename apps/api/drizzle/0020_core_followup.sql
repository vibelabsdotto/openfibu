-- Core follow-up. Previous migration files and audit events remain unchanged.
-- Restore is an explicit owner-capability operation, never an ordinary INSERT
-- shortcut. Deploy runtime credentials WITHOUT table-owner membership.
CREATE FUNCTION journal_restore_allowed() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('vibe.restore', true) = 'on', false)
    AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'bookings'::regclass), 'MEMBER')
$$;
CREATE FUNCTION journal_begin_restore(reason text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'bookings'::regclass), 'MEMBER')
     OR btrim(COALESCE(reason, '')) = '' THEN
    RAISE EXCEPTION 'restricted_restore_required' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('vibe.restore', 'on', true);
  PERFORM set_config('vibe.reason', reason, true);
END;
$$;
REVOKE ALL ON FUNCTION journal_begin_restore(text) FROM PUBLIC;

CREATE FUNCTION journal_legacy_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'legacy' AND NOT journal_restore_allowed() THEN
    RAISE EXCEPTION 'restricted_restore_required' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_legacy_insert_guard BEFORE INSERT ON bookings
  FOR EACH ROW EXECUTE FUNCTION journal_legacy_insert_guard();

-- Every insertion is a new event, even when the entity ID was deleted before.
-- Original exported events are replayed unchanged; restore adds separate,
-- explicitly labelled observations rather than suppressing conflicting IDs.
CREATE OR REPLACE FUNCTION journal_row_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous jsonb; following jsonb; value jsonb; entity_name text;
BEGIN
  previous := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  following := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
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
$$;

-- Original audit rows must be loaded BEFORE journal_begin_restore(). This
-- central observation label also covers filing/assets triggers which do not
-- call journal_row_audit(). Never disable an audit trigger during restore.
CREATE FUNCTION journal_restore_audit_observation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF journal_restore_allowed() THEN
    NEW.id := gen_random_uuid(); -- Also defeats deterministic INSERT ... ON CONFLICT writers.
    NEW.action := 'restore.' || NEW.action;
    NEW.reason := current_setting('vibe.reason', true);
    NEW.actor := COALESCE(NULLIF(current_setting('vibe.actor',true),''),current_user);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER audit_events_restore_observation BEFORE INSERT ON audit_events
  FOR EACH ROW EXECUTE FUNCTION journal_restore_audit_observation();

-- A paired reversal must also retain the new subledger identity. A correction
-- may add its own reference, but cannot refer to another invoice's correction.
CREATE FUNCTION journal_reversal_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source bookings%ROWTYPE; target bookings%ROWTYPE;
BEGIN
  SELECT * INTO target FROM bookings WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  IF NOT FOUND OR target.reversal_of IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO source FROM bookings WHERE tenant_id = target.tenant_id AND id = target.reversal_of;
  IF source.invoice_payment_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM invoice_payments WHERE tenant_id=source.tenant_id AND booking_id=source.id) THEN
    RAISE EXCEPTION 'payment_reversal_requires_refund' USING ERRCODE = '23514';
  END IF;
  IF source.invoice_id IS NOT NULL AND (target.invoice_correction_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM invoices WHERE tenant_id=source.tenant_id AND id=source.invoice_id AND status='cancelled')) THEN
    RAISE EXCEPTION 'invoice_correction_required' USING ERRCODE = '23514';
  END IF;
  IF ROW(target.invoice_id, target.invoice_payment_id) IS DISTINCT FROM ROW(source.invoice_id, source.invoice_payment_id)
    OR (source.invoice_correction_id IS NOT NULL AND target.invoice_correction_id IS DISTINCT FROM source.invoice_correction_id)
    OR (target.invoice_correction_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM invoice_corrections WHERE tenant_id = target.tenant_id AND id = target.invoice_correction_id
        AND original_invoice_id = target.invoice_id)) THEN
    RAISE EXCEPTION 'invalid_reversal_source' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bookings_reversal_source_guard AFTER INSERT OR UPDATE ON bookings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_reversal_source_guard();

-- Durable emitted-number reservations use the existing append-only history.
-- No unaudited helper table or export allowlist exception is required.
CREATE UNIQUE INDEX audit_number_allocation_unique ON audit_events
  (tenant_id, ("after"->>'kind'), ("after"->>'number'))
  WHERE action = 'number_range.allocate';
CREATE FUNCTION journal_number_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE emitted text; other record; suffix text; other_prefix text; existing audit_events%ROWTYPE;
BEGIN
  IF NEW.current = 0 OR (TG_OP = 'UPDATE' AND NEW.current = OLD.current) THEN RETURN NULL; END IF;
  -- Same lock for different configurations which can emit identical strings.
  PERFORM pg_advisory_xact_lock(hashtextextended('number-emission:' || NEW.tenant_id::text || ':' || NEW.kind, 0));
  emitted := lpad((COALESCE(NEW.year, extract(year from current_date)::int) % 100)::text, 2, '0')
    || COALESCE(NEW.letter,'') || COALESCE(NEW.prefix,'') || lpad(NEW.current::text, greatest(3, length(NEW.current::text)), '0');
  SELECT * INTO existing FROM audit_events WHERE tenant_id = NEW.tenant_id AND action = 'number_range.allocate'
    AND "after"->>'kind' = NEW.kind AND "after"->>'number' = emitted;
  IF FOUND AND journal_restore_allowed() AND existing.entity_id = NEW.id
    AND (existing."after"->>'sequence')::integer = NEW.current THEN
    RETURN NULL; -- Original reservation survives; row restore observation still fires.
  END IF;
  -- Retained high-water marks conservatively reserve prior numbers, including
  -- counters that predate allocation events. Do not expand large ranges to rows.
  FOR other IN SELECT * FROM number_ranges WHERE tenant_id = NEW.tenant_id AND kind = NEW.kind AND id <> NEW.id AND current > 0 LOOP
    other_prefix := lpad((COALESCE(other.year, extract(year from current_date)::int) % 100)::text, 2, '0')
      || COALESCE(other.letter,'') || COALESCE(other.prefix,'');
    IF starts_with(emitted, other_prefix) THEN
      suffix := substr(emitted, length(other_prefix) + 1);
      IF suffix ~ '^[0-9]{3,10}$' AND suffix::numeric BETWEEN 1 AND other.current
        AND suffix = lpad(suffix::numeric::text, greatest(3, length(suffix::numeric::text)), '0') THEN
        RAISE EXCEPTION 'number_collision' USING ERRCODE = '23505';
      END IF;
    END IF;
  END LOOP;
  IF (NEW.kind = 'receipt' AND EXISTS (SELECT 1 FROM documents WHERE tenant_id = NEW.tenant_id AND number = emitted))
    OR (NEW.kind IN ('invoice','quote') AND EXISTS (SELECT 1 FROM invoices WHERE tenant_id = NEW.tenant_id AND document_type = NEW.kind AND number = emitted))
    OR (NEW.kind = 'invoice' AND EXISTS (SELECT 1 FROM invoice_corrections WHERE tenant_id = NEW.tenant_id AND number = emitted)) THEN
    RAISE EXCEPTION 'number_collision' USING ERRCODE = '23505';
  END IF;
  INSERT INTO audit_events(id,tenant_id,actor,action,entity,entity_id,reason,"after")
    VALUES(gen_random_uuid(),NEW.tenant_id,COALESCE(NULLIF(current_setting('vibe.actor',true),''),current_user),
      'number_range.allocate','number_range',NEW.id,
      COALESCE(NULLIF(current_setting('vibe.reason',true),''),'Number allocation; skipped counter values remain reserved'),
      jsonb_build_object('kind',NEW.kind,'number',emitted,'sequence',NEW.current,'range',to_jsonb(NEW)));
  RETURN NULL;
END;
$$;
CREATE TRIGGER number_ranges_allocation_guard AFTER INSERT OR UPDATE ON number_ranges
  FOR EACH ROW EXECUTE FUNCTION journal_number_allocation_guard();

-- Pin guard lookups to their actual installation schema. Leaving pg_temp
-- implicit lets a runtime TEMP table spoof the owner of 'bookings'::regclass
-- and can redirect other unqualified guard/audit queries.
DO $$
DECLARE routine record;
BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname LIKE 'journal\_%' ESCAPE '\'
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema());
  END LOOP;
END;
$$;

