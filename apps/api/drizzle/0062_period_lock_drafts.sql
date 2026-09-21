-- Generated entries are protected drafts until the explicit period-lock writer.
-- Additive only: no UPDATE of financial rows, snapshots, source hashes or audits.
-- Apply in the migration runner's transaction, never piecemeal.
ALTER TABLE bookings
  ADD COLUMN journal_draft_version text,
  ADD COLUMN journal_group_id uuid,
  ADD CONSTRAINT bookings_journal_draft_check CHECK (
    (journal_draft_version IS NULL AND journal_group_id IS NULL) OR
    (journal_draft_version IS NOT NULL AND journal_draft_version='period-lock-v1'
      AND journal_group_id IS NOT NULL AND type='entry')),
  DROP CONSTRAINT bookings_tax_source_role_check,
  ADD CONSTRAINT bookings_tax_source_role_check CHECK (
    (posting_kind='manual-tax')=(tax_source_booking_id IS NOT NULL) AND
    (tax_source_booking_id IS NULL OR (tax_source_booking_id<>id AND type='entry' AND
      (status IN ('posted','reversed') OR (status='draft' AND journal_draft_version IS NOT NULL
        AND journal_draft_version='period-lock-v1' AND journal_group_id IS NOT NULL)))));
CREATE INDEX bookings_journal_group_idx ON bookings(tenant_id,journal_group_id);
--> statement-breakpoint
CREATE FUNCTION journal_protected_draft(b bookings) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(b.type='entry' AND b.status='draft' AND b.posted_at IS NULL
    AND b.journal_draft_version='period-lock-v1' AND b.journal_group_id IS NOT NULL,false)
$$;
-- Source guards use this explicit discriminator, never status IN ('draft','posted').
CREATE FUNCTION journal_source_ready(b bookings) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT b.status='posted' OR journal_protected_draft(b)
$$;
-- Preserve the exact old row encoding for rows that predate this migration.
CREATE FUNCTION journal_booking_json(b bookings) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT to_jsonb(b)
    - CASE WHEN b.journal_draft_version IS NULL THEN ARRAY['journal_draft_version','journal_group_id'] ELSE ARRAY[]::text[] END
$$;

-- Disposal evidence freezes financial identity, not the later posting timestamps.
-- Legacy rows keep their exact historical encoding. Only new marked rows use
-- this lifecycle-independent representation, both when drafted and when posted.
CREATE FUNCTION journal_disposal_booking_json(b bookings) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN b.journal_draft_version IS NULL THEN journal_booking_json(b)
    ELSE journal_booking_json(b)-ARRAY['status','posted_at','updated_at','reversed_by'] END
$$;

CREATE FUNCTION journal_period_lock_transition(before_row bookings, after_row bookings)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('accounting.period_lock',true)='on'
    AND before_row.status='draft' AND before_row.posted_at IS NULL
    AND after_row.status='posted' AND after_row.posted_at IS NOT NULL
    AND (to_jsonb(before_row)-ARRAY['status','posted_at','updated_at'])
      = (to_jsonb(after_row)-ARRAY['status','posted_at','updated_at']),false)
$$;

CREATE FUNCTION journal_period_lock_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE protected boolean;
BEGIN
  PERFORM journal_lock_tenant(CASE WHEN TG_OP='INSERT' THEN NEW.tenant_id ELSE OLD.tenant_id END);
  IF TG_OP='INSERT' THEN
    -- The existing authenticated backup restore remains the sole historical import.
    IF journal_restore_allowed() THEN RETURN NEW; END IF;
    IF NEW.type='entry' AND (NEW.status<>'draft' OR NEW.posted_at IS NOT NULL OR NEW.reversed_by IS NOT NULL) THEN
      RAISE EXCEPTION 'new_entry_requires_draft' USING ERRCODE='23514';
    END IF;
    IF NEW.type='entry' AND (NEW.reversal_of IS NOT NULL OR NEW.tax_source_booking_id IS NOT NULL
      OR NEW.invoice_id IS NOT NULL OR NEW.invoice_payment_id IS NOT NULL OR NEW.invoice_correction_id IS NOT NULL
      OR NEW.invoice_refund_id IS NOT NULL OR NEW.monthly_service_event_id IS NOT NULL
      OR NEW.posting_kind LIKE 'invoice-%' OR NEW.posting_kind LIKE 'asset-%'
      OR NEW.posting_kind LIKE 'monthly-service-%') AND NOT journal_protected_draft(NEW) THEN
      RAISE EXCEPTION 'generated_draft_identity_required' USING ERRCODE='23514';
    END IF;
    IF journal_protected_draft(NEW) AND (NEW.coa_id IS NULL OR NEW.counter_coa_id IS NULL
      OR NEW.coa_id=NEW.counter_coa_id OR NEW.amount=0) THEN
      RAISE EXCEPTION 'generated_draft_accounts_required' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  protected := OLD.journal_draft_version IS NOT NULL OR EXISTS(
    SELECT 1 FROM bookings c WHERE c.tenant_id=OLD.tenant_id AND c.journal_draft_version='period-lock-v1'
      AND (c.tax_source_booking_id=OLD.id OR c.parent_booking_id=OLD.id));
  IF TG_OP='DELETE' THEN
    IF protected THEN RAISE EXCEPTION 'generated_draft_immutable' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  IF ROW(NEW.journal_draft_version,NEW.journal_group_id) IS DISTINCT FROM ROW(OLD.journal_draft_version,OLD.journal_group_id) THEN
    RAISE EXCEPTION 'journal_draft_identity_immutable' USING ERRCODE='23514';
  END IF;
  IF (OLD.status='draft' AND NEW.status='posted') OR (OLD.status='posted' AND NEW.status='reversed') THEN
    IF current_setting('accounting.period_lock',true) IS DISTINCT FROM 'on' THEN
      RAISE EXCEPTION 'period_lock_required' USING ERRCODE='23514';
    END IF;
  END IF;
  IF OLD.status='draft' AND NEW.posted_at IS NOT NULL AND NEW.status<>'posted' THEN
    RAISE EXCEPTION 'draft_posted_at_invalid' USING ERRCODE='23514';
  END IF;
  IF protected AND OLD.status='draft' THEN
    IF NOT ((to_jsonb(OLD)-ARRAY['status','posted_at','updated_at']) = (to_jsonb(NEW)-ARRAY['status','posted_at','updated_at'])
      AND NEW.status IN ('draft','posted') AND (NEW.status<>'draft' OR NEW.posted_at IS NULL)) THEN
      RAISE EXCEPTION 'generated_draft_immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_period_lock_write_guard BEFORE INSERT OR UPDATE OR DELETE ON bookings
  FOR EACH ROW EXECUTE FUNCTION journal_period_lock_write_guard();

-- Protect links themselves as well as the row. Existing evidence/source-table
-- guards continue to protect immutable invoices, events, payments and assets.
CREATE FUNCTION journal_generated_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=OLD.tenant_id AND b.id=OLD.booking_id
    AND (b.journal_draft_version='period-lock-v1' OR EXISTS(SELECT 1 FROM bookings c
      WHERE c.tenant_id=b.tenant_id AND c.journal_draft_version='period-lock-v1'
        AND (c.tax_source_booking_id=b.id OR c.parent_booking_id=b.id)))) THEN
    RAISE EXCEPTION 'generated_draft_link_immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER booking_documents_generated_guard BEFORE UPDATE OR DELETE ON booking_documents
  FOR EACH ROW EXECUTE FUNCTION journal_generated_link_guard();
CREATE TRIGGER booking_evidence_generated_guard BEFORE UPDATE OR DELETE ON booking_evidence
  FOR EACH ROW EXECUTE FUNCTION journal_generated_link_guard();

CREATE FUNCTION journal_generated_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS(SELECT 1 FROM booking_documents d JOIN bookings b ON b.tenant_id=d.tenant_id AND b.id=d.booking_id
    WHERE d.tenant_id=OLD.tenant_id AND d.document_id=OLD.id
      AND (b.journal_draft_version='period-lock-v1' OR EXISTS(SELECT 1 FROM bookings c
        WHERE c.tenant_id=b.tenant_id AND c.journal_draft_version='period-lock-v1'
          AND (c.tax_source_booking_id=b.id OR c.parent_booking_id=b.id)))) THEN
    IF TG_OP='DELETE' OR to_jsonb(OLD) IS DISTINCT FROM to_jsonb(NEW) THEN
      RAISE EXCEPTION 'generated_draft_document_immutable' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER documents_generated_draft_guard BEFORE UPDATE OR DELETE ON documents
  FOR EACH ROW EXECUTE FUNCTION journal_generated_document_guard();
--> statement-breakpoint
-- Narrow edits to installed definitions retain the tax-model, no-scanner and
-- deletion migrations' changes, routine OIDs, ACLs and configured search paths.
-- Every fragment has an exact occurrence count; schema drift aborts the migration.
DO $draft_source_guards$
DECLARE change record; routine record; installed record; definition text; updated text;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('booking_evidence_snapshot', 'to_jsonb(b)', 'journal_booking_json(b)', 1),
    ('capital_classification_snapshot', 'to_jsonb(b)', 'journal_booking_json(b)', 1),
    ('asset_disposal_snapshot', 'to_jsonb(b)', 'journal_disposal_booking_json(b)', 1),
    -- asset_disposal_values delegates acquisition validation to this routine.
    ('asset_validate_plan', $old$b.status = 'posted'$old$, 'journal_source_ready(b)', 1),
    ('asset_disposal_source_guard', $old$  IF TG_TABLE_NAME='bookings' THEN$old$,
      $new$  IF TG_TABLE_NAME='bookings' THEN
    IF TG_OP='UPDATE' AND journal_period_lock_transition(OLD,NEW) THEN RETURN NEW; END IF;$new$, 1),
    ('monthly_service_source_guard', $old$  ELSIF TG_TABLE_NAME='bookings' THEN$old$,
      $new$  ELSIF TG_TABLE_NAME='bookings' THEN
    IF TG_OP='UPDATE' AND journal_protected_draft(OLD)
      AND journal_period_lock_transition(OLD,NEW) THEN RETURN NEW; END IF;$new$, 1),
    -- Keep draft events in source evidence, but never in financial actuals.
    ('closing_monthly_report', $old$IF fact->>'date' BETWEEN first_day AND last_day THEN$old$,
      $new$IF fact->>'date' BETWEEN first_day AND last_day
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) p
          WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=e.tenant_id
            AND b.id=(p->>'id')::uuid AND b.monthly_service_event_id=e.id
            AND b.status IN ('posted','reversed'))) THEN$new$, 1),
    ('closing_monthly_report', $old$IF e.command->>'date' BETWEEN first_day AND last_day THEN$old$,
      $new$IF e.command->>'date' BETWEEN first_day AND last_day
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) p
          WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=e.tenant_id
            AND b.id=(p->>'id')::uuid AND b.monthly_service_event_id=e.id
            AND b.status IN ('posted','reversed'))) THEN$new$, 1),
    ('closing_live_sources', 'to_jsonb(b)', 'journal_booking_json(b)', 2),
    ('closing_capture_sources', 'to_jsonb(b)', 'journal_booking_json(b)', 1),
    ('closing_monthly_report', 'to_jsonb(b)', 'journal_booking_json(b)', 2),
    ('asset_depreciation_link_guard', $old$b.status <> 'posted'$old$, 'NOT journal_source_ready(b)', 1),
    ('asset_disposal_link_guard', $old$rev.status<>'posted'$old$, 'NOT journal_source_ready(rev)', 1),
    ('asset_disposal_link_guard', $old$v.status='posted'$old$, 'journal_source_ready(v)', 1),
    ('asset_disposal_link_guard', $old$b.status<>'posted'$old$, 'NOT journal_source_ready(b)', 1),
    ('monthly_service_journal_complete', $old$b.status<>'posted'$old$, 'NOT journal_source_ready(b)', 1),
    ('invoice_refund_guard', $old$b.status<>'posted'$old$, 'NOT journal_source_ready(b)', 1),
    ('invoice_refund_ledger_guard', $old$b.status<>'posted'$old$, 'NOT journal_source_ready(b)', 1),
    ('invoice_credit_ledger_guard', $old$b.status='posted'$old$, 'journal_source_ready(b)', 1),
    ('invoice_credit_ledger_guard', $old$AND status='posted' AND reversal_of IS NULL$old$,
      $new$AND journal_source_ready(bookings) AND reversal_of IS NULL$new$, 2),
    ('invoice_credit_ledger_guard', $old$b.status<>'posted'$old$, 'NOT journal_source_ready(b)', 1),
    ('invoice_pending_tax_relations_guard', $old$AND status='posted'$old$, 'AND journal_source_ready(bookings)', 2),
    ('invoice_pending_tax_relations_guard', $old$OR status<>'posted'$old$, 'OR NOT journal_source_ready(bookings)', 1),
    -- Posting an already-bound acquisition or depreciation is not a reversal.
    ('asset_journal_reversal_guard', $old$  IF TG_OP = 'INSERT' THEN$old$, $new$  IF TG_OP='UPDATE' AND journal_period_lock_transition(OLD,NEW) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN$new$, 1),
    -- A draft reversal reserves the original, but does not reverse it yet.
    ('journal_reversal_guard', $old$origin.status <> 'reversed' OR origin.reversed_by IS DISTINCT FROM current_row.id
      OR current_row.status NOT IN ('posted', 'reversed')$old$, $new$(CASE WHEN journal_protected_draft(current_row)
        THEN NOT journal_source_ready(origin) OR origin.reversed_by IS NOT NULL
        ELSE origin.status<>'reversed' OR origin.reversed_by IS DISTINCT FROM current_row.id
          OR current_row.status NOT IN ('posted','reversed') END)$new$, 1),
    ('journal_reversal_guard', $old$IF NOT FOUND OR current_row.status <> 'reversed' OR reversal.reversal_of IS DISTINCT FROM current_row.id$old$,
      $new$IF NOT FOUND OR current_row.status <> 'reversed' OR reversal.reversal_of IS DISTINCT FROM current_row.id
      OR reversal.status NOT IN ('posted','reversed')$new$, 1),
    ('booking_evidence_generated', $old$s.reversed_by=b.id AND s.status='reversed'$old$,
      $new$((s.reversed_by=b.id AND s.status='reversed') OR
        (journal_protected_draft(b) AND journal_source_ready(s) AND s.reversed_by IS NULL))$new$, 1),
    ('va_workflow_delete_reason', $old$  IF k='booking' THEN$old$, $new$  IF k='booking' THEN
    IF v->>'journal_draft_version' IS NOT NULL OR EXISTS(SELECT 1 FROM bookings c
      WHERE c.tenant_id=t AND c.journal_draft_version='period-lock-v1'
        AND (c.tax_source_booking_id=i OR c.parent_booking_id=i)) THEN RETURN 'generated_draft'; END IF;$new$, 1),
    ('va_workflow_protected', $old$  IF n='bookings' AND (v->>'status' IS DISTINCT FROM 'draft'$old$, $new$  IF n='bookings' AND v->>'journal_draft_version' IS NOT NULL THEN RETURN 'generated_draft'; END IF;
  IF n='bookings' AND (v->>'status' IS DISTINCT FROM 'draft'$new$, 1),
    -- Validate generated draft tax facts now, using the same source/amount guards.
    ('booking_tax_post_guard', $old$IF NOT FOUND OR b.status='draft' THEN RETURN NULL; END IF;$old$,
      $new$IF NOT FOUND OR (b.status='draft' AND NOT journal_protected_draft(b)) THEN RETURN NULL; END IF;$new$, 1),
    ('booking_tax_components_valid', $old$IF s.status NOT IN ('posted','reversed') OR s.tax_source_booking_id IS NOT NULL THEN RETURN false; END IF;$old$,
      $new$IF (s.status NOT IN ('posted','reversed') AND NOT (s.status='draft' AND s.posted_at IS NULL
      AND (journal_protected_draft(s) OR EXISTS(SELECT 1 FROM bookings d
        WHERE d.tenant_id=s.tenant_id AND d.tax_source_booking_id=s.id AND journal_protected_draft(d)))))
      OR s.tax_source_booking_id IS NOT NULL THEN RETURN false; END IF;$new$, 1),
    ('booking_tax_components_valid', $old$c.status IS DISTINCT FROM s.status OR c.posted_at IS NULL$old$,
      $new$c.status IS DISTINCT FROM s.status OR (CASE WHEN s.status='draft'
        THEN NOT journal_protected_draft(c) ELSE c.posted_at IS NULL END)$new$, 1),
    ('booking_tax_components_valid', $old$prior.status<>'reversed' OR prior.reversed_by IS DISTINCT FROM c.id$old$,
      $new$(CASE WHEN s.status='draft' THEN NOT journal_source_ready(prior) OR prior.reversed_by IS NOT NULL
        ELSE prior.status<>'reversed' OR prior.reversed_by IS DISTINCT FROM c.id END)$new$, 1)
  ) AS changes(name,old_fragment,new_fragment,occurrences) LOOP
    IF (SELECT count(*) FROM pg_proc WHERE pronamespace=current_schema()::regnamespace AND proname=change.name)<>1 THEN
      RAISE EXCEPTION 'period_lock_function_missing_or_ambiguous: %',change.name;
    END IF;
    SELECT p.oid,p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT routine
      FROM pg_proc p WHERE p.pronamespace=current_schema()::regnamespace AND p.proname=change.name;
    IF length(routine.prosrc)-length(replace(routine.prosrc,change.old_fragment,''))<>length(change.old_fragment)*change.occurrences THEN
      RAISE EXCEPTION 'period_lock_function_definition_drift: %',change.name;
    END IF;
    definition:=pg_get_functiondef(routine.oid);
    updated:=replace(routine.prosrc,change.old_fragment,change.new_fragment);
    IF length(definition)-length(replace(definition,routine.prosrc,''))<>length(routine.prosrc) THEN
      RAISE EXCEPTION 'period_lock_function_definition_ambiguous: %',change.name;
    END IF;
    EXECUTE replace(definition,routine.prosrc,updated);
    SELECT p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT installed FROM pg_proc p WHERE p.oid=routine.oid;
    IF installed.prosrc IS DISTINCT FROM updated OR installed.attributes IS DISTINCT FROM routine.attributes THEN
      RAISE EXCEPTION 'period_lock_function_attributes_changed: %',change.name;
    END IF;
  END LOOP;
END;
$draft_source_guards$;
--> statement-breakpoint
-- Deferred readback checks final transaction state, including tax components and
-- original/reversal transitions. No marker may bless a source-less manual draft.
CREATE FUNCTION journal_generated_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bookings%ROWTYPE; s bookings%ROWTYPE;
BEGIN
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
  IF NOT FOUND OR b.journal_draft_version IS NULL THEN RETURN NULL; END IF;
  IF b.status='draft' AND NOT journal_protected_draft(b) THEN
    RAISE EXCEPTION 'generated_draft_state_invalid' USING ERRCODE='23514';
  END IF;
  IF NOT (booking_evidence_generated(b) OR (b.posting_kind LIKE 'monthly-service-%' AND EXISTS(
    SELECT 1 FROM invoice_service_events e WHERE e.tenant_id=b.tenant_id AND e.id=b.monthly_service_event_id AND e.invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('manual','import') AND b.tax_source_booking_id IS NULL
      AND booking_tax_components_valid(b) AND booking_evidence_status(b)<>'missing'
      AND (EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=b.tenant_id AND c.tax_source_booking_id=b.id
          AND c.journal_draft_version='period-lock-v1' AND c.journal_group_id=b.journal_group_id)
        OR EXISTS(SELECT 1 FROM assets a WHERE a.tenant_id=b.tenant_id AND a.booking_id=b.id)))) THEN
    RAISE EXCEPTION 'generated_draft_source_required' USING ERRCODE='23514';
  END IF;
  IF b.tax_source_booking_id IS NOT NULL THEN
    SELECT * INTO s FROM bookings WHERE tenant_id=b.tenant_id AND id=b.tax_source_booking_id;
    IF NOT FOUND OR NOT booking_tax_components_valid(s)
      OR (s.journal_draft_version IS NOT NULL AND b.journal_group_id IS DISTINCT FROM s.journal_group_id) THEN
      RAISE EXCEPTION 'tax_component_source_invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  -- A group cannot be partly posted. Historical rows have no group identity.
  IF EXISTS(SELECT 1 FROM bookings g WHERE g.tenant_id=b.tenant_id AND g.journal_group_id=b.journal_group_id
    AND ((g.status='draft') IS DISTINCT FROM (b.status='draft'))) THEN
    RAISE EXCEPTION 'journal_group_partial_posting' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bookings_generated_source_guard AFTER INSERT OR UPDATE ON bookings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_generated_source_guard();

DO $search_paths$
DECLARE routine record;
BEGIN
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p
    WHERE p.pronamespace=current_schema()::regnamespace AND p.proname=ANY(ARRAY[
      'journal_protected_draft','journal_source_ready','journal_booking_json','journal_disposal_booking_json',
      'journal_period_lock_transition','journal_period_lock_write_guard',
      'journal_generated_link_guard','journal_generated_document_guard','journal_generated_source_guard'])
  LOOP EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema()); END LOOP;
END;
$search_paths$;
