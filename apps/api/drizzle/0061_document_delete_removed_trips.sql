-- 0060 removed trips, but the document deletion policy still queried it.
-- Remove only that obsolete reference; retain every other protection and the
-- routine identity, permissions and attributes. Never rewrite applied SQL.
DO $migration$
DECLARE
  target regprocedure := 'va_workflow_delete_reason(uuid,text,uuid)'::regprocedure;
  body text;
  definition text;
  obsolete text := E'    OR EXISTS(SELECT 1 FROM trips r WHERE r.tenant_id=t AND r.document_id=i)\n';
BEGIN
  SELECT prosrc, pg_get_functiondef(oid) INTO body, definition
    FROM pg_proc WHERE oid=target;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM
    '3376abbef692a6633090fc9694ab1366f0154c7defd26e05ab257e43d7ff1ac9' THEN
    RAISE EXCEPTION 'document_delete_removed_trips_guard_drift';
  END IF;
  IF length(body)-length(replace(body,obsolete,'')) <> length(obsolete) THEN
    RAISE EXCEPTION 'document_delete_removed_trips_reference_mismatch';
  END IF;
  EXECUTE replace(definition,body,replace(body,obsolete,''));
END $migration$;
