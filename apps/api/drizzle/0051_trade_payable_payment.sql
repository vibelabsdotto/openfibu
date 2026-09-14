-- Keep the non-tax payment guard, but allow the ordinary SKR04 trade-payable
-- settlement (3300 against a bank account). This adds no expense/revenue bypass.
-- Applied migration 0050 is preserved; unknown routine bodies fail closed.
DO $trade_payable_payment$
DECLARE
  routine record;
  installed record;
  definition text;
  updated_source text;
  old_fragment text := $old$IN ('1298','1360','1460')$old$;
  new_fragment text := $new$IN ('1298','1360','1460','3300')$new$;
BEGIN
  SELECT p.oid,p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT routine
    FROM pg_proc p WHERE p.oid='booking_tax_post_guard()'::regprocedure;
  IF encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex')
       <> 'ce2f82f876f8131a91ef43c6b2bd6c9ab81aab6ef0302a6ec7cc7f0532a3539a'
    OR length(routine.prosrc)-length(replace(routine.prosrc,old_fragment,''))
       <> length(old_fragment)*2 THEN
    RAISE EXCEPTION 'trade_payable_payment_guard_definition_drift';
  END IF;
  definition:=pg_get_functiondef(routine.oid);
  updated_source:=replace(routine.prosrc,old_fragment,new_fragment);
  IF length(definition)-length(replace(definition,routine.prosrc,''))<>length(routine.prosrc) THEN
    RAISE EXCEPTION 'trade_payable_payment_guard_definition_ambiguous';
  END IF;
  EXECUTE replace(definition,routine.prosrc,updated_source);
  SELECT p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT installed
    FROM pg_proc p WHERE p.oid=routine.oid;
  IF installed.prosrc IS DISTINCT FROM updated_source OR installed.attributes IS DISTINCT FROM routine.attributes THEN
    RAISE EXCEPTION 'trade_payable_payment_guard_attributes_changed';
  END IF;
END;
$trade_payable_payment$;
