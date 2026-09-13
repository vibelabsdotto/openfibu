-- Bank sources are not journal drafts. Historical rows/snapshots stay unchanged.
-- One derivation for HTTP, controls and closing SQL; no money conversion to float.
CREATE FUNCTION booking_bank_lifecycle(b bookings, cutoff date DEFAULT NULL) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH bank_account AS (
    SELECT a.id FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND
      (a.id=b.coa_id OR (b.coa_id IS NULL AND EXISTS(
        SELECT 1 FROM bank_accounts ba WHERE ba.tenant_id=b.tenant_id AND ba.id=b.bank_account_id AND ba.skr_account=a.number)))
  ), children AS (
    SELECT e.*, CASE WHEN e.coa_id IN (SELECT id FROM bank_account) THEN abs(e.amount::numeric)
      WHEN e.counter_coa_id IN (SELECT id FROM bank_account) THEN -abs(e.amount::numeric) ELSE 0 END AS effect,
      (e.type='entry' AND e.currency=b.currency AND e.amount<>0
       AND e.status IN ('draft','posted') AND e.reversal_of IS NULL AND e.reversed_by IS NULL
       AND (cutoff IS NULL OR e.booking_date<=cutoff)
       AND e.coa_id<>e.counter_coa_id
       AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=e.tenant_id AND a.id=e.coa_id)
       AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=e.tenant_id AND a.id=e.counter_coa_id)
       AND NOT EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=e.tenant_id AND c.parent_booking_id=e.id)) IS TRUE AS valid,
      booking_evidence_status(e)<>'missing' AS evidenced
    FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id
  ), state AS (
    SELECT count(*) AS total,
      count(*) FILTER(WHERE valid AND effect<>0 AND status='posted' AND evidenced) AS posted,
      (count(*)>0 AND b.amount<>0 AND b.parent_booking_id IS NULL AND b.reversal_of IS NULL AND b.reversed_by IS NULL
       AND b.status<>'reversed' AND (SELECT count(*) FROM bank_account)=1
       AND bool_and(valid AND (effect=0 OR sign(effect)=sign(b.amount::numeric)))
       AND count(*) FILTER(WHERE effect<>0)>0 AND sum(effect)=b.amount::numeric) IS TRUE AS complete,
      bool_and(valid AND status='posted' AND evidenced) IS TRUE AS journal_complete
    FROM children
  )
  SELECT CASE WHEN b.type<>'bank' THEN jsonb_build_object('allocation_status',NULL,'journal_status',NULL)
    ELSE jsonb_build_object(
      'allocation_status',CASE WHEN complete THEN 'complete' WHEN total=0 THEN 'unassigned' ELSE 'partial' END,
      'journal_status',CASE WHEN complete AND journal_complete AND booking_evidence_status(b)<>'missing' THEN 'posted'
        WHEN posted>0 THEN 'partial' ELSE 'unposted' END) END FROM state
$$;

-- Preserve OIDs, ACLs, fixed search paths and every unrelated guard branch.
-- Refuse unknown prior definitions rather than silently weakening a changed guard.
DO $migration$
DECLARE identity regprocedure; body text; definition text; expected text; name text; old text; replacement text;
BEGIN
  FOR name,expected IN SELECT * FROM (VALUES
    ('closing_capture_sources(uuid,integer)','4880dbab0c6c4469183a18116b5d609c919b698f663f6cd39674ca0c6c1d74bf'),
    ('closing_capture_guard()','a937867cd1193daed3afc66cebe6f07b15f57e9ff41f99d7444243a51c14044c'),
    ('closing_lock_sources()','21f46741c86f2df54a85b7540e01912d7cec1b4c53d75c9524831c71b28474cd')
  ) AS targets(name,expected) LOOP
    identity:=to_regprocedure(name);
    SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=identity;
    IF body IS NULL OR encode(sha256(convert_to(body,'UTF8')),'hex')<>expected THEN
      RAISE EXCEPTION 'bank_capture_lifecycle_definition_drift: %',name;
    END IF;
    IF name='closing_capture_sources(uuid,integer)' THEN
      body:=replace(body,'''bookings'',COALESCE', '''lifecycle_version'',''bank-source-v1'',
    ''bank_accounts'',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM bank_accounts a WHERE a.tenant_id=t),''[]''::jsonb),
    ''allocation_inputs'',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM bookings e WHERE e.tenant_id=t AND
      (e.parent_booking_id IN (SELECT id FROM relevant WHERE type=''bank'') OR e.reversal_of IN
        (SELECT id FROM bookings WHERE tenant_id=t AND parent_booking_id IN (SELECT id FROM relevant WHERE type=''bank'')))),''[]''::jsonb),
    ''bank_lifecycles'',COALESCE((SELECT jsonb_agg(jsonb_build_object(''booking_id'',b.id)||booking_bank_lifecycle(b,make_date(y,12,31)) ORDER BY b.id)
      FROM bookings b JOIN relevant r ON r.id=b.id WHERE b.type=''bank''),''[]''::jsonb),
    ''bookings'',COALESCE');
      old:=$old$WHERE b.status='draft' OR booking_evidence_status(b)='missing' OR
        (booking_evidence_status(b)<>'generated_source' AND
          (NOT EXISTS(SELECT 1 FROM booking_capture_policies WHERE tenant_id=t) OR NOT closing_capture_reviewed(b)))$old$;
      replacement:=$new$WHERE (b.type='entry' AND b.status IN ('draft','legacy')) OR booking_evidence_status(b)='missing' OR
        (b.type='bank' AND booking_bank_lifecycle(b,make_date(y,12,31))->>'journal_status'<>'posted')$new$;
      IF strpos(body,old)=0 THEN RAISE EXCEPTION 'bank_capture_lifecycle_fragment_missing'; END IF;
      body:=replace(body,old,replacement);
    ELSIF name='closing_capture_guard()' THEN
      body:=replace(body,'IF jsonb_typeof(capture->''bookings'')', 'IF capture->>''lifecycle_version'' IS DISTINCT FROM ''bank-source-v1'' THEN
    RAISE EXCEPTION ''closing_stale'' USING ERRCODE=''23514'';
  END IF;
  IF jsonb_typeof(capture->''bookings'')');
      body:=replace(body,'ARRAY[''policy'',''items'',''total'',''blocking_issues'']','ARRAY[''policy'',''items'',''total'',''blocking_issues'',''warning_issues'']');
      body:=replace(body,'WHERE i->>''lifecycle'' IS DISTINCT FROM b.status', 'WHERE i->''allocation_status'' IS DISTINCT FROM booking_bank_lifecycle(b,make_date(y,12,31))->''allocation_status''
        OR i->''journal_status'' IS DISTINCT FROM booking_bank_lifecycle(b,make_date(y,12,31))->''journal_status''
        OR i->>''lifecycle'' IS DISTINCT FROM b.status');
    ELSE
      body:=replace(body,'LOCK TABLE booking_evidence,booking_capture_policies,','LOCK TABLE bank_accounts,booking_evidence,booking_capture_policies,');
    END IF;
    EXECUTE replace(definition,(SELECT prosrc FROM pg_proc WHERE oid=identity),body);
  END LOOP;
  -- A submitted generated posting flag must never exempt a bank original.
  identity:=to_regprocedure('booking_evidence_status(bookings)');
  SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=identity;
  IF body IS NULL OR encode(sha256(convert_to(body,'UTF8')),'hex')<>'ebef3d3c09da81432a89b7769e8087390e7c1bb9af77bacfdd53d0aa55152c4f' THEN
    RAISE EXCEPTION 'bank_capture_lifecycle_evidence_drift';
  END IF;
  old:='WHEN booking_evidence_generated(b) THEN';
  IF length(body)-length(replace(body,old,''))<>length(old) THEN RAISE EXCEPTION 'bank_capture_lifecycle_evidence_drift'; END IF;
  EXECUTE replace(definition,old,'WHEN b.type=''entry'' AND booking_evidence_generated(b) THEN');
  EXECUTE format('ALTER FUNCTION booking_bank_lifecycle(bookings,date) SET search_path TO %I, pg_catalog, pg_temp',current_schema());
END
$migration$;
