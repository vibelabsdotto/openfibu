-- Capture-aware annual preparation. Keep 0021 and historical snapshots unchanged.
-- Do not duplicate the JS deadline calculator: DB approval supports only closed
-- sources with actual evidence and a dated capture review for non-generated rows.
CREATE FUNCTION closing_capture_reviewed(b bookings) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM booking_evidence e
    WHERE e.tenant_id=b.tenant_id AND e.booking_id=b.id AND e.kind='capture_review'
      AND e.booking_snapshot=booking_evidence_snapshot(b) AND booking_evidence_valid(e)
      AND e.reviewed_at >= COALESCE((SELECT a.occurred_at FROM audit_events a
        WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND a.action='booking.db.insert'
        ORDER BY a.occurred_at,a.id LIMIT 1),'-infinity'::timestamptz)
      AND e.reviewed_at >= COALESCE((SELECT a.occurred_at FROM audit_events a
        WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND
          ((a.action='booking.db.insert' AND a.after->>'status'='posted') OR
           (a.action='booking.db.update' AND a.before->>'status'='draft' AND a.after->>'status'='posted'))
        ORDER BY a.occurred_at,a.id LIMIT 1),'-infinity'::timestamptz))
$$;

CREATE FUNCTION closing_capture_sources(t uuid,y integer) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH relevant AS MATERIALIZED (
    SELECT b.* FROM bookings b
    LEFT JOIN LATERAL (SELECT a.after->>'booking_date' AS business_date FROM audit_events a
      WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND a.action='booking.db.insert'
      ORDER BY a.occurred_at,a.id LIMIT 1) cap ON true
    WHERE b.tenant_id=t AND (COALESCE(cap.business_date,b.booking_date::text)<=make_date(y,12,31)::text
      OR (b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('draft','posted','legacy','reversed')))
  )
  SELECT jsonb_build_object(
    'bookings',COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM relevant b),'[]'::jsonb),
    'policies',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at,p.id) FROM booking_capture_policies p WHERE p.tenant_id=t),'[]'::jsonb),
    'reviews',COALESCE((SELECT jsonb_agg(to_jsonb(e)-'content_base64' ORDER BY e.reviewed_at,e.id)
      FROM booking_evidence e WHERE e.tenant_id=t AND e.booking_id IN (SELECT id FROM relevant)),'[]'::jsonb),
    'approval_blocking_ids',COALESCE((SELECT jsonb_agg(b.id ORDER BY b.id) FROM bookings b JOIN relevant r ON r.id=b.id
      WHERE b.status='draft' OR booking_evidence_status(b)='missing' OR
        (booking_evidence_status(b)<>'generated_source' AND
          (NOT EXISTS(SELECT 1 FROM booking_capture_policies WHERE tenant_id=t) OR NOT closing_capture_reviewed(b)))),'[]'::jsonb))
$$;

CREATE OR REPLACE FUNCTION closing_lock_sources() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  LOCK TABLE bookings,chart_of_accounts,assets,asset_depreciations,asset_categories,
    booking_documents,documents,invoices,invoice_items,invoice_corrections IN SHARE MODE;
  IF to_regclass('asset_disposals') IS NOT NULL THEN EXECUTE 'LOCK TABLE asset_disposals IN SHARE MODE'; END IF;
  LOCK TABLE booking_evidence,booking_capture_policies IN SHARE MODE;
END;
$$;

CREATE FUNCTION closing_capture_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE frozen jsonb; capture jsonb; live jsonb; y integer; item_ids jsonb;
BEGIN
  -- Exact restricted restore must retain even pre-capture snapshots/events.
  -- An ordinary caller setting vibe.restore alone has no restore capability.
  IF journal_restore_allowed() THEN RETURN NEW; END IF;
  PERFORM closing_lock_sources();
  IF TG_TABLE_NAME='closing_records' THEN
    frozen:=NEW.snapshot; y:=NEW.year;
  ELSE
    IF NEW.type<>'approved_preparation' THEN RETURN NEW; END IF;
    SELECT snapshot,year INTO frozen,y FROM closing_records WHERE tenant_id=NEW.tenant_id AND id=NEW.closing_id;
    IF NOT FOUND THEN RETURN NEW; END IF;
  END IF;
  PERFORM closing_lock(NEW.tenant_id,y);
  capture:=frozen->'booking_capture';
  IF jsonb_typeof(capture->'bookings') IS DISTINCT FROM 'array'
    OR jsonb_typeof(capture->'approval_blocking_ids') IS DISTINCT FROM 'array'
    OR jsonb_typeof(capture->'items') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'closing_capture_unverifiable' USING ERRCODE='23514';
  END IF;
  live:=closing_capture_sources(NEW.tenant_id,y);
  IF (capture - ARRAY['policy','items','total','blocking_issues']) IS DISTINCT FROM live
    OR capture->'policy' IS DISTINCT FROM COALESCE(live->'policies'->-1,'null'::jsonb) THEN
    RAISE EXCEPTION 'closing_stale' USING ERRCODE='23514';
  END IF;
  SELECT COALESCE(jsonb_agg(v->'booking_id' ORDER BY v->>'booking_id'),'[]'::jsonb)
    INTO item_ids FROM jsonb_array_elements(capture->'items') v;
  IF item_ids IS DISTINCT FROM (SELECT COALESCE(jsonb_agg(v->'id' ORDER BY v->>'id'),'[]'::jsonb) FROM jsonb_array_elements(live->'bookings') v)
    OR capture->'total' IS DISTINCT FROM to_jsonb(jsonb_array_length(item_ids))
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(capture->'items') i JOIN bookings b ON b.id=(i->>'booking_id')::uuid AND b.tenant_id=NEW.tenant_id
      LEFT JOIN LATERAL (SELECT a.occurred_at,a.after->>'booking_date' AS business_date FROM audit_events a
        WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND a.action='booking.db.insert'
        ORDER BY a.occurred_at,a.id LIMIT 1) cap ON true
      LEFT JOIN LATERAL (SELECT a.occurred_at FROM audit_events a WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND
        ((a.action='booking.db.insert' AND a.after->>'status'='posted') OR
         (a.action='booking.db.update' AND a.before->>'status'='draft' AND a.after->>'status'='posted'))
        ORDER BY a.occurred_at,a.id LIMIT 1) posting ON true
      WHERE i->>'lifecycle' IS DISTINCT FROM b.status
        OR i->>'business_date' IS DISTINCT FROM COALESCE(cap.business_date,b.booking_date::text)
        -- Drizzle raw SQL retains PostgreSQL timestamp precision as strings.
        OR (i->>'captured_at')::timestamptz IS DISTINCT FROM cap.occurred_at
        OR (i->>'posted_at')::timestamptz IS DISTINCT FROM posting.occurred_at
        OR i->'history_gap' IS DISTINCT FROM to_jsonb(cap.occurred_at IS NULL)
        OR i->>'policy_id' IS DISTINCT FROM COALESCE(
          (SELECT p.id::text FROM booking_capture_policies p WHERE p.tenant_id=b.tenant_id AND p.created_at<=cap.occurred_at ORDER BY p.created_at DESC,p.id DESC LIMIT 1),
          live->'policies'->0->>'id')
        OR i->>'evidence_status' IS DISTINCT FROM booking_evidence_status(b)
        OR i->'capture_reviewed' IS DISTINCT FROM to_jsonb(closing_capture_reviewed(b))) THEN
    RAISE EXCEPTION 'closing_stale' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='closing_events' AND live->'approval_blocking_ids'<>'[]'::jsonb THEN
    RAISE EXCEPTION 'closing_blocked' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER closing_records_capture_guard BEFORE INSERT ON closing_records FOR EACH ROW EXECUTE FUNCTION closing_capture_guard();
CREATE TRIGGER closing_events_capture_guard BEFORE INSERT ON closing_events FOR EACH ROW EXECUTE FUNCTION closing_capture_guard();

DO $$ DECLARE routine record; BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname IN ('closing_capture_reviewed','closing_capture_sources','closing_capture_guard')
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END $$;
