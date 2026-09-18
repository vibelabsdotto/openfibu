-- An allocated number (including DRAFT-<id>) is not proof of issuance.
-- Retain originals and request identities; never rewrite the applied 0053.
CREATE FUNCTION va_workflow_invoice_issued(t uuid,v jsonb) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT COALESCE(v->>'status','') NOT IN ('draft','cancelled')
    OR v->>'finalized_xml' IS NOT NULL OR v->>'finalized_pdf_b64' IS NOT NULL
    OR v->>'xml_sha256' IS NOT NULL OR v->>'pdf_sha256' IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM audit_events a WHERE a.tenant_id=t AND a.entity_id::text=v->>'id'
        AND a.entity IN ('invoice','quote') AND (
          a.action IN ('invoice.finalize','invoice.send','quote.send')
          OR a.before->>'status' IN ('final','sent','paid','partial','overdue','accepted','declined','expired')
          OR a.after->>'status' IN ('final','sent','paid','partial','overdue','accepted','declined','expired')
        )
    )
$$;
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION va_workflow_invoice_issued(uuid,jsonb) SET search_path TO %I,pg_catalog,pg_temp',current_schema());
END $$;

DO $migration$
DECLARE routine regprocedure; body text; definition text; updated text; original text;
BEGIN
  routine:='va_workflow_protected(uuid,regclass,jsonb,text[])'::regprocedure;
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=routine;
  IF encode(sha256(convert_to(body,'UTF8')),'hex')<>'c1ee7bc544689d3be8787e889e86f33cdf648d020f41702fd03dc9b5afd564a5' THEN
    RAISE EXCEPTION 'workflow_invoice_guard_drift';
  END IF;
  original:=$old$IF n='invoices' AND (v->>'status' IS DISTINCT FROM 'draft' OR nullif(v->>'number','') IS NOT NULL
    OR v->>'finalized_xml' IS NOT NULL OR v->>'finalized_pdf_b64' IS NOT NULL OR v->>'xml_sha256' IS NOT NULL OR v->>'pdf_sha256' IS NOT NULL) THEN RETURN 'issued_invoice'; END IF;$old$;
  IF strpos(body,original)=0 THEN RAISE EXCEPTION 'workflow_invoice_predicate_drift'; END IF;
  updated:=replace(body,original,$new$IF n='invoices' AND va_workflow_invoice_issued(t,v) THEN RETURN 'issued_invoice'; END IF;$new$);
  updated:=replace(updated,$old$r.status<>'draft'$old$,$new$va_workflow_invoice_issued(t,to_jsonb(r))$new$);
  -- These rows only retain command/result/source identity. They are not an
  -- issued invoice or financial use and must not make every draft undeletable.
  updated:=replace(updated,
    $old$'invoice_attachments','invoice_items','contact_addresses'$old$,
    $new$'invoice_attachments','invoice_items','invoice_required_field_requests','contact_addresses'$new$);
  EXECUTE replace(definition,body,updated);
END $migration$;
