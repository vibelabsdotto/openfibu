-- Clean cutover only. This migration never rewrites, deletes or reclassifies
-- financial data. Existing installations need a separately authorized new start.
-- Lock every affected source BEFORE checking it; retain locks until COMMIT so
-- a concurrent writer cannot insert between the empty check and the DDL.
DO $empty_cutover$
DECLARE table_name text; occupied boolean;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'tax_model_cutover_requires_read_committed';
  END IF;
  FOR table_name IN SELECT unnest(ARRAY[
    'accounting_periods','asset_depreciations','asset_disposals','assets','audit_events',
    'bank_account_links','bank_sources','bank_sync_runs','bank_transactions',
    'booking_capital_classifications','booking_capture_policies','booking_documents','booking_evidence','bookings',
    'closing_documents','closing_events','closing_records','closing_sources','documents',
    'filing_events','filing_records','filing_sources','invoice_attachments','invoice_corrections',
    'invoice_items','invoice_payments','invoice_pending_tax_attempts','invoice_pending_tax_outcomes',
    'invoice_refunds','invoice_required_field_requests','invoice_service_contracts','invoice_service_events',
    'invoice_tax_supplement_attempts','invoice_tax_supplement_outcomes','invoice_tax_supplements',
    'invoice_templates','invoices','reminders','trips','work_times'
  ]::text[]) ORDER BY 1 LOOP
    -- Missing tables are schema drift, not evidence that the installation is empty.
    EXECUTE format('LOCK TABLE %I.%I IN ACCESS EXCLUSIVE MODE',current_schema(),table_name);
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I)',current_schema(),table_name) INTO occupied;
    IF occupied THEN
      RAISE EXCEPTION 'tax_model_cutover_requires_empty_financial_state: %',table_name
        USING ERRCODE='23514',HINT='No data was changed. Use a separately authorized clean installation; no automatic reset is provided.';
    END IF;
  END LOOP;
  LOCK TABLE number_ranges IN ACCESS EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM number_ranges WHERE current<>0) THEN
    RAISE EXCEPTION 'tax_model_cutover_requires_empty_financial_state: number_ranges' USING ERRCODE='23514';
  END IF;
END;
$empty_cutover$;
--> statement-breakpoint
ALTER TABLE bookings
  ALTER COLUMN tax_category DROP NOT NULL,
  ALTER COLUMN tax_category DROP DEFAULT,
  ALTER COLUMN tax_rate DROP NOT NULL,
  ALTER COLUMN tax_rate DROP DEFAULT,
  ADD COLUMN tax_subcase text,
  ADD COLUMN tax_rate_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN input_tax_deduction text NOT NULL DEFAULT 'unknown',
  ADD COLUMN input_tax_deduction_percent numeric(7,4),
  ADD COLUMN input_tax_deduction_basis text,
  ADD COLUMN input_tax_deduction_reason text,
  ADD COLUMN tax_context jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN tax_model_version text NOT NULL,
  ADD COLUMN tax_rule_version text NOT NULL,
  ADD COLUMN tax_source_booking_id uuid,
  ADD CONSTRAINT bookings_tenant_tax_source_fk FOREIGN KEY (tenant_id,tax_source_booking_id)
    REFERENCES bookings(tenant_id,id) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT bookings_tax_source_role_check CHECK (
    (posting_kind='manual-tax')=(tax_source_booking_id IS NOT NULL) AND
    (tax_source_booking_id IS NULL OR (tax_source_booking_id<>id AND type='entry' AND status IN ('posted','reversed')))),
  DROP CONSTRAINT bookings_status_check,
  DROP CONSTRAINT bookings_posted_invariant_check,
  ADD CONSTRAINT bookings_status_check CHECK (status IN ('draft','posted','reversed')),
  ADD CONSTRAINT bookings_posted_invariant_check CHECK (status='draft' OR
    (type='entry' AND coa_id IS NOT NULL AND counter_coa_id IS NOT NULL AND coa_id<>counter_coa_id AND amount<>0)),
  ADD CONSTRAINT bookings_tax_rate_state_check CHECK (
    (tax_rate_status='known' AND tax_rate IS NOT NULL AND tax_rate BETWEEN 0 AND 100) OR
    (tax_rate_status IN ('not-applicable','unknown') AND tax_rate IS NULL)),
  ADD CONSTRAINT bookings_input_tax_deduction_check CHECK (
    input_tax_deduction IN ('deductible','not-deductible','to-apportion','not-applicable','unknown') AND
    (input_tax_deduction_percent IS NULL OR input_tax_deduction_percent BETWEEN 0 AND 100)),
  ADD CONSTRAINT bookings_tax_identity_check CHECK (
    (tax_category IS NULL OR (tax_category ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND tax_category NOT IN
      ('payment','exempt-review','non-taxable-capital','domestic-standard','domestic-reduced','domestic-other','domestic-zero',
       'input-standard','input-reduced','input-other','input-rc-eu-service','input-rc-third-country-service','rc-incoming-third-country-service'))) AND
    (tax_subcase IS NULL OR (tax_category IS NOT NULL AND tax_subcase ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'))),
  ADD CONSTRAINT bookings_tax_context_check CHECK (jsonb_typeof(tax_context)='object'),
  ADD CONSTRAINT bookings_tax_version_check CHECK (tax_model_version='datev-v1' AND tax_rule_version='datev-v1-2026.1');
-- The status constraint now rejects old lifecycle values even during restore.
CREATE INDEX bookings_tax_source_idx ON bookings(tenant_id,tax_source_booking_id);
CREATE UNIQUE INDEX bookings_tax_source_pair_unique ON bookings(tenant_id,tax_source_booking_id,coa_id,counter_coa_id)
  WHERE tax_source_booking_id IS NOT NULL;
-- Complete existing SKR04 charts only. Fresh-install seeding must supply these
-- accounts too; the read-only preview never creates or guesses an account.
INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name,is_default,show_in_menu,created_at,updated_at)
SELECT gen_random_uuid(),t.tenant_id,'04',v.number,v.name,true,true,now(),now()
FROM (SELECT DISTINCT tenant_id FROM chart_of_accounts WHERE framework='04') t
CROSS JOIN (VALUES ('1401','Abziehbare Vorsteuer 7%'),('1406','Abziehbare Vorsteuer 19%'),
  ('1407','Abziehbare Vorsteuer nach § 13b UStG 19%'),('3801','Umsatzsteuer 7%'),
  ('3806','Umsatzsteuer 19%'),('3837','Umsatzsteuer nach § 13b UStG 19%')) AS v(number,name)
ON CONFLICT (tenant_id,framework,number) DO NOTHING;
DROP TRIGGER bookings_legacy_insert_guard ON bookings;
DROP FUNCTION journal_legacy_insert_guard();
-- Replaced by the complete versioned case guard below, not by account guessing.
DROP TRIGGER bookings_non_taxable_capital_guard ON bookings;
DROP FUNCTION booking_non_taxable_capital_guard();
--> statement-breakpoint
-- All new tax facts belong to reversal identity. Existing to_jsonb-based journal
-- immutability, audit and booking_evidence_snapshot automatically include them.
CREATE FUNCTION booking_tax_fields(b bookings) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object(
    'tax_category',b.tax_category,'tax_subcase',b.tax_subcase,'tax_rate_status',b.tax_rate_status,'tax_rate',b.tax_rate,
    'input_tax_deduction',b.input_tax_deduction,'input_tax_deduction_percent',b.input_tax_deduction_percent,
    'input_tax_deduction_basis',b.input_tax_deduction_basis,'input_tax_deduction_reason',b.input_tax_deduction_reason,
    'tax_context',b.tax_context,'tax_model_version',b.tax_model_version,'tax_rule_version',b.tax_rule_version)
$$;
--> statement-breakpoint
-- Adapt only the tax predicates of existing source/reconciliation guards.
-- Complete prior body hashes and exact occurrence counts pin every replacement.
-- Keep their OIDs, ACLs, search paths and all evidence/account/amount checks.
DO $tax_guard_upgrade$
DECLARE change record; routine record; definition text; updated_source text; installed record;
BEGIN
  FOR change IN SELECT * FROM (VALUES
    ('journal_reversal_guard','bb2774426e21dd05389883c527e16b17909e8393312cb11816993cfffc9fc4b2',$old$OR current_row.tax_amount::numeric <> -origin.tax_amount::numeric$old$,$new$OR current_row.tax_amount::numeric <> -origin.tax_amount::numeric
      OR booking_tax_fields(current_row) IS DISTINCT FROM booking_tax_fields(origin)
      OR ((current_row.tax_source_booking_id IS NULL) IS DISTINCT FROM (origin.tax_source_booking_id IS NULL))
      OR (current_row.tax_source_booking_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM bookings s
        WHERE s.tenant_id=current_row.tenant_id AND s.id=current_row.tax_source_booking_id
          AND s.reversal_of=origin.tax_source_booking_id AND s.posting_kind='manual' AND s.tax_source_booking_id IS NULL))$new$,1),
    ('asset_depreciation_link_guard','2260aa6f7c2dc8ea2ad937bc9ff6d3b4345d978923eee199ec2c0638082c2cae',$old$b.tax_rate <> 0
    OR b.tax_category <> 'exempt-review'$old$,$new$b.tax_rate IS NOT NULL
    OR b.tax_rate_status<>'not-applicable' OR b.tax_category IS NOT NULL$new$,1),
    ('asset_disposal_link_guard','e58faa42c340b11670627e56e1e940f8c3339840651051cc01731cc294f43aaf',$old$rev.tax_category<>(CASE WHEN rev.tax_rate=7 THEN 'domestic-reduced' ELSE 'domestic-standard' END)$old$,$new$rev.tax_category IS DISTINCT FROM 'domestic-sale' OR rev.tax_rate_status<>'known'$new$,1),
    ('asset_disposal_link_guard','8e9dda7044f0a9dbbec8ec02e049b6c44e5fc5a673a9cf02285b7c1c46e50e7c',$old$v.tax_rate=0 AND v.tax_amount=0 AND v.tax_category='payment'$old$,$new$v.tax_rate IS NULL AND v.tax_rate_status='not-applicable' AND v.tax_amount=0 AND v.tax_category IS NULL$new$,1),
    ('asset_disposal_link_guard','cd53ca0f75e67c36710db07d95b6886e19c0d8c593f6d1e7c03890dc20f0e09b',$old$b.tax_rate<>0
        OR b.tax_category<>'exempt-review'$old$,$new$b.tax_rate IS NOT NULL
        OR b.tax_rate_status<>'not-applicable' OR b.tax_category IS NOT NULL$new$,1),
    ('monthly_service_journal_complete','447a237d956071392c9deb985c39aa849ab40e7d0b8d6773e5fcdb07042ad026',$old$b.tax_rate<>0 OR b.tax_category<>'payment'$old$,$new$b.tax_rate IS NOT NULL OR b.tax_rate_status<>'not-applicable' OR b.tax_category IS NOT NULL$new$,1),
    ('invoice_refund_guard','f1424012fd98751086d29bf3ba09e40e8076461f48a0909666bdabd49cb27985',$old$b.tax_rate<>(a->>'rate')::numeric$old$,$new$(CASE WHEN NEW.kind='overpayment' THEN b.tax_rate IS NOT NULL OR (a->>'rate')::numeric IS DISTINCT FROM 0 ELSE b.tax_rate IS DISTINCT FROM (a->>'rate')::numeric END)$new$,1),
    ('invoice_refund_ledger_guard','845a18b891bbd7f5b926142b3da8ceaa72147b8adabbacdb0bd99ed705ec7e30',$old$b.tax_rate=(a->>'rate')::numeric$old$,$new$b.tax_rate IS NOT DISTINCT FROM (CASE WHEN r.kind='overpayment' THEN NULL::numeric ELSE (a->>'rate')::numeric END)$new$,1),
    ('invoice_refund_ledger_guard','9566c9f5ddb7b36b4305c0101cc0b285b7143f631451d74c14c00e409de2d29f',$old$b.tax_category=(CASE WHEN r.kind='overpayment' THEN 'payment' WHEN (a->>'rate')::numeric=7 THEN 'domestic-reduced' ELSE 'domestic-standard' END)$old$,$new$b.tax_category IS NOT DISTINCT FROM (CASE WHEN r.kind='overpayment' THEN NULL::text ELSE 'domestic-sale' END)$new$,1),
    ('invoice_refund_ledger_guard','9654459040f05d77a492f497838be53589bcb1954feb3cd766397dd8a8675b0c',$old$b.tax_rate=0 AND b.tax_category='payment'$old$,$new$b.tax_rate IS NULL AND b.tax_rate_status='not-applicable' AND b.tax_category IS NULL$new$,1),
    ('invoice_credit_ledger_guard','461fce164c839e127ad82a7e0c6232d5bdd253de2aaa63aa68c9102a6dd20031',$old$CASE WHEN g.tax_rate=7 THEN 'domestic-reduced' ELSE 'domestic-standard' END$old$,$new$'domestic-sale'::text$new$,1),
    ('invoice_credit_ledger_guard','8481470e6aa4505c8e669aae0bf27072f794abd703d7c0ff2ee2361aeef43265',$old$0,0,'payment'$old$,$new$0,NULL::numeric,NULL::text$new$,4),
    ('invoice_credit_ledger_guard','ed070aa2ddcb3663c111ef8bece0804adcb86022e23689fb79474fcabda89663',$old$b.tax_rate=leg.rate AND b.tax_category=leg.category$old$,$new$b.tax_rate IS NOT DISTINCT FROM leg.rate AND b.tax_category IS NOT DISTINCT FROM leg.category$new$,1),
    ('booking_evidence_write_guard','4f15030f849b0b4481d3517c2fd55fcd8ad4c0d7d49943c035243436d16830b8',$old$b.tax_rate<>0$old$,$new$(b.tax_rate_status='unknown' OR COALESCE(b.tax_rate,0)<>0 OR b.input_tax_deduction IN ('deductible','to-apportion','unknown'))$new$,1),
    ('closing_extra_sources','0b573ea35841698c2a798803e4a93ff68869ae218f509098e36fa6b72bc2d25c',$old$,'legacy'$old$,$new$$new$,3),
    ('closing_live_sources','b0af5c54e466009850a9bc9434c2759939d124bc94c88cfb6c52d93d1d84843d',$old$,'legacy'$old$,$new$$new$,3),
    ('closing_source_set_guard','2c0fbf1b227f44dfd899471de31216578b735b08164d75494644eb7616d12dc4',$old$,'legacy'$old$,$new$$new$,1),
    ('closing_capture_sources','77f554fc712ff429d77e30992c5dc820ea769dc91c3de73fb0070bf81f024e1a',$old$,'legacy'$old$,$new$$new$,2)
  ) AS changes(name,source_sha256,old_fragment,new_fragment,occurrences) LOOP
    IF (SELECT count(*) FROM pg_proc WHERE pronamespace=current_schema()::regnamespace AND proname=change.name)<>1 THEN
      RAISE EXCEPTION 'tax_model_function_missing_or_ambiguous: %',change.name;
    END IF;
    SELECT p.oid,p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT routine
      FROM pg_proc p WHERE p.pronamespace=current_schema()::regnamespace AND p.proname=change.name;
    IF encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex')<>change.source_sha256
      OR length(routine.prosrc)-length(replace(routine.prosrc,change.old_fragment,''))<>length(change.old_fragment)*change.occurrences THEN
      RAISE EXCEPTION 'tax_model_function_definition_drift: %',change.name;
    END IF;
    definition:=pg_get_functiondef(routine.oid);
    updated_source:=replace(routine.prosrc,change.old_fragment,change.new_fragment);
    IF length(definition)-length(replace(definition,routine.prosrc,''))<>length(routine.prosrc) THEN
      RAISE EXCEPTION 'tax_model_function_definition_ambiguous: %',change.name;
    END IF;
    EXECUTE replace(definition,routine.prosrc,updated_source);
    SELECT p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT installed FROM pg_proc p WHERE p.oid=routine.oid;
    IF installed.prosrc IS DISTINCT FROM updated_source OR installed.attributes IS DISTINCT FROM routine.attributes THEN
      RAISE EXCEPTION 'tax_model_function_attributes_changed: %',change.name;
    END IF;
  END LOOP;
END;
$tax_guard_upgrade$;
--> statement-breakpoint

-- Same bounded context vocabulary as datev-v1, including draft capture.
CREATE FUNCTION booking_tax_context_valid(ctx jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE item record; component jsonb; value text; valid boolean;
BEGIN
  IF jsonb_typeof(ctx) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  FOR item IN SELECT * FROM jsonb_each(ctx) LOOP
    value:=item.value #>> '{}'; valid:=false;
    IF item.key IN ('supplier_country','customer_country','origin_country','destination_country','tax_country') THEN
      valid:=jsonb_typeof(item.value)='string' AND value=ANY(ARRAY['AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ','BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ','CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW','CX','CY','CZ','DE','DJ','DK','DM','DO','DZ','EC','EE','EG','EH','ER','ES','ET','FI','FJ','FK','FM','FO','FR','GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY','HK','HM','HN','HR','HT','HU','ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT','JE','JM','JO','JP','KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ','LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY','MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ','NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ','OM','PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY','QA','RE','RO','RS','RU','RW','SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SY','SZ','TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ','UA','UG','UM','US','UY','UZ','VA','VC','VE','VG','VI','VN','VU','WF','WS','YE','YT','ZA','ZM','ZW']);
    ELSIF item.key='vat_id' THEN
      valid:=jsonb_typeof(item.value)='string' AND value ~ '^[A-Z]{2}[A-Z0-9]{2,12}$';
    ELSIF item.key IN ('legal_basis','valuation_basis','calculation_basis','adjustment_reason','reference_object_id','customs_document_id','vehicle_id','tax_profile_id') THEN
      valid:=jsonb_typeof(item.value)='string' AND length(btrim(value))>0 AND length(value)<=4000;
    ELSIF item.key IN ('tax_profile_valid_from','tax_profile_valid_to') THEN
      valid:=jsonb_typeof(item.value)='string' AND value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND isfinite(value::date) AND to_char(value::date,'YYYY-MM-DD')=value;
    ELSIF item.key='original_tax_period' THEN valid:=jsonb_typeof(item.value)='string' AND value ~ '^[0-9]{4}-(0[1-9]|1[0-2]|Q[1-4])$';
    ELSIF item.key='reporting_scheme' THEN valid:=value=ANY(ARRAY['ustva','zm','ustva-zm','oss','ioss','foreign-return','foreign-refund','none']);
    ELSIF item.key='customer_type' THEN valid:=value=ANY(ARRAY['business','consumer','public-body']);
    ELSIF item.key='recipient_type' THEN valid:=value=ANY(ARRAY['staff','business','other']);
    ELSIF item.key='service_type' THEN valid:=value=ANY(ARRAY['service','electronic-service','telecommunications','work-supply','goods']);
    ELSIF item.key='correction_direction' THEN valid:=value=ANY(ARRAY['increase','decrease']);
    ELSIF item.key='asset_type' THEN valid:=value=ANY(ARRAY['movable','immovable','other-service','other']);
    ELSIF item.key='total_turnover_treatment' THEN valid:=value=ANY(ARRAY['included','excluded']);
    ELSIF item.key='tax_components' THEN
      IF jsonb_typeof(item.value) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
      valid:=jsonb_array_length(item.value) BETWEEN 1 AND 20;
      FOR component IN SELECT * FROM jsonb_array_elements(item.value) LOOP
        IF jsonb_typeof(component) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
        IF (component-ARRAY['kind','basis','rate','tax'])<>'{}'::jsonb OR NOT (component ?& ARRAY['kind','basis','rate','tax'])
          OR jsonb_typeof(component->'kind') IS DISTINCT FROM 'string' OR length(btrim(component->>'kind'))=0 OR length(component->>'kind')>4000
          OR jsonb_typeof(component->'basis') IS DISTINCT FROM 'number' OR jsonb_typeof(component->'tax') IS DISTINCT FROM 'number'
          OR jsonb_typeof(component->'rate') IS DISTINCT FROM 'number' THEN RETURN false; END IF;
        IF (component->>'basis')::numeric<>trunc((component->>'basis')::numeric) OR abs((component->>'basis')::numeric)>9007199254740991
          OR (component->>'tax')::numeric<>trunc((component->>'tax')::numeric) OR abs((component->>'tax')::numeric)>9007199254740991
          OR (component->>'rate')::numeric NOT BETWEEN 0 AND 100 THEN RETURN false; END IF;
      END LOOP;
    END IF;
    IF valid IS DISTINCT FROM true THEN RETURN false; END IF;
  END LOOP;
  RETURN NOT (ctx ? 'tax_profile_valid_from' AND ctx ? 'tax_profile_valid_to' AND ctx->>'tax_profile_valid_from'>ctx->>'tax_profile_valid_to');
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RETURN false;
END;
$$;
ALTER TABLE bookings ADD CONSTRAINT bookings_tax_context_values_check CHECK (booking_tax_context_valid(tax_context));
ALTER TABLE bookings ADD CONSTRAINT bookings_tax_deduction_context_check CHECK (
  (input_tax_deduction_basis IS NULL OR (length(btrim(input_tax_deduction_basis))>0 AND length(input_tax_deduction_basis)<=4000)) AND
  (input_tax_deduction_reason IS NULL OR (length(btrim(input_tax_deduction_reason))>0 AND length(input_tax_deduction_reason)<=4000)) AND
  (input_tax_deduction NOT IN ('not-applicable','unknown') OR input_tax_deduction_percent IS NULL) AND
  (input_tax_deduction<>'not-deductible' OR input_tax_deduction_percent IS NULL OR input_tax_deduction_percent=0));
--> statement-breakpoint

-- Frozen datev-v1 catalogue projection. Generated from the source AST, not a
-- second editable catalogue. Future versions require another additive migration.
CREATE FUNCTION booking_tax_capture_valid(b bookings) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE c record;
BEGIN
  IF b.tax_category IS NULL THEN RETURN b.tax_subcase IS NULL; END IF;
  SELECT * INTO c FROM (VALUES
    ('domestic-sale',ARRAY['ordinary','zero-rated-pv']::text[],ARRAY[0,7,19]::numeric[],true,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('domestic-purchase',ARRAY['ordinary']::text[],ARRAY[0,7,19]::numeric[],true,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('exempt-sale-with-deduction',ARRAY['export','section-4-nos-2-7','offshore-agreement','third-country-travel']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('exempt-sale-without-deduction',ARRAY['section-4-nos-8-following','section-4-no-12','included-in-total-turnover','excluded-from-total-turnover']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('small-business-sale',ARRAY['domestic','eu-abroad']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('eu-supply',ARRAY['ordinary','new-vehicle','foreign-origin']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('eu-own-goods-transfer',ARRAY['outgoing']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('eu-distance-sale',ARRAY['de-origin-foreign-destination','foreign-origin-de-destination-oss','foreign-origin-de-destination-ustva','foreign-origin-foreign-destination']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('eu-foreign-taxable-goods-vat-id',ARRAY['vat-identified-customer']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('eu-foreign-taxable-service',ARRAY['electronic-b2c','electronic-b2b','other-b2c','other-b2b-special-place']::text[],ARRAY[]::numeric[],true,ARRAY['known','not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('eu-b2b-service',ARRAY['section-18b-no-2']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('foreign-sale-net',ARRAY['goods','service']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('eu-triangular-transaction',ARRAY['first-customer-acquisition','first-customer-onward-supply','last-customer-acquisition']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known','not-applicable']::text[],ARRAY['deductible','not-deductible','to-apportion','not-applicable']::text[]),
    ('eu-acquisition',ARRAY['ordinary']::text[],ARRAY[0,7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('eu-new-vehicle-acquisition',ARRAY['vat-identified-supplier','other-supplier']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('eu-exempt-acquisition',ARRAY['section-4b']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('eu-own-goods-acquisition',ARRAY['incoming']::text[],ARRAY[0,7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('foreign-eu-input-tax',ARRAY['foreign-return','refund-procedure']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('import-vat',ARRAY['customs-assessment']::text[],ARRAY[0,7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-outgoing',ARRAY['foreign-recipient','domestic-recipient']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('rc-incoming-eu-service',ARRAY['b2b-service']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-foreign-service',ARRAY['other-service','work-supply']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-security-transfer',ARRAY['security-realisation']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-real-estate',ARRAY['taxable-real-estate']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-construction',ARRAY['construction-service']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-energy-foreign',ARRAY['gas','electricity']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-energy-domestic',ARRAY['gas-reseller','electricity-reseller']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-emissions',ARRAY['emission-certificates']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-scrap',ARRAY['annex-3-goods']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-cleaning',ARRAY['building-cleaning']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-gold',ARRAY['qualifying-gold']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-electronics',ARRAY['mobile-devices','tablets','game-consoles','integrated-circuits']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-annex-4',ARRAY['annex-4-goods']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('rc-incoming-telecommunications',ARRAY['telecommunications-reseller']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('deemed-goods-withdrawal',ARRAY['private-withdrawal']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('deemed-goods-use',ARRAY['private-use']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('deemed-other-service',ARRAY['private-service']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('deemed-gift',ARRAY['staff-gift','business-gift']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('agriculture-output-flat-rate',ARRAY['agriculture','forestry','regular-tax-component']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('agriculture-input-flat-rate',ARRAY['agriculture','forestry','regular-tax-component']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('agriculture-incorrect-vat',ARRAY['incorrect-vat']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('travel-margin',ARRAY['individual-margin','eligible-global-margin']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('differential-margin',ARRAY['individual-margin','global-margin']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('used-parts-output-tax',ARRAY['exchange-parts']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('used-parts-input-tax',ARRAY['exchange-parts']::text[],ARRAY[19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('vat-warehouse-release',ARRAY['warehouse-release']::text[],ARRAY[7,19]::numeric[],false,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('general-average-input-tax',ARRAY['general-average']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('input-tax-adjustment-15a',ARRAY['change-of-use','sale-or-withdrawal']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['deductible','not-deductible','to-apportion']::text[]),
    ('oss-reporting-correction',ARRAY['prior-period']::text[],ARRAY[]::numeric[],true,ARRAY['known']::text[],ARRAY['not-applicable']::text[]),
    ('subsequent-tax',ARRAY['statutory-subsequent-tax']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('incorrect-or-unauthorised-vat',ARRAY['incorrect-section-14c-1','unauthorised-section-14c-2']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[]),
    ('non-taxable-outside-exchange',ARRAY['share-capital-contribution']::text[],ARRAY[]::numeric[],false,ARRAY['not-applicable']::text[],ARRAY['not-applicable']::text[])
  ) AS cases(id,subcases,rates,selectable,rate_statuses,deductions) WHERE id=b.tax_category;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN (b.tax_subcase IS NULL OR b.tax_subcase=ANY(c.subcases))
    AND (b.tax_rate_status='unknown' OR b.tax_rate_status=ANY(c.rate_statuses))
    AND (b.tax_rate_status<>'known' OR c.selectable OR b.tax_rate=ANY(c.rates))
    AND (b.input_tax_deduction='unknown' OR b.input_tax_deduction=ANY(c.deductions));
END;
$$;
ALTER TABLE bookings ADD CONSTRAINT bookings_tax_capture_check CHECK (booking_tax_capture_valid(bookings));
--> statement-breakpoint

-- One read-only component calculator for preview, writer and deferred SQL guard.
-- amount is NET, tax_amount is the entire signed liability in SCALE=4. Numeric
-- round() is ROUND_HALF_UP, including negative reversal values.
CREATE FUNCTION booking_tax_component_plan(b bookings) RETURNS jsonb LANGUAGE plpgsql STABLE AS $$
DECLARE debit chart_of_accounts%ROWTYPE; credit chart_of_accounts%ROWTYPE; leg record;
  debit_id uuid; credit_id uuid; tax numeric; deductible numeric; expected numeric;
  rc boolean; issue text; message text; components jsonb:='[]'::jsonb;
BEGIN
  SELECT * INTO debit FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND id=b.coa_id;
  SELECT * INTO credit FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND id=b.counter_coa_id;
  rc:=b.tax_category IN ('rc-incoming-eu-service','rc-incoming-foreign-service');
  IF b.posting_kind='import' THEN
    issue:='tax_import_components_unsupported'; message:='Bruttoimporte benötigen einen gesonderten Netto-/Steuer-Aufteilungsweg und bleiben Entwurf.';
  ELSIF b.type IS DISTINCT FROM 'entry' OR b.posting_kind IS DISTINCT FROM 'manual' OR b.tax_source_booking_id IS NOT NULL
    OR b.tax_category IS NULL OR b.tax_category NOT IN ('domestic-sale','domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service')
    OR b.invoice_id IS NOT NULL OR b.invoice_payment_id IS NOT NULL OR b.invoice_correction_id IS NOT NULL
    OR b.invoice_refund_id IS NOT NULL OR b.monthly_service_event_id IS NOT NULL THEN
    issue:='tax_component_source_invalid'; message:='Steuerkomponenten benötigen eine eigenständige manuelle Netto-Journalbuchung.';
  ELSIF debit.id IS NULL OR credit.id IS NULL OR debit.id=credit.id THEN
    issue:='tax_component_accounts_required'; message:='Zwei verschiedene Konten des eigenen Mandanten sind erforderlich.';
  ELSIF debit.framework IS DISTINCT FROM '04' OR credit.framework IS DISTINCT FROM '04' THEN
    issue:='tax_components_framework_unsupported'; message:='Der Steuerkomponenten-Writer unterstützt ausschließlich SKR04, nicht SKR03 oder gemischte Kontenrahmen.';
  ELSIF (b.tax_category='domestic-sale' AND NOT (debit.number ~ '^([0-3][0-9]{3}|[1-9][0-9]{4})$' AND credit.number ~ '^4[0-9]{3}$'))
    OR (b.tax_category<>'domestic-sale' AND NOT (debit.number ~ '^([5-7][0-9]{3}|0[0-9]{3}|1[01][0-9]{2}|470|500|670)$' AND credit.number ~ '^([0-3][0-9]{3}|[1-9][0-9]{4})$'))
    OR debit.number IN ('1401','1406','1407','3801','3806','3837') OR credit.number IN ('1401','1406','1407','3801','3806','3837') THEN
    issue:='tax_component_account_direction_invalid'; message:='Verkauf benötigt Soll Bestandskonto an Haben Erlös, Einkauf/RC Soll Aufwand oder Anlage an Haben Bestandskonto. Steuerkonten sind keine Nettoquelle.';
  ELSIF b.currency IS DISTINCT FROM 'EUR' OR b.tax_rate_status IS DISTINCT FROM 'known' OR b.tax_rate IS NULL
    OR b.tax_rate NOT IN (7,19) OR (rc AND b.tax_rate<>19)
    OR b.amount IS NULL OR b.amount=0 OR b.tax_amount IS NULL
    OR abs(b.amount::numeric)>9007199254740991 OR abs(b.tax_amount::numeric)>9007199254740991 THEN
    issue:='tax_component_amount_invalid'; message:='Benötigt werden sichere EUR-Minor-Units, ein Netto-Betrag ungleich null und ein unterstützter Steuersatz.';
  ELSIF b.amount<0 AND b.reversal_of IS NULL THEN
    issue:='tax_component_reversal_required'; message:='Negative manuelle Nettoquellen benötigen einen belegten Stornobezug.';
  ELSIF (b.tax_category='domestic-sale' AND b.input_tax_deduction IS DISTINCT FROM 'not-applicable')
    OR (b.tax_category<>'domestic-sale' AND (b.input_tax_deduction IS NULL OR b.input_tax_deduction NOT IN ('deductible','not-deductible','to-apportion')))
    OR (b.input_tax_deduction='to-apportion' AND b.input_tax_deduction_percent IS NULL)
    OR (b.input_tax_deduction_percent IS NOT NULL AND b.input_tax_deduction_percent NOT BETWEEN 0 AND 100)
    OR ((b.input_tax_deduction='to-apportion' OR (b.input_tax_deduction='deductible' AND b.input_tax_deduction_percent<100))
      AND (NULLIF(btrim(b.input_tax_deduction_basis),'') IS NULL OR NULLIF(btrim(b.input_tax_deduction_reason),'') IS NULL)) THEN
    issue:='input_tax_apportionment_unconfirmed'; message:='Die Vorsteuerbehandlung und ein etwaiger Teilabzug müssen bestätigt sein.';
  END IF;
  IF issue IS NULL THEN
    expected:=round(b.amount::numeric*b.tax_rate/100);
    IF b.tax_amount::numeric<>expected AND b.tax_amount::numeric<>round(expected/100)*100 THEN
      issue:='tax_amount_inconsistent'; message:='Der gesamte Steuerbetrag entspricht nicht der Nettoquelle und ihrem Satz.';
    END IF;
  END IF;
  IF issue IS NOT NULL THEN
    RETURN jsonb_build_object('components','[]'::jsonb,'blocking_issues',jsonb_build_array(jsonb_build_object('code',issue,'message',message)));
  END IF;
  tax:=b.tax_amount::numeric;
  deductible:=CASE b.input_tax_deduction WHEN 'deductible' THEN round(tax*COALESCE(b.input_tax_deduction_percent,100)/100)
    WHEN 'to-apportion' THEN round(tax*b.input_tax_deduction_percent/100) ELSE 0 END;
  FOR leg IN SELECT * FROM (VALUES
    ('output-vat',NULL::text,CASE WHEN b.tax_rate=7 THEN '3801' ELSE '3806' END,CASE WHEN b.tax_category='domestic-sale' THEN tax ELSE 0 END),
    ('input-vat',CASE WHEN rc THEN '1407' WHEN b.tax_rate=7 THEN '1401' ELSE '1406' END,CASE WHEN rc THEN '3837' ELSE NULL END,
      CASE WHEN b.tax_category<>'domestic-sale' THEN deductible ELSE 0 END),
    ('non-deductible-vat',NULL::text,CASE WHEN rc THEN '3837' ELSE NULL END,
      CASE WHEN b.tax_category<>'domestic-sale' THEN tax-deductible ELSE 0 END)
  ) AS legs(component,debit_number,credit_number,amount) WHERE amount<>0 ORDER BY component LOOP
    debit_id:=b.coa_id; credit_id:=b.counter_coa_id;
    IF leg.debit_number IS NOT NULL THEN
      SELECT id INTO debit_id FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND framework='04' AND number=leg.debit_number;
    END IF;
    IF leg.credit_number IS NOT NULL THEN
      SELECT id INTO credit_id FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND framework='04' AND number=leg.credit_number;
    END IF;
    IF debit_id IS NULL OR credit_id IS NULL OR debit_id=credit_id THEN
      RETURN jsonb_build_object('components','[]'::jsonb,'blocking_issues',jsonb_build_array(jsonb_build_object(
        'code','tax_component_account_missing','message',format('SKR04-Steuerkonto fehlt im Mandanten: %s / %s.',leg.debit_number,leg.credit_number))));
    END IF;
    components:=components||jsonb_build_array(jsonb_build_object('coa_id',debit_id,'counter_coa_id',credit_id,
      'amount',leg.amount,'parent_booking_id',CASE WHEN rc THEN NULL::uuid ELSE b.parent_booking_id END,'component',leg.component));
  END LOOP;
  RETURN jsonb_build_object('components',components,'blocking_issues','[]'::jsonb);
END;
$$;
--> statement-breakpoint

-- Exact row cardinality, account pairs, signed amounts and provenance, not only
-- a total: a missing, extra, swapped or independently reversed leg is invalid.
CREATE FUNCTION booking_tax_components_valid(s bookings) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
DECLARE plan jsonb; leg record; c bookings%ROWTYPE; prior bookings%ROWTYPE; next bookings%ROWTYPE;
BEGIN
  IF s.status NOT IN ('posted','reversed') OR s.tax_source_booking_id IS NOT NULL THEN RETURN false; END IF;
  plan:=booking_tax_component_plan(s);
  IF jsonb_array_length(plan->'blocking_issues')<>0 THEN RETURN false; END IF;
  IF (SELECT count(*) FROM bookings WHERE tenant_id=s.tenant_id AND tax_source_booking_id=s.id)<>jsonb_array_length(plan->'components') THEN RETURN false; END IF;
  FOR leg IN SELECT * FROM jsonb_to_recordset(plan->'components') AS p(coa_id uuid,counter_coa_id uuid,amount numeric,parent_booking_id uuid,component text) LOOP
    SELECT * INTO c FROM bookings WHERE tenant_id=s.tenant_id AND tax_source_booking_id=s.id AND coa_id=leg.coa_id AND counter_coa_id=leg.counter_coa_id;
    IF NOT FOUND OR c.type<>'entry' OR c.posting_kind<>'manual-tax' OR c.status IS DISTINCT FROM s.status OR c.posted_at IS NULL
      OR c.amount::numeric<>leg.amount OR c.parent_booking_id IS DISTINCT FROM leg.parent_booking_id
      OR ROW(c.booking_date,c.tax_date,c.currency,c.contact_id,c.category_id,c.document_number,c.foreign_iban)
        IS DISTINCT FROM ROW(s.booking_date,s.tax_date,s.currency,s.contact_id,s.category_id,s.document_number,s.foreign_iban)
      OR c.bank_account_id IS NOT NULL OR c.invoice_id IS NOT NULL OR c.invoice_payment_id IS NOT NULL OR c.invoice_correction_id IS NOT NULL
      OR c.invoice_refund_id IS NOT NULL OR c.monthly_service_event_id IS NOT NULL
      OR c.tax_category IS NOT NULL OR c.tax_subcase IS NOT NULL OR c.tax_rate IS NOT NULL OR c.tax_amount<>0
      OR c.tax_rate_status<>'not-applicable' OR c.input_tax_deduction<>'not-applicable'
      OR c.input_tax_deduction_percent IS NOT NULL OR c.input_tax_deduction_basis IS NOT NULL OR c.input_tax_deduction_reason IS NOT NULL
      OR c.tax_context<>'{}'::jsonb OR c.tax_model_version<>'datev-v1' OR c.tax_rule_version<>'datev-v1-2026.1' THEN RETURN false; END IF;
    IF s.reversal_of IS NULL THEN
      IF c.reversal_of IS NOT NULL THEN RETURN false; END IF;
    ELSE
      SELECT * INTO prior FROM bookings WHERE tenant_id=s.tenant_id AND id=c.reversal_of;
      IF NOT FOUND OR prior.tax_source_booking_id IS DISTINCT FROM s.reversal_of OR prior.posting_kind<>'manual-tax'
        OR prior.status<>'reversed' OR prior.reversed_by IS DISTINCT FROM c.id
        OR ROW(prior.coa_id,prior.counter_coa_id) IS DISTINCT FROM ROW(c.coa_id,c.counter_coa_id)
        OR prior.amount::numeric<>-c.amount::numeric THEN RETURN false; END IF;
    END IF;
    IF s.status='reversed' THEN
      SELECT * INTO next FROM bookings WHERE tenant_id=s.tenant_id AND id=c.reversed_by;
      IF NOT FOUND OR next.tax_source_booking_id IS DISTINCT FROM s.reversed_by OR next.posting_kind<>'manual-tax'
        OR next.reversal_of IS DISTINCT FROM c.id OR next.status NOT IN ('posted','reversed')
        OR ROW(next.coa_id,next.counter_coa_id) IS DISTINCT FROM ROW(c.coa_id,c.counter_coa_id)
        OR next.amount::numeric<>-c.amount::numeric THEN RETURN false; END IF;
    ELSIF c.reversed_by IS NOT NULL THEN RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;
--> statement-breakpoint

-- Validate the final row after source records and evidence were inserted in the
-- same transaction. In particular, payment is never an escape from an unknown
-- or unsupported case. New drafts may retain incomplete tax facts.
CREATE FUNCTION booking_tax_post_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b bookings%ROWTYPE; generated boolean; debit chart_of_accounts%ROWTYPE; credit chart_of_accounts%ROWTYPE;
  plan jsonb;
BEGIN
  SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.id;
  IF NOT FOUND OR b.status='draft' THEN RETURN NULL; END IF;
  IF abs(b.amount::numeric)>9007199254740991 OR abs(b.tax_amount::numeric)>9007199254740991 THEN
    RAISE EXCEPTION 'unsafe_money_amount' USING ERRCODE='23514';
  END IF;
  SELECT * INTO debit FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND id=b.coa_id;
  SELECT * INTO credit FROM chart_of_accounts WHERE tenant_id=b.tenant_id AND id=b.counter_coa_id;
  IF b.currency<>'EUR' THEN
    RAISE EXCEPTION 'tax_case_posting_scope_unsupported' USING ERRCODE='23514';
  END IF;
  IF NOT isfinite(b.booking_date) OR NOT isfinite(COALESCE(b.tax_date,b.booking_date))
    OR extract(year FROM COALESCE(b.tax_date,b.booking_date))<>2026 THEN
    RAISE EXCEPTION 'tax_rule_period_unsupported' USING ERRCODE='23514';
  END IF;
  IF b.posting_kind='manual-tax' THEN
    IF NOT EXISTS(SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.tax_source_booking_id
      AND booking_tax_components_valid(s) AND booking_evidence_status(s)<>'missing') THEN
      RAISE EXCEPTION 'tax_component_source_invalid' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  generated := b.posting_kind IN ('invoice-revenue','invoice-vat','invoice-payment','invoice-vat-transfer','invoice-overpayment',
    'invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability',
    'invoice-refund','invoice-refund-vat','invoice-overpayment-refund','asset-depreciation','asset-disposal-depreciation','asset-disposal-residual',
    'monthly-service-receipt','monthly-service-complete','monthly-service-cancel','monthly-service-refund');
  IF generated AND NOT (booking_evidence_generated(b) OR
    (b.posting_kind LIKE 'monthly-service-%' AND EXISTS(SELECT 1 FROM invoice_service_events e
      WHERE e.tenant_id=b.tenant_id AND e.id=b.monthly_service_event_id AND e.invoice_id=b.invoice_id))) THEN
    RAISE EXCEPTION 'tax_component_source_required' USING ERRCODE='23514';
  END IF;
  IF b.tax_category IS NULL THEN
    IF b.tax_rate_status<>'not-applicable' OR b.tax_rate IS NOT NULL OR b.tax_amount<>0 OR b.tax_subcase IS NOT NULL
      OR b.input_tax_deduction<>'not-applicable' OR b.input_tax_deduction_percent IS NOT NULL THEN
      RAISE EXCEPTION 'tax_case_required' USING ERRCODE='23514';
    END IF;
    IF generated AND b.posting_kind NOT IN ('invoice-revenue','invoice-payment','invoice-credit-unpaid','invoice-refund') THEN
      RETURN NULL;
    END IF;
    IF b.posting_kind='payment' AND debit.framework=credit.framework AND (
      (debit.framework='04' AND (
        (debit.number ~ '^18[0-9]{2}$' AND (credit.number ~ '^18[0-9]{2}$|^[1-9][0-9]{4}$' OR credit.number IN ('1298','1360','1460'))) OR
        (credit.number ~ '^18[0-9]{2}$' AND (debit.number ~ '^18[0-9]{2}$|^[1-9][0-9]{4}$' OR debit.number IN ('1298','1360','1460'))))) OR
      (debit.framework='03' AND (
        (debit.number ~ '^12[0-9]{2}$' AND (credit.number ~ '^12[0-9]{2}$|^[1-9][0-9]{4}$' OR credit.number='1360')) OR
        (credit.number ~ '^12[0-9]{2}$' AND (debit.number ~ '^12[0-9]{2}$|^[1-9][0-9]{4}$' OR debit.number='1360'))))
    ) THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'tax_case_required' USING ERRCODE='23514';
  END IF;
  IF b.tax_category NOT IN ('domestic-sale','domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service','non-taxable-outside-exchange') THEN
    RAISE EXCEPTION 'tax_case_posting_unsupported: %',b.tax_category USING ERRCODE='23514';
  END IF;
  IF b.tax_category='non-taxable-outside-exchange' THEN
    IF b.tax_subcase IS DISTINCT FROM 'share-capital-contribution' OR b.tax_rate_status<>'not-applicable'
      OR b.tax_rate IS NOT NULL OR b.tax_amount<>0 OR b.input_tax_deduction<>'not-applicable'
      OR b.input_tax_deduction_percent IS NOT NULL
      OR (b.amount<0 AND b.reversal_of IS NULL)
      OR debit.framework IS DISTINCT FROM '04' OR credit.framework IS DISTINCT FROM '04'
      OR NOT ((b.posting_kind='manual' AND debit.number='1298' AND credit.number='2900')
        OR (b.posting_kind='payment' AND debit.number='1800' AND credit.number='1298'))
      THEN
      RAISE EXCEPTION 'invalid_share_capital_contribution' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
  END IF;
  IF b.posting_kind='payment' OR (NOT generated AND b.posting_kind NOT IN ('manual','import')) THEN
    RAISE EXCEPTION 'tax_case_posting_role_invalid' USING ERRCODE='23514';
  END IF;
  IF b.tax_rate_status<>'known' OR b.tax_rate IS NULL
    OR b.input_tax_deduction='unknown' THEN
    RAISE EXCEPTION 'tax_case_incomplete' USING ERRCODE='23514';
  END IF;
  IF ((b.input_tax_deduction='to-apportion') OR (b.input_tax_deduction='deductible' AND b.input_tax_deduction_percent<100)) AND (b.input_tax_deduction_percent IS NULL
    OR NULLIF(btrim(b.input_tax_deduction_basis),'') IS NULL OR NULLIF(btrim(b.input_tax_deduction_reason),'') IS NULL) THEN
    RAISE EXCEPTION 'input_tax_apportionment_unconfirmed' USING ERRCODE='23514';
  END IF;
  IF (b.input_tax_deduction='not-deductible' AND b.input_tax_deduction_percent IS NOT NULL AND b.input_tax_deduction_percent<>0)
    OR (b.input_tax_deduction='not-applicable' AND b.input_tax_deduction_percent IS NOT NULL) THEN
    RAISE EXCEPTION 'input_tax_deduction_conflict' USING ERRCODE='23514';
  END IF;
  IF b.tax_category='domestic-sale' THEN
    IF b.input_tax_deduction<>'not-applicable' OR b.tax_rate NOT IN (7,19) OR (b.tax_subcase IS NOT NULL AND b.tax_subcase<>'ordinary')
      OR (generated AND b.posting_kind NOT IN ('invoice-revenue','invoice-payment','invoice-credit-unpaid','invoice-refund')) THEN
      RAISE EXCEPTION 'domestic_sale_tax_combination_invalid' USING ERRCODE='23514';
    END IF;
  ELSIF b.tax_category='domestic-purchase' THEN
    IF generated OR b.tax_rate NOT IN (7,19) OR (b.tax_subcase IS NOT NULL AND b.tax_subcase<>'ordinary') OR b.input_tax_deduction NOT IN ('deductible','not-deductible','to-apportion') THEN
      RAISE EXCEPTION 'domestic_purchase_tax_combination_invalid' USING ERRCODE='23514';
    END IF;
  ELSE
    IF generated OR b.tax_rate<>19 OR b.input_tax_deduction NOT IN ('deductible','not-deductible','to-apportion')
      OR b.tax_date IS NULL OR b.tax_context->>'tax_country' IS DISTINCT FROM 'DE' OR b.tax_context->>'reporting_scheme' IS DISTINCT FROM 'ustva'
      OR COALESCE(b.tax_context->>'supplier_country','') !~ '^[A-Z]{2}$'
      OR b.tax_context->>'supplier_country'='DE'
      OR (b.tax_category='rc-incoming-eu-service' AND (COALESCE(b.tax_subcase,'b2b-service')<>'b2b-service'
        OR regexp_replace(lower(COALESCE(b.tax_context->>'legal_basis','')),'[[:space:]]','','g') !~ '§?13b(abs[.]?1|[(]1[)])'))
      OR (b.tax_category='rc-incoming-foreign-service' AND (COALESCE(b.tax_subcase,'other-service')<>'other-service'
        OR regexp_replace(lower(COALESCE(b.tax_context->>'legal_basis','')),'[[:space:]]','','g') !~ '§?13b(abs[.]?2|[(]2[)])nr[.]?1'))
      OR (b.tax_category='rc-incoming-eu-service' AND NOT (b.tax_context->>'supplier_country'=ANY(ARRAY[
        'AT','BE','BG','HR','CY','CZ','DK','EE','ES','FI','FR','GR','HU','IE','IT','LT','LU','LV','MT','NL','PL','PT','RO','SE','SI','SK']))) THEN
      RAISE EXCEPTION 'reverse_charge_context_incomplete' USING ERRCODE='23514';
    END IF;
  END IF;
  IF b.tax_category IN ('domestic-sale','domestic-purchase') AND (
    (b.tax_context ? 'tax_country' AND b.tax_context->>'tax_country'<>'DE') OR
    (b.tax_context ? 'reporting_scheme' AND b.tax_context->>'reporting_scheme'<>'ustva')) THEN
    RAISE EXCEPTION 'domestic_tax_context_mismatch' USING ERRCODE='23514';
  END IF;
  IF (b.tax_context ? 'tax_profile_valid_from' AND (b.tax_context->>'tax_profile_valid_from')::date>COALESCE(b.tax_date,b.booking_date))
    OR (b.tax_context ? 'tax_profile_valid_to' AND (b.tax_context->>'tax_profile_valid_to')::date<COALESCE(b.tax_date,b.booking_date)) THEN
    RAISE EXCEPTION 'tax_profile_period_mismatch' USING ERRCODE='23514';
  END IF;
  IF b.tax_context ?| ARRAY['tax_components','calculation_basis','valuation_basis','correction_direction','original_tax_period'] THEN
    RAISE EXCEPTION 'special_tax_calculation_unsupported' USING ERRCODE='23514';
  END IF;
  IF b.posting_kind IN ('manual','import') THEN
    plan:=booking_tax_component_plan(b);
    IF jsonb_array_length(plan->'blocking_issues')<>0 THEN
      RAISE EXCEPTION '%',plan->'blocking_issues'->0->>'code' USING ERRCODE='23514';
    END IF;
    IF NOT booking_tax_components_valid(b) THEN
      RAISE EXCEPTION 'tax_components_incomplete' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bookings_tax_post_guard AFTER INSERT OR UPDATE ON bookings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION booking_tax_post_guard();
-- A manual-tax row inherits evidence only from its proven manual source. Do not
-- let the older generic reversal shortcut bless a forged technical role.
-- Evidence snapshots retain tax_source_booking_id via to_jsonb; period guards
-- still inspect each inserted leg's own dates. No snapshot or guard is bypassed.
DO $tax_component_evidence$
DECLARE routine record; installed record; definition text; updated_source text;
BEGIN
  SELECT p.oid,p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT routine
    FROM pg_proc p WHERE p.oid='booking_evidence_generated(bookings)'::regprocedure;
  IF encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex')<>'8f1cf4dbd601be6cdb42e967b5f6f157881f25acd5dac278e48e614ab6c18353'
    OR length(routine.prosrc)-length(replace(routine.prosrc,E'\n  SELECT\n',''))<>length(E'\n  SELECT\n') THEN
    RAISE EXCEPTION 'tax_component_evidence_definition_drift';
  END IF;
  updated_source:=replace(routine.prosrc,E'\n  SELECT\n',$new$
  SELECT CASE WHEN b.posting_kind='manual-tax' THEN EXISTS(
    SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.tax_source_booking_id
      AND booking_tax_components_valid(s) AND booking_evidence_status(s)<>'missing'
  ) ELSE (
$new$)||E') END\n';
  definition:=pg_get_functiondef(routine.oid);
  IF length(definition)-length(replace(definition,routine.prosrc,''))<>length(routine.prosrc) THEN
    RAISE EXCEPTION 'tax_component_evidence_definition_ambiguous';
  END IF;
  EXECUTE replace(definition,routine.prosrc,updated_source);
  SELECT p.prosrc,to_jsonb(p)-'prosrc' AS attributes INTO STRICT installed FROM pg_proc p WHERE p.oid=routine.oid;
  IF installed.prosrc IS DISTINCT FROM updated_source OR installed.attributes IS DISTINCT FROM routine.attributes THEN
    RAISE EXCEPTION 'tax_component_evidence_attributes_changed';
  END IF;
END;
$tax_component_evidence$;
--> statement-breakpoint

DO $search_path$
BEGIN
  EXECUTE format('ALTER FUNCTION booking_tax_component_plan(bookings) SET search_path TO %I, pg_catalog, pg_temp',current_schema());
  EXECUTE format('ALTER FUNCTION booking_tax_components_valid(bookings) SET search_path TO %I, pg_catalog, pg_temp',current_schema());
  EXECUTE format('ALTER FUNCTION booking_tax_fields(bookings) SET search_path TO %I, pg_catalog, pg_temp',current_schema());
  EXECUTE format('ALTER FUNCTION booking_tax_context_valid(jsonb) SET search_path TO %I, pg_catalog, pg_temp',current_schema());
  EXECUTE format('ALTER FUNCTION booking_tax_capture_valid(bookings) SET search_path TO %I, pg_catalog, pg_temp',current_schema());
  EXECUTE format('ALTER FUNCTION booking_tax_post_guard() SET search_path TO %I, pg_catalog, pg_temp',current_schema());
END;
$search_path$;

--> statement-breakpoint
-- Actual acquisition cost includes the confirmed non-deductible VAT component.
CREATE FUNCTION booking_acquisition_cost(b bookings) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN b.posting_kind='manual' AND b.tax_source_booking_id IS NULL
    AND b.tax_category IN ('domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service')
    AND booking_tax_components_valid(b)
    THEN b.amount::numeric+b.tax_amount::numeric-CASE b.input_tax_deduction
      WHEN 'deductible' THEN round(b.tax_amount::numeric*COALESCE(b.input_tax_deduction_percent,100)/100)
      WHEN 'to-apportion' THEN round(b.tax_amount::numeric*b.input_tax_deduction_percent/100)
      ELSE 0 END ELSE NULL END
$$;
DO $asset_tax_basis$
DECLARE routine record; definition text; updated_source text;
BEGIN
  SELECT oid,prosrc INTO STRICT routine FROM pg_proc WHERE oid='asset_validate_plan(assets)'::regprocedure;
  IF encode(sha256(convert_to(routine.prosrc,'UTF8')),'hex')<>'8df8aada5a37f4d24385def5e8ee8f6040c162d82e4f538c0a5f0d6bc1b5163b'
    OR length(routine.prosrc)-length(replace(routine.prosrc,'AND b.amount = a.cost AND b.tax_amount = 0 AND b.booking_date = a.acquired_at',''))<>length('AND b.amount = a.cost AND b.tax_amount = 0 AND b.booking_date = a.acquired_at') THEN
    RAISE EXCEPTION 'tax_model_asset_definition_drift';
  END IF;
  updated_source:=replace(routine.prosrc,'AND b.amount = a.cost AND b.tax_amount = 0 AND b.booking_date = a.acquired_at','AND booking_acquisition_cost(b) = a.cost AND b.booking_date = a.acquired_at');
  definition:=pg_get_functiondef(routine.oid);
  EXECUTE replace(definition,routine.prosrc,updated_source);
  EXECUTE format('ALTER FUNCTION booking_acquisition_cost(bookings) SET search_path TO %I, pg_catalog, pg_temp',current_schema());
END;
$asset_tax_basis$;
