-- DELETE means physical deletion. No general archive operation remains.
-- Preserve routine OIDs/ACLs, existing records and historical audit vocabulary.
DO $migration$
DECLARE r record; body text; definition text; updated text;
BEGIN
  -- Fail closed on an unexpected installed writer/guard, before any rename.
  FOR r IN SELECT * FROM (VALUES
    ('booking_evidence_write_guard()', '58449cb72e65fc131d08775f10c7412350cdda9b2ea60f9dff5e6482d2fabf89'),
    ('invoice_required_fields_guard()', '5673a9b38b03a6369fdb956e1e8de953f091218061c09054f28dae72f7b34d1d'),
    ('invoice_template_identity_guard()', '4622dfd47fc930b97962d53c2d2748be2a8312c738b7a741071447cd4062fda2'),
    ('va_purge_workflow_record(uuid,text,uuid,text)', '41bd9bfc460b78f9b88e8b14bde00738615dea1a7d8ea1df10e6e454c918f8c2'),
    ('va_remove_workflow_record(uuid,text,uuid,text)', 'b1d24f09bb963d6ae4a41f94772a6c60d017a80e04ed8e57146b02185094c976'),
    ('va_restore_workflow_record(uuid,text,uuid,text)', 'f960bed325d51de54f5645f1d21d1120fd413db8fe4d0258c136b80929e06b39'),
    ('va_workflow_purge_active()', '65b919e0d9e3e34e3dc96f541e453007325c6c8e0f436f45351f546720af2810'),
    ('va_workflow_purge_reason(uuid,text,uuid)', 'a1157c0c2419b1548b7b92112cda363cbb3ae8182fa94282a5b4a131bcd5da36'),
    ('va_workflow_purge_state(uuid,text,uuid)', '920346b951892d3fcc417949e60c947b8b74789a02c985c1c13b53bff3cc112f'),
    ('va_workflow_removal_guard()', '49d4d7d8a9eadb8f22d8ffd6036bcaf7f88b6b18de646a0b0dee730740bd12b1'),
    ('va_workflow_removal_state(uuid,text,uuid)', '2061ca18b876a36151564f342eed5876d2f3ea646dcc95dec07d96a09d112711')
  ) AS expected(signature,hash) LOOP
    SELECT prosrc INTO body FROM pg_proc WHERE oid=r.signature::regprocedure;
    IF encode(sha256(convert_to(body,'UTF8')),'hex') IS DISTINCT FROM r.hash THEN
      RAISE EXCEPTION 'delete_contract_guard_drift: %',r.signature;
    END IF;
  END LOOP;

  ALTER FUNCTION va_workflow_delete_reason(uuid,text,uuid) RENAME TO va_workflow_archive_reason;
  ALTER FUNCTION va_workflow_purge_reason(uuid,text,uuid) RENAME TO va_workflow_delete_reason;
  ALTER FUNCTION va_workflow_purge_active() RENAME TO va_workflow_delete_active;
  ALTER FUNCTION va_workflow_purge_state(uuid,text,uuid) RENAME TO va_workflow_delete_state;
  ALTER FUNCTION va_purge_workflow_record(uuid,text,uuid,text) RENAME TO va_delete_workflow_record;
  ALTER FUNCTION va_remove_workflow_record(uuid,text,uuid,text) RENAME TO va_withdraw_imported_booking;

  FOR r IN SELECT oid,proname,prosrc FROM pg_proc WHERE pronamespace=current_schema()::regnamespace
    AND proname=ANY(ARRAY['booking_evidence_write_guard','invoice_required_fields_guard',
      'invoice_template_identity_guard','va_delete_workflow_record','va_withdraw_imported_booking',
      'va_workflow_delete_active','va_workflow_delete_reason',
      'va_workflow_delete_state','va_workflow_removal_guard','va_workflow_removal_state'])
  LOOP
    body:=r.prosrc;
    SELECT pg_get_functiondef(r.oid) INTO definition;
    updated:=replace(body,'va_workflow_delete_reason','va_workflow_archive_reason');
    updated:=replace(updated,'va_workflow_purge_','va_workflow_delete_');
    updated:=replace(updated,'workflow_purge_','workflow_delete_');
    updated:=replace(updated,'vibe.purge','vibe.delete');
    updated:=replace(updated,'purge_has_children','has_children');
    updated:=replace(updated,'purge_quoted','quote_in_use');
    updated:=replace(updated,'purge_kind_unsupported','delete_kind_unsupported');
    updated:=replace(updated,'can_purge','can_delete');
    updated:=replace(updated,'purge_block_reason','delete_block_reason');
    IF r.proname='booking_evidence_write_guard' THEN
      -- New writes use delete; retained historical audits remain readable.
      updated:=replace(updated,$old$action='booking.purge'$old$,
        $new$action IN ('booking.purge','booking.delete')$new$);
      updated:=replace(updated,$old$after->>'purged'='true'$old$,
        $new$(after->>'deleted'='true' OR after->>'purged'='true')$new$);
    ELSE
      updated:=replace(updated,'''booking.purge''','''booking.delete''');
      updated:=replace(updated,'''invoice.purge''','''invoice.delete''');
      updated:=replace(updated,'''document.purge''','''document.delete''');
      updated:=replace(updated,'''purged''','''deleted''');
    END IF;
    IF r.proname='va_workflow_removal_state' THEN
      updated:=replace(updated,$old$'can_delete',why IS NULL,'delete_block_reason',why$old$,
        $new$'can_delete',va_workflow_delete_reason(t,k,i) IS NULL,
        'delete_block_reason',va_workflow_delete_reason(t,k,i)$new$);
    END IF;
    IF r.proname='va_withdraw_imported_booking' THEN
      updated:=replace(updated,'  PERFORM journal_lock_tenant(t); tab:=va_workflow_table(k);',
        $new$  PERFORM journal_lock_tenant(t);
  IF k<>'booking' OR NOT EXISTS(SELECT 1 FROM bookings b JOIN bank_transactions bt
    ON bt.tenant_id=b.tenant_id AND bt.booking_id=b.id
    WHERE b.tenant_id=t AND b.id=i AND b.type='bank' AND bt.status='imported') THEN
    RAISE EXCEPTION 'import_withdrawal_only' USING ERRCODE='23514',DETAIL='protected_reference';
  END IF;
  tab:=va_workflow_table(k);$new$);
    END IF;
    IF r.proname='va_workflow_removal_guard' THEN
      updated:=replace(updated,
        '  IF TG_OP=''INSERT'' AND journal_restore_allowed() THEN RETURN NEW; END IF;',
        $new$  IF TG_OP='INSERT' AND journal_restore_allowed() THEN RETURN NEW; END IF;
  IF NEW.entity_kind<>'booking' OR NOT EXISTS(SELECT 1 FROM bank_transactions bt
    WHERE bt.tenant_id=NEW.tenant_id AND bt.booking_id=NEW.entity_id AND bt.status='imported') THEN
    RAISE EXCEPTION 'archive_operation_removed' USING ERRCODE='23514';
  END IF;$new$);
    END IF;
    IF r.proname='va_workflow_delete_reason' THEN
      updated:=replace(updated,'DECLARE v jsonb;',
        'DECLARE v jsonb; tab regclass; fk record; used boolean; why text;');
      updated:=replace(updated,$old$  IF k NOT IN ('booking','invoice','document') THEN RETURN 'delete_kind_unsupported'; END IF;$old$,'');
      updated:=replace(updated,$old$  IF k='booking' THEN$old$,$new$  IF k NOT IN ('booking','invoice','document') THEN
    IF k IN ('closing','filing') THEN RETURN 'retained_snapshot'; END IF;
    IF k='invoice_template' THEN RETURN 'retained_identity'; END IF;
    why:=va_workflow_archive_reason(t,k,i);
    IF why IS NOT NULL THEN RETURN why; END IF;
    tab:=va_workflow_table(k);
    -- No implicit CASCADE/SET NULL into another record, including unknown FKs.
    FOR fk IN
      SELECT c.oid,r.oid AS relation,r.relnamespace,r.relrowsecurity,r.relforcerowsecurity,
        string_agg(format('r.%I::text=($1->>%L)',a.attname,b.attname),' AND ' ORDER BY key.position) AS predicate
      FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
      CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY key(source,target,position)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=key.source
      JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=key.target
      WHERE c.contype='f' AND c.confrelid=tab GROUP BY c.oid,r.oid
    LOOP
      IF fk.relrowsecurity OR fk.relforcerowsecurity OR NOT has_schema_privilege(fk.relnamespace,'USAGE')
        OR NOT has_table_privilege(fk.relation,'SELECT') THEN RETURN 'unverifiable_reference'; END IF;
      EXECUTE format('SELECT EXISTS(SELECT 1 FROM %s r WHERE %s)',fk.relation::regclass,fk.predicate) INTO used USING v;
      IF used THEN RETURN 'protected_reference'; END IF;
    END LOOP;
    IF EXISTS(SELECT 1 FROM audit_events r WHERE r.tenant_id=t
      AND NOT (r.entity IN (k,(SELECT relname FROM pg_class WHERE oid=tab)) AND r.entity_id=i)
      AND (jsonb_path_exists(r.before,'$.** ? (@ == $id)',jsonb_build_object('id',i::text))
        OR jsonb_path_exists(r.after,'$.** ? (@ == $id)',jsonb_build_object('id',i::text)))) THEN
      RETURN 'retained_evidence'; END IF;
    RETURN NULL;
  END IF;
  IF k='booking' THEN$new$);
      -- A former draft link is not a permanent retention obligation. Only
      -- recognize exact audited deletions of absent, never-posted drafts.
      -- Unknown audit references, final uses and stored snapshots still block.
      updated:=replace(updated,
        $old$      AND NOT (r.entity='document' AND r.entity_id=i AND r.action IN ('create','update'))$old$,
        $new$      AND NOT (r.entity='document' AND r.entity_id=i AND r.action IN ('create','update'))
      AND NOT (
        ((r.entity='booking_document' AND r.action IN ('booking_document.db.insert','booking_document.db.delete'))
          OR (r.entity='booking_evidence' AND r.action IN ('booking_evidence.db.insert','booking_evidence.db.delete')
            AND COALESCE(r.before,r.after)->'booking_snapshot'->>'id'
              =COALESCE(r.before->>'booking_id',r.after->>'booking_id')))
        AND NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t
          AND b.id::text=COALESCE(r.before->>'booking_id',r.after->>'booking_id'))
        AND EXISTS(SELECT 1 FROM audit_events d WHERE d.tenant_id=t AND d.entity='booking'
          AND d.entity_id::text=COALESCE(r.before->>'booking_id',r.after->>'booking_id')
          AND d.action IN ('booking.purge','booking.delete')
          AND d.before->>'status'='draft' AND d.before->>'posted_at' IS NULL
          AND (d.after->>'purged'='true' OR d.after->>'deleted'='true'))
        AND NOT EXISTS(SELECT 1 FROM audit_events h WHERE h.tenant_id=t AND h.entity='booking'
          AND h.entity_id::text=COALESCE(r.before->>'booking_id',r.after->>'booking_id')
          AND (h.before->>'status' IN ('posted','reversed')
            OR h.after->>'status' IN ('posted','reversed')
            OR h.before->>'posted_at' IS NOT NULL OR h.after->>'posted_at' IS NOT NULL)))$new$);
    END IF;
    IF r.proname='va_delete_workflow_record' THEN
      updated:=replace(updated,'  why:=va_workflow_delete_reason(t,k,i);',
        $new$  -- Lock the relation before catalog admission.
  EXECUTE format('LOCK TABLE %s IN ROW EXCLUSIVE MODE',va_workflow_table(k));
  why:=va_workflow_delete_reason(t,k,i);$new$);
      updated:=replace(updated,'    DELETE FROM documents WHERE tenant_id=t AND id=i;',
        $new$    EXECUTE format('DELETE FROM %s WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) USING t,i;$new$);
      updated:=replace(updated,$old$CASE k WHEN 'booking' THEN 'booking.delete' WHEN 'invoice' THEN 'invoice.delete' ELSE 'document.delete' END$old$,
        $new$k||'.delete'$new$);
    END IF;
    IF updated=body THEN RAISE EXCEPTION 'delete_contract_replacement_missing: %',r.proname; END IF;
    EXECUTE replace(definition,body,updated);
  END LOOP;
  ALTER TRIGGER booking_evidence_purge_complete ON booking_evidence RENAME TO booking_evidence_delete_complete;
END $migration$;
