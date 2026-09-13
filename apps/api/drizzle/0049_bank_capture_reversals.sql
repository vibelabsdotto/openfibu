-- Follow-up to already applied 0048: exact signed pair-ledger effects and
-- reciprocal reversal chains, including detached offsets and year-end cutoffs.
-- No historical journal, source, snapshot, review or audit row is rewritten.
DO $migration$
DECLARE identity regprocedure; body text; definition text; name text; expected text; old text;
BEGIN
  FOR name,expected IN SELECT * FROM (VALUES
    ('booking_bank_lifecycle(bookings,date)','241affe3343604880c5ed19bd98b8143d17c6ab89790659429ec4f424d10c925'),
    ('closing_capture_sources(uuid,integer)','43e5c6afae4ff22e78448aaa8cf914a139f8ef1695e08d193e3304866029ce42'),
    ('closing_capture_guard()','5ffd58eaeabc11d1cd5be50e8180d9edde4ebea966a6d75835c5165ea5e169ef')
  ) AS targets(name,expected) LOOP
    identity:=to_regprocedure(name);
    SELECT prosrc,pg_get_functiondef(oid) INTO body,definition FROM pg_proc WHERE oid=identity;
    IF body IS NULL OR encode(sha256(convert_to(body,'UTF8')),'hex')<>expected THEN
      RAISE EXCEPTION 'bank_capture_reversal_definition_drift: %',name;
    END IF;
    IF name='booking_bank_lifecycle(bookings,date)' THEN
      body:=$body$
  WITH RECURSIVE bank_account AS (
    SELECT a.id FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND
      (a.id=b.coa_id OR (b.coa_id IS NULL AND EXISTS(
        SELECT 1 FROM bank_accounts ba WHERE ba.tenant_id=b.tenant_id AND ba.id=b.bank_account_id AND ba.skr_account=a.number)))
  ), family AS (
    SELECT e.id AS root_id, e AS node, ARRAY[e.id] AS path,
      CASE WHEN e.posting_kind='import' AND e.amount<0 THEN -1 ELSE 1 END AS direction,
      e.posting_kind='import' AS import_chain
    FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id AND e.reversal_of IS NULL
    UNION ALL
    SELECT f.root_id,r,f.path||r.id,
      CASE WHEN f.import_chain AND r.posting_kind='import' THEN f.direction ELSE 1 END,
      f.import_chain AND r.posting_kind='import'
    FROM family f JOIN bookings r ON r.tenant_id=b.tenant_id AND r.id=(f.node).reversed_by
    WHERE NOT r.id=ANY(f.path)
  ), evaluated AS (
    SELECT f.root_id,e.id,cutoff IS NULL OR e.booking_date<=cutoff AS included,
      CASE WHEN e.coa_id IN (SELECT id FROM bank_account) THEN f.direction*e.amount::numeric
        WHEN e.counter_coa_id IN (SELECT id FROM bank_account) THEN -f.direction*e.amount::numeric ELSE 0 END AS effect,
      (e.type='entry' AND e.currency=b.currency AND e.amount<>0 AND e.coa_id<>e.counter_coa_id
       AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=e.tenant_id AND a.id=e.coa_id)
       AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=e.tenant_id AND a.id=e.counter_coa_id)
       AND NOT EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=e.tenant_id AND c.parent_booking_id=e.id)
       AND (e.reversal_of IS NULL OR EXISTS(SELECT 1 FROM bookings s WHERE s.tenant_id=e.tenant_id AND s.id=e.reversal_of
         AND s.status='reversed' AND s.reversed_by=e.id AND e.booking_date>=s.booking_date
         AND e.amount::numeric=-s.amount::numeric AND e.tax_amount::numeric=-s.tax_amount::numeric
         AND ROW(e.type,e.coa_id,e.counter_coa_id,e.currency) IS NOT DISTINCT FROM ROW(s.type,s.coa_id,s.counter_coa_id,s.currency)))
       AND ((e.status IN ('draft','posted') AND e.reversed_by IS NULL AND (e.status<>'draft' OR e.reversal_of IS NULL))
         OR (e.status='reversed' AND EXISTS(SELECT 1 FROM bookings r WHERE r.tenant_id=e.tenant_id AND r.id=e.reversed_by
           AND r.reversal_of=e.id AND r.status IN ('posted','reversed') AND r.booking_date>=e.booking_date
           AND NOT r.id=ANY(f.path) AND r.amount::numeric=-e.amount::numeric AND r.tax_amount::numeric=-e.tax_amount::numeric
           AND ROW(r.type,r.coa_id,r.counter_coa_id,r.currency) IS NOT DISTINCT FROM ROW(e.type,e.coa_id,e.counter_coa_id,e.currency))))) IS TRUE AS valid,
      e.status IN ('posted','reversed') AND booking_evidence_status(e)<>'missing' AS posted
    FROM family f JOIN bookings e ON e.tenant_id=b.tenant_id AND e.id=(f.node).id
  ), roots AS (
    SELECT root_id,COALESCE(sum(effect) FILTER(WHERE included),0) AS effect,
      COALESCE(sum(effect) FILTER(WHERE included AND valid AND posted),0) AS posted_effect,
      COALESCE(bool_and(valid) FILTER(WHERE included),true) AS valid,
      COALESCE(bool_and(valid AND posted) FILTER(WHERE included),true) AS posted
    FROM evaluated GROUP BY root_id
  ), state AS (
    SELECT (SELECT count(*) FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id) AS total,
      count(*) FILTER(WHERE posted_effect<>0) AS posted,
      (count(*)>0 AND b.amount<>0 AND b.parent_booking_id IS NULL AND b.reversal_of IS NULL AND b.reversed_by IS NULL
       AND b.status<>'reversed' AND (SELECT count(*) FROM bank_account)=1
       AND NOT EXISTS(SELECT 1 FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id AND e.id NOT IN (SELECT id FROM evaluated))
       AND bool_and(valid AND (effect=0 OR sign(effect)=sign(b.amount::numeric)))
       AND sum(effect)=b.amount::numeric) IS TRUE AS complete,
      bool_and(posted) IS TRUE AS journal_complete
    FROM roots
  )
  SELECT CASE WHEN b.type<>'bank' THEN jsonb_build_object('allocation_status',NULL,'journal_status',NULL)
    ELSE jsonb_build_object(
      'allocation_status',CASE WHEN complete THEN 'complete' WHEN total=0 THEN 'unassigned' ELSE 'partial' END,
      'journal_status',CASE WHEN complete AND journal_complete AND booking_evidence_status(b)<>'missing' THEN 'posted'
        WHEN posted>0 THEN 'partial' ELSE 'unposted' END) END FROM state
$body$;
    ELSIF name='closing_capture_sources(uuid,integer)' THEN
      body:=replace(body,'WITH relevant AS MATERIALIZED','WITH RECURSIVE relevant AS MATERIALIZED');
      old:=$old$  )
  SELECT jsonb_build_object($old$;
      IF strpos(body,old)=0 THEN RAISE EXCEPTION 'bank_capture_reversal_fragment_missing'; END IF;
      body:=replace(body,old,$new$  ), allocation_family AS (
    SELECT e.id,e.reversed_by FROM bookings e WHERE e.tenant_id=t AND e.parent_booking_id IN (SELECT id FROM relevant WHERE type='bank')
    UNION
    SELECT r.id,r.reversed_by FROM bookings r JOIN allocation_family f ON r.id=f.reversed_by WHERE r.tenant_id=t
  )
  SELECT jsonb_build_object($new$);
      old:=$old$(e.parent_booking_id IN (SELECT id FROM relevant WHERE type='bank') OR e.reversal_of IN
        (SELECT id FROM bookings WHERE tenant_id=t AND parent_booking_id IN (SELECT id FROM relevant WHERE type='bank')))$old$;
      IF strpos(body,old)=0 THEN RAISE EXCEPTION 'bank_capture_reversal_inputs_missing'; END IF;
      body:=replace(body,old,'e.id IN (SELECT id FROM allocation_family)');
      body:=replace(body,'''bank-source-v1''','''bank-source-v2''');
    ELSE
      body:=replace(body,'''bank-source-v1''','''bank-source-v2''');
    END IF;
    EXECUTE replace(definition,(SELECT prosrc FROM pg_proc WHERE oid=identity),body);
  END LOOP;
END
$migration$;
