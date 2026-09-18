-- Endgültige Löschung (Purge) für nachweislich nie festgeschriebene Entwürfe.
-- Das Entfernen-Archiv (0053) bleibt unverändert; der Purge ist ein zusätzlicher,
-- enger begrenzter Weg und ersetzt keine Storno- oder Rechnungskorrekturwege.
-- Festgeschriebene, stornierte, ausgestellte und versandte Originale bleiben
-- unantastbar. Nummernkreise werden nie zurückgespult; verbrauchte Nummern
-- bleiben konsumiert. Jede Purge schreibt ein Auditereignis mit vollständigem
-- Before-Image, damit die Vernichtung selbst nachvollziehbar bleibt.

CREATE FUNCTION va_workflow_purge_active() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('vibe.purge', true) = 'on', false)
$$;

CREATE FUNCTION va_workflow_purge_reason(t uuid,k text,i uuid) RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE v jsonb;
BEGIN
  IF k NOT IN ('booking','invoice','document') THEN RETURN 'purge_kind_unsupported'; END IF;
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) INTO v USING t,i;
  IF v IS NULL THEN RETURN 'not_found'; END IF;
  -- Entfernte Datensätze sind Archivbestand; es gibt keinen zweiten Löschweg.
  IF va_workflow_is_removed(t,k,i) THEN RETURN 'archived'; END IF;
  IF k='booking' THEN
    -- Nur echte, nie festgeschriebene Kopf-Entwürfe ohne Kinder und ohne
    -- festgeschriebene oder fachlich verwendete Herkünfte. Archived Kinder
    -- blockieren ebenfalls: ihr Wächter verbietet jede Kaskade.
    IF v->>'status' IS DISTINCT FROM 'draft' THEN RETURN 'posted_booking'; END IF;
    IF v->>'reversal_of' IS NOT NULL OR v->>'reversed_by' IS NOT NULL
      OR v->>'tax_source_booking_id' IS NOT NULL THEN RETURN 'posted_booking'; END IF;
    IF EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=t AND c.parent_booking_id=i) THEN
      RETURN 'purge_has_children'; END IF;
    IF EXISTS(SELECT 1 FROM bank_transactions r WHERE r.tenant_id=t AND r.booking_id=i)
      OR v->>'invoice_id' IS NOT NULL OR v->>'invoice_payment_id' IS NOT NULL
      OR v->>'invoice_correction_id' IS NOT NULL OR v->>'monthly_service_event_id' IS NOT NULL
      OR EXISTS(SELECT 1 FROM invoice_payments r WHERE r.tenant_id=t AND r.booking_id=i)
      OR EXISTS(SELECT 1 FROM booking_evidence r WHERE r.tenant_id=t AND r.booking_id=i)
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
      RETURN 'purge_quoted'; END IF;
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
      RETURN 'purge_has_children'; END IF;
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
    OR EXISTS(SELECT 1 FROM trips r WHERE r.tenant_id=t AND r.document_id=i)
    OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t AND r.document_id=i) THEN
    RETURN 'retained_evidence'; END IF;
  -- Fremde Auditzeilen nennen den Beleg weiter. Eigene create/update-Ereignisse
  -- des Belegs zählen nicht als Verwendung; das entspricht der bisherigen
  -- Löschfreigabe vor diesem Purge.
  IF EXISTS(SELECT 1 FROM audit_events r WHERE r.tenant_id=t
      AND NOT (r.entity='document' AND r.entity_id=i AND r.action IN ('create','update'))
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
END $$;

CREATE FUNCTION va_purge_workflow_record(t uuid,k text,i uuid,a text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb; why text;
BEGIN
  PERFORM journal_lock_tenant(t);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',va_workflow_table(k))
    INTO v USING t,i;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  why:=va_workflow_purge_reason(t,k,i);
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'workflow_purge_blocked' USING ERRCODE='23514',DETAIL=why;
  END IF;
  PERFORM set_config('vibe.purge','on',true);
  IF k='booking' THEN
    -- Kinder wurden ausgeschlossen; nur Arbeitsverknüpfungen fallen mit.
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
    DELETE FROM documents WHERE tenant_id=t AND id=i;
  END IF;
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
  VALUES(gen_random_uuid(),t,clock_timestamp(),COALESCE(NULLIF(btrim(a),''),'unknown'),
    CASE k WHEN 'booking' THEN 'booking.purge' WHEN 'invoice' THEN 'invoice.purge' ELSE 'document.purge' END,
    k,i,'Endgültige Löschung eines nie festgeschriebenen Entwurfs',v,
    jsonb_build_object('id',i::text,'purged',true,'path',v->>'path'));
  RETURN jsonb_build_object('purged',true,'id',i::text,'path',COALESCE(v->>'path',''));
END $$;

CREATE FUNCTION va_workflow_purge_state(t uuid,k text,i uuid) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE v jsonb; why text;
BEGIN
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) INTO v USING t,i;
  IF v IS NULL THEN RETURN jsonb_build_object('exists',false,'purged',false,'can_purge',false,'purge_block_reason','not_found'); END IF;
  IF va_workflow_is_removed(t,k,i) THEN
    RETURN jsonb_build_object('exists',true,'purged',false,'can_purge',false,'purge_block_reason','archived');
  END IF;
  why:=va_workflow_purge_reason(t,k,i);
  RETURN jsonb_build_object('exists',true,'purged',false,'can_purge',why IS NULL,'purge_block_reason',why);
END $$;

DO $$ DECLARE routine regprocedure; BEGIN
  FOREACH routine IN ARRAY ARRAY[
    'va_workflow_purge_active()'::regprocedure,
    'va_workflow_purge_reason(uuid,text,uuid)'::regprocedure,
    'va_purge_workflow_record(uuid,text,uuid,text)'::regprocedure,
    'va_workflow_purge_state(uuid,text,uuid)'::regprocedure]
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO %I,pg_catalog,pg_temp',routine,current_schema());
  END LOOP;
END $$;

-- Guards must admit the final deletion of working records: identity of draft
-- requests stays verifiable through the audit before-image; template-based
-- drafts keep their identity columns until the row itself is deleted; posted,
-- reversed and issued rows stay immutable. The flag never opens any UPDATE.
-- Pin both installed guard bodies before replacing them; drift fails closed.
DO $pins$
DECLARE body text;
BEGIN
  SELECT prosrc INTO body FROM pg_proc WHERE oid='invoice_required_fields_guard()'::regprocedure;
  IF encode(sha256(convert_to(body,'UTF8')),'hex')
    <> '5673a9b38b03a6369fdb956e1e8de953f091218061c09054f28dae72f7b34d1d'
    THEN RAISE EXCEPTION 'purge_required_fields_guard_drift'; END IF;
  SELECT prosrc INTO body FROM pg_proc WHERE oid='invoice_template_identity_guard()'::regprocedure;
  IF encode(sha256(convert_to(body,'UTF8')),'hex')
    <> '4622dfd47fc930b97962d53c2d2748be2a8312c738b7a741071447cd4062fda2'
    THEN RAISE EXCEPTION 'purge_template_identity_guard_drift'; END IF;
END $pins$;

CREATE OR REPLACE FUNCTION invoice_required_fields_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='invoice_required_field_requests' THEN
    IF TG_OP='DELETE' AND va_workflow_purge_active() THEN RETURN OLD; END IF;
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
$$;

CREATE OR REPLACE FUNCTION invoice_template_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='invoice_templates' THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'template_identity_locked' USING ERRCODE='23514'; END IF;
    IF (NEW.id,NEW.tenant_id,NEW.idempotency_key,NEW.request_hash) IS DISTINCT FROM
       (OLD.id,OLD.tenant_id,OLD.idempotency_key,OLD.request_hash) THEN
      RAISE EXCEPTION 'template_identity_locked' USING ERRCODE='23514';
    END IF;
  ELSE
    IF OLD.source_template_id IS NOT NULL THEN
      IF TG_OP='DELETE' AND va_workflow_purge_active() THEN RETURN OLD; END IF;
      IF (NEW.id,NEW.tenant_id,NEW.source_template_id,NEW.template_month,NEW.idempotency_key,NEW.template_request_hash) IS DISTINCT FROM
         (OLD.id,OLD.tenant_id,OLD.source_template_id,OLD.template_month,OLD.idempotency_key,OLD.template_request_hash) THEN
        RAISE EXCEPTION 'template_draft_identity_locked' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DO $$ DECLARE routine regprocedure; BEGIN
  FOREACH routine IN ARRAY ARRAY[
    'invoice_required_fields_guard()'::regprocedure,
    'invoice_template_identity_guard()'::regprocedure]
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO %I,pg_catalog,pg_temp',routine,current_schema());
  END LOOP;
END $$;