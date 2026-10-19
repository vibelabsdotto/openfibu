-- Converge va_delete_workflow_record: the invoice branch no longer deletes
-- invoice_required_field_requests. Full target body, no dependency on the
-- body found (CREATE OR REPLACE, re-runnable).
CREATE OR REPLACE FUNCTION public.va_delete_workflow_record(t uuid, k text, i uuid, a text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $fn$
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
    -- Anlagen und ungesendete Erinnerungen gehören zum Entwurf. Request-Zeilen
    -- bleiben: die API markiert sie vorher als gelöscht (deleted_invoice_id),
    -- sonst verhindert ihr Fremdschlüssel das Löschen.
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
END $fn$;
