-- Correct live consumers only. Retained rows, original bytes, archived snapshots,
-- hashes, immutable ancestry checks and restore admission are not rewritten.
-- Pin each complete installed body before the narrowly enumerated replacements.
-- One DO statement rolls every replacement back if any later target has drifted.
DO $migration$
DECLARE routine regprocedure; body text; definition text; old text; updated text;
BEGIN
  routine:='va_workflow_record_guard()'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM '63f8cd89eb90fb257d91e972becfdf7771a34256e564f33300faf436dc970a00'
    THEN RAISE EXCEPTION 'workflow_record_guard_drift'; END IF;
  old:=$old$AND va_workflow_kind(r.relname) IS NOT NULL LOOP$old$;
  IF (length(body)-length(replace(body,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'workflow_ancestry_fragment_drift'; END IF;
  updated:=replace(body,old,$new$AND va_workflow_kind(r.relname) IS NOT NULL
    -- A successor retains its immutable predecessor, not an active source.
    -- Restrict this exception to the actual local self-FK/column identities.
    -- The domain version guards and composite tenant FKs still validate it.
    AND NOT (TG_OP='INSERT' AND c.conrelid=c.confrelid
      AND c.conrelid IN ('closing_records'::regclass,'filing_records'::regclass)
      AND a.attnum=(SELECT attnum FROM pg_attribute WHERE attrelid=c.conrelid
        AND attname='replaces_id' AND NOT attisdropped)) LOOP$new$);
  old:=$old$  END LOOP;
  RETURN NEW;$old$;
  IF (length(updated)-length(replace(updated,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'workflow_template_fragment_drift'; END IF;
  updated:=replace(updated,old,$new$  END LOOP;
  -- Template items have one explicit JSON article reference per item position,
  -- not an FK. Preserve unchanged references, but forbid new/reassigned ones.
  -- This runs under the existing journal lock, including raw SQL writers.
  IF TG_RELID='invoice_templates'::regclass
    AND (oldv IS NULL OR v->'items' IS DISTINCT FROM oldv->'items')
    AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(v->'items') WITH ORDINALITY e(item,position)
      WHERE (oldv IS NULL OR item->>'article_id' IS DISTINCT FROM
        oldv->'items'->(position::integer-1)->>'article_id')
      AND CASE WHEN pg_input_is_valid(item->>'article_id','uuid') THEN EXISTS (
        SELECT 1 FROM workflow_removals r WHERE r.tenant_id=(v->>'tenant_id')::uuid
          AND r.entity_kind='article' AND r.entity_id=(item->>'article_id')::uuid
          AND r.restored_at IS NULL
      ) ELSE false END
    ) THEN RAISE EXCEPTION 'workflow_reference_archived' USING ERRCODE='23514',DETAIL='archived_reference';
  END IF;
  RETURN NEW;$new$);
  EXECUTE replace(definition,body,updated);

  routine:='closing_live_sources(uuid,integer)'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM '2e92c16bbe106e4f0fc811cd845e0e488d93a8ee1cbbbac676ae04c1e81ea80e'
    THEN RAISE EXCEPTION 'workflow_closing_live_drift'; END IF;
  old:=$old$AND b.status='draft'$old$;
  IF (length(body)-length(replace(body,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'workflow_closing_drafts_fragment_drift'; END IF;
  updated:=replace(body,old,old||' AND NOT va_workflow_is_removed(b.tenant_id,''booking'',b.id)');
  EXECUTE replace(definition,body,updated);

  routine:='closing_monthly_guard()'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM '10ced9a345f9a4175cae40b8ee968074519715a90cd8f188e1ec8317e3a956af'
    THEN RAISE EXCEPTION 'workflow_closing_monthly_drift'; END IF;
  old:=$old$  PERFORM closing_lock(NEW.tenant_id,y);$old$;
  IF (length(body)-length(replace(body,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'workflow_closing_version_fragment_drift'; END IF;
  updated:=replace(body,old,$new$  -- New preparations/approvals use the current versioned API projection.
  -- Exact historical replay already returned through the unchanged restricted
  -- restore branch above; old snapshots and their hashes remain readable.
  IF frozen->>'calculator_version' IS DISTINCT FROM 'skr04-pair-ledger-close-v4-tax-components'
    OR frozen->>'tax_model_version' IS DISTINCT FROM 'datev-v1'
    OR frozen->>'tax_rule_version' IS DISTINCT FROM 'datev-v1-2026.1'
    THEN RAISE EXCEPTION 'closing_stale' USING ERRCODE='23514'; END IF;
  PERFORM closing_lock(NEW.tenant_id,y);$new$);
  old:=$old$'mapping',frozen->'mapping','sources',frozen->'sources','monthly_services',monthly,'booking_capture',frozen->'booking_capture'$old$;
  IF (length(updated)-length(replace(updated,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'workflow_closing_hash_fragment_drift'; END IF;
  updated:=replace(updated,old,$new$'tax_model_version',frozen->'tax_model_version','tax_rule_version',frozen->'tax_rule_version',
      'mapping',frozen->'mapping','sources',frozen->'sources','monthly_services',monthly,'booking_capture',frozen->'booking_capture'$new$);
  EXECUTE replace(definition,body,updated);
END
$migration$;
