-- A source-evidence snapshot does not turn a draft into a posted booking.
-- Purge only the draft and its working links. Retain every previous audit row,
-- and audit each evidence row's complete before-image, including original bytes.
-- No FK is removed, no historical snapshot is rewritten, no UPDATE is enabled.
DO $migration$
DECLARE routine regprocedure; body text; definition text; updated text; old text;
BEGIN
  routine := 'va_workflow_purge_reason(uuid,text,uuid)'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') <> '1edc5256c2746343615e17b37d9bc683dc5297b581f9c4683de9e9614df9b1d8' THEN
    RAISE EXCEPTION 'draft_evidence_purge_reason_drift'; END IF;
  old := $old$      OR EXISTS(SELECT 1 FROM booking_evidence r WHERE r.tenant_id=t AND r.booking_id=i)
$old$;
  updated := replace(body,old,'');
  -- Explicitly reject an inconsistent draft with a historical posting timestamp.
  updated := replace(updated,$old$IF v->>'status' IS DISTINCT FROM 'draft' THEN$old$,
    $new$IF v->>'status' IS DISTINCT FROM 'draft' OR v->>'posted_at' IS NOT NULL THEN$new$);
  EXECUTE replace(definition,body,updated);

  routine := 'booking_evidence_write_guard()'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') <> '521a7746ac0ee05f166b72dd314e5cbd21576e6b1d4c661d6260b81ecb4d0841' THEN
    RAISE EXCEPTION 'draft_evidence_write_guard_drift'; END IF;
  old := $old$  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'booking_evidence_immutable' USING ERRCODE='23514'; END IF;$old$;
  updated := replace(body,old,$new$  IF TG_OP='DELETE' THEN
    -- A caller-controlled flag alone never authorizes standalone evidence loss.
    -- At transaction end the exact draft must be gone, with its purge audit.
    IF TG_WHEN='AFTER' THEN
      IF EXISTS(SELECT 1 FROM bookings WHERE tenant_id=OLD.tenant_id AND id=OLD.booking_id)
        OR NOT EXISTS(SELECT 1 FROM audit_events WHERE tenant_id=OLD.tenant_id
          AND entity='booking' AND entity_id=OLD.booking_id AND action='booking.purge'
          AND before->>'status'='draft' AND before->>'posted_at' IS NULL
          AND after->>'purged'='true') THEN
        RAISE EXCEPTION 'booking_evidence_immutable' USING ERRCODE='23514',DETAIL='retained_evidence';
      END IF;
      RETURN NULL;
    END IF;
    PERFORM journal_lock_tenant(OLD.tenant_id);
    PERFORM 1 FROM bookings WHERE tenant_id=OLD.tenant_id AND id=OLD.booking_id FOR UPDATE;
    IF va_workflow_purge_active()
      AND current_setting('vibe.purge_booking',true)=OLD.tenant_id::text||':'||OLD.booking_id::text
      AND va_workflow_purge_reason(OLD.tenant_id,'booking',OLD.booking_id) IS NULL THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'booking_evidence_immutable' USING ERRCODE='23514',DETAIL='retained_evidence'; END IF;$new$);
  EXECUTE replace(definition,body,updated);

  routine := 'va_purge_workflow_record(uuid,text,uuid,text)'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') <> '3bd4a51865bfbabb2e040fa6fa2b6062eba0f589364ec5314f490dd6dfe5e796' THEN
    RAISE EXCEPTION 'draft_evidence_purge_writer_drift'; END IF;
  updated := replace(body,'DECLARE v jsonb; why text;',
    'DECLARE v jsonb; why text; previous_booking text;');
  old := $old$    -- Kinder wurden ausgeschlossen; nur Arbeitsverknüpfungen fallen mit.
    DELETE FROM booking_documents WHERE tenant_id=t AND booking_id=i;$old$;
  updated := replace(updated,old,$new$    -- Delete evidence first, so the immutable link guard needs no exception.
    -- The existing audit trigger retains its complete before-image atomically.
    previous_booking := current_setting('vibe.purge_booking',true);
    PERFORM set_config('vibe.purge_booking',t::text||':'||i::text,true);
    DELETE FROM booking_evidence WHERE tenant_id=t AND booking_id=i;
    PERFORM set_config('vibe.purge_booking',COALESCE(previous_booking,''),true);
    DELETE FROM booking_documents WHERE tenant_id=t AND booking_id=i;$new$);
  EXECUTE replace(definition,body,updated);
END $migration$;

CREATE TRIGGER booking_evidence_delete_audit AFTER DELETE ON booking_evidence
  FOR EACH ROW EXECUTE FUNCTION journal_row_audit('booking_evidence');
CREATE CONSTRAINT TRIGGER booking_evidence_purge_complete AFTER DELETE ON booking_evidence
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking_evidence_write_guard();
