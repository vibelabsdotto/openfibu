-- Remove antivirus admission checks, not original-evidence requirements.
-- Historical documents.quarantined, scan metadata and audit rows stay intact.
-- Each complete prosrc SHA-256 pins the latest prior migration's exact body.
-- Unknown/customized bodies abort the transaction instead of silently weakening
-- another condition. Each literal below must occur exactly once in that body.
-- pg_get_functiondef supplies CREATE OR REPLACE with the existing attributes,
-- including fixed search_path. No new helper or runtime EXECUTE grant is needed.
DO $remove_antivirus$
DECLARE
  change record;
  routine record;
  definition text;
  updated_source text;
  updated_definition text;
  installed record;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    -- 0017_filing_records.sql
    ('filing_event_guard', '0424681575a7539e6462c33de54fe4fb2af37c92fa3076305284f708917176b1',
      $old$IF FOUND AND (evidence.quarantined OR COALESCE(evidence.path,'')='' OR$old$,
      $new$IF FOUND AND (COALESCE(evidence.path,'')='' OR$new$),
    -- 0021_annual_closing.sql
    ('closing_document_guard', 'a347a3dcf22821fd9691858e624da09118cab4b8c927bbd9a5153a2c7b4bc089',
      $old$IF FOUND AND (d.quarantined OR d.content_sha256 IS DISTINCT FROM NEW.content_sha256$old$,
      $new$IF FOUND AND (d.content_sha256 IS DISTINCT FROM NEW.content_sha256$new$),
    -- 0022_invoice_refunds.sql
    ('invoice_refund_guard', '25ef4fff5db9e0ef789a55ca5b341e4b7f20be31a677b9c518b9fbb4496fe059',
      $old$content_sha256=NEW.document_sha256 AND NOT quarantined AND bytes>0 AND path<>''$old$,
      $new$content_sha256=NEW.document_sha256 AND bytes>0 AND path<>''$new$),
    ('invoice_credit_evidence_guard', '4586c4b9b49af17f5a93e5fea59d56257ac5f2f4cc137424d69bd5152eca620a',
      $old$content_sha256=NEW.document_sha256 AND NOT quarantined AND bytes>0 AND path<>''$old$,
      $new$content_sha256=NEW.document_sha256 AND bytes>0 AND path<>''$new$),
    -- 0027_asset_sale_debtor.sql, not the superseded 0023 definition.
    ('asset_disposal_link_guard', '0bf3867259c5bc4f8ad3714aa1d3b69678903fee985103eeb0c9ff91bb98b12b',
      $old$IF doc.id IS NULL OR doc.quarantined OR COALESCE(doc.path,'')=''$old$,
      $new$IF doc.id IS NULL OR COALESCE(doc.path,'')=''$new$),
    -- 0026_booking_evidence.sql. Retain byte/hash checks on archived content.
    ('booking_evidence_valid', '2916eccfb7d6a8fb686cd962f0764122558cefff156c55256e0beb4f9be57da5',
      $old$AND l.booking_id=e.booking_id AND NOT d.quarantined
      AND d.content_sha256=e.document_sha256 AND d.bytes=e.document_bytes
      AND d.path<>'' AND d.extracted_json->'scan'->>'status'='clean'$old$,
      $new$AND l.booking_id=e.booking_id
      AND d.content_sha256=e.document_sha256 AND d.bytes=e.document_bytes
      AND d.path<>''$new$),
    ('booking_evidence_write_guard', '3b7a51ecd04e3f6e655355f10d4f564fc801cad71f6f37f117b1ca10b1bbc11f',
      $old$(NOT journal_restore_allowed() AND (d.quarantined OR d.path='' OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'))$old$,
      $new$(NOT journal_restore_allowed() AND d.path='')$new$),
    -- 0040_monthly_pending_tax.sql. Keep monthly/pending-tax/restore branches.
    ('monthly_service_write_guard', '1821ac2d6ac94d8dd9d298b811f9c9929178aad701246e88bcbaf9994e60db0c',
      $old$IF NOT FOUND OR d.quarantined OR d.path='' OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'$old$,
      $new$IF NOT FOUND OR d.path=''$new$),
    -- 0041_banking_fints.sql
    ('banking_source_guard', 'b9eb74a29d6a2da40dec12ded55b14ca5c540c9e56cdb83c15c9a6c421b0ca7c',
      $old$OR d.path='' OR d.bytes<=0 OR d.quarantined$old$,
      $new$OR d.path='' OR d.bytes<=0$new$),
    -- 0044_invoice_attachments.sql. The document's actual hash remains bound
    -- to the frozen relation. A scan's copy of that hash is no longer required.
    ('invoice_attachment_guard', 'daa36993143928c5dd148603de3f4638823371ab050e4cfe051b7697f082fdc6',
      $old$OR d.bytes IS DISTINCT FROM NEW.document_bytes
    OR d.quarantined OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'
    OR d.extracted_json->'scan'->>'source_sha256' IS DISTINCT FROM NEW.document_sha256 THEN$old$,
      $new$OR d.bytes IS DISTINCT FROM NEW.document_bytes THEN$new$),
    ('invoice_attachment_finalize_guard', '304733ddaffaf4711066c2b0b7a499f2cde4562c638b8b5a17707acc437652ca',
      $old$OR d.bytes IS DISTINCT FROM a.document_bytes OR d.quarantined OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'
        OR d.extracted_json->'scan'->>'source_sha256' IS DISTINCT FROM a.document_sha256)) THEN$old$,
      $new$OR d.bytes IS DISTINCT FROM a.document_bytes)) THEN$new$),
    -- Comment-only change. The original-identity lock is byte-identical.
    ('invoice_attachment_document_guard', '8e8abdee7ae42b20805264ec2e3c01df8a97c1221bd19b480f8ae9618a23f5c9',
      $old$  -- Scan changes remain possible. A later quarantine blocks download/send,
  -- never silently replaces a finalized attachment or bypasses a failed scan.
$old$,
      $new$$new$)
  ) AS changes(name, source_sha256, old_fragment, new_fragment)
  LOOP
    -- Resolve only in this migration's installation schema, never a fallback.
    IF (SELECT count(*) FROM pg_proc WHERE pronamespace=current_schema()::regnamespace AND proname=change.name)<>1 THEN
      RAISE EXCEPTION 'antivirus_migration_function_missing_or_ambiguous: %', change.name;
    END IF;
    SELECT p.oid,p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT routine
      FROM pg_proc p WHERE p.pronamespace=current_schema()::regnamespace AND p.proname=change.name;
    IF encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex')<>change.source_sha256
      OR (length(routine.prosrc)-length(replace(routine.prosrc,change.old_fragment,'')))<>length(change.old_fragment) THEN
      RAISE EXCEPTION 'antivirus_migration_unexpected_function_body: %', change.name;
    END IF;
    definition := pg_get_functiondef(routine.oid);
    updated_source := replace(routine.prosrc,change.old_fragment,change.new_fragment);
    -- Replace the complete, hash-verified body, not arbitrary SQL/header text.
    IF (length(definition)-length(replace(definition,routine.prosrc,'')))<>length(routine.prosrc) THEN
      RAISE EXCEPTION 'antivirus_migration_unexpected_definition: %', change.name;
    END IF;
    updated_definition := replace(definition,routine.prosrc,updated_source);
    EXECUTE updated_definition;
    SELECT p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT installed
      FROM pg_proc p WHERE p.oid=routine.oid;
    IF installed.prosrc IS DISTINCT FROM updated_source OR installed.attributes IS DISTINCT FROM routine.attributes THEN
      RAISE EXCEPTION 'antivirus_migration_function_attributes_changed: %', change.name;
    END IF;
  END LOOP;
END;
$remove_antivirus$;
