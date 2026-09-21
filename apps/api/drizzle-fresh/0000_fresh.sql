-- Schema-only fresh baseline of the exact historical 0064 lineage.
-- No application data, owners, privileges, or migration ledgers.
--
-- PostgreSQL database dump
--



SET LOCAL statement_timeout = 0;
SET LOCAL lock_timeout = 0;
SET LOCAL idle_in_transaction_session_timeout = 0;
SET LOCAL client_encoding = 'UTF8';
SET LOCAL standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', true);
SET LOCAL check_function_bodies = false;
SET LOCAL xmloption = content;
SET LOCAL client_min_messages = warning;
SET LOCAL row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

-- *not* creating schema, since initdb creates it


--
-- Name: asset_disposal_snapshot(uuid, uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.asset_disposal_snapshot(tid uuid, aid uuid, did uuid, iid uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
  SELECT jsonb_build_object('version',1,'convention','monthly-including-disposal-month-v1',
    'asset_id',a.id,'inventory_number',a.inventory_number,'acquired_at',a.acquired_at,'cost',a.cost,'method',a.method,
    'useful_life_years',a.useful_life_years,'declining_rate_pct',a.declining_rate_pct,
    'plan_version',a.plan_version,'plan_snapshot',a.plan_snapshot,'acquisition_booking_id',a.booking_id,
    'fixed_asset_coa_id',a.fixed_asset_coa_id,'depreciation_coa_id',a.depreciation_coa_id,
    'prior_depreciations',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.year) FROM asset_depreciations p WHERE p.tenant_id=tid AND p.asset_id=aid),'[]'::jsonb),
    'document',jsonb_build_object('id',d.id,'number',d.number,'date',d.date,'sha256',d.content_sha256,'bytes',d.bytes),
    'sale_invoice',(SELECT jsonb_build_object('id',i.id,'number',i.number,'issue_date',i.issue_date,'delivery_date',i.delivery_date,
      'net_total',i.net_total,'tax_total',i.tax_total,'gross_total',i.gross_total,'pdf_sha256',i.pdf_sha256,'xml_sha256',i.xml_sha256)
      FROM invoices i WHERE i.tenant_id=tid AND i.id=iid),
    'sale_journal',COALESCE((SELECT jsonb_agg(journal_disposal_booking_json(b) ORDER BY b.id) FROM bookings b
      WHERE b.tenant_id=tid AND b.invoice_id=iid AND b.posting_kind IN ('invoice-revenue','invoice-vat')),'[]'::jsonb))
  FROM assets a JOIN documents d ON d.tenant_id=a.tenant_id AND d.id=did WHERE a.tenant_id=tid AND a.id=aid
$$;


SET LOCAL default_tablespace = '';

SET LOCAL default_table_access_method = heap;

--
-- Name: assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    inventory_number text NOT NULL,
    name text NOT NULL,
    category_id uuid,
    acquired_at date NOT NULL,
    cost bigint NOT NULL,
    method text DEFAULT 'linear'::text NOT NULL,
    useful_life_years numeric,
    parent_id uuid,
    booking_id uuid,
    notes text DEFAULT ''::text NOT NULL,
    tenant_id uuid NOT NULL,
    basis_amount bigint,
    basis_year integer,
    plan_version integer DEFAULT 1 NOT NULL,
    disposal_year integer,
    disposal_residual bigint,
    declining_rate_pct numeric,
    fixed_asset_coa_id uuid,
    depreciation_coa_id uuid,
    plan_snapshot jsonb
);


--
-- Name: asset_disposal_values(public.assets, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.asset_disposal_values(a public.assets, day date) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE yr integer; last_year integer; remaining numeric; remaining_months integer;
  months integer; used_months integer; linear_basis numeric; linear_months integer;
  is_linear boolean; rate numeric; annual numeric; partial numeric; planned jsonb;
BEGIN
  IF a.plan_snapshot IS NULL THEN RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE='23514'; END IF;
  PERFORM asset_validate_plan(a);
  IF day < a.acquired_at THEN RAISE EXCEPTION 'asset_disposal_date_invalid' USING ERRCODE='23514'; END IF;
  yr := extract(year FROM a.acquired_at)::integer;
  last_year := extract(year FROM day)::integer;
  IF a.method = 'gwg' THEN
    RETURN jsonb_build_object('year',last_year,'book_value_start',CASE WHEN yr=last_year THEN a.cost ELSE 0 END,
      'depreciation_amount',CASE WHEN yr=last_year THEN a.cost ELSE 0 END,'residual_book_value',0);
  END IF;
  remaining := a.cost; remaining_months := a.useful_life_years * 12;
  linear_basis := a.cost; linear_months := remaining_months;
  is_linear := a.method='linear'; rate := a.declining_rate_pct;
  IF remaining_months IS NULL OR remaining_months < 1 OR remaining_months > 1200
    OR a.useful_life_years * 12 <> remaining_months
    OR (NOT is_linear AND (rate IS NULL OR rate<=0 OR rate>LEAST(30,300/a.useful_life_years)
      OR a.acquired_at < '2025-07-01' OR a.acquired_at >= '2028-01-01')) THEN
    RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE='23514';
  END IF;
  WHILE remaining_months > 0 AND remaining > 0 LOOP
    months := LEAST(remaining_months,CASE WHEN yr=extract(year FROM a.acquired_at)::integer THEN 13-extract(month FROM a.acquired_at)::integer ELSE 12 END);
    IF NOT is_linear AND 1200 >= rate * remaining_months THEN
      is_linear := true; linear_basis := remaining; linear_months := remaining_months;
    END IF;
    annual := CASE WHEN is_linear THEN round(linear_basis*months/linear_months/100)*100
      ELSE round(remaining*rate*months/12/100/100)*100 END;
    annual := CASE WHEN months=remaining_months THEN remaining ELSE LEAST(remaining,annual) END;
    SELECT value INTO planned FROM jsonb_array_elements(a.plan_snapshot) WHERE (value->>'year')::integer=yr;
    IF planned IS NULL OR (planned->>'amount')::numeric<>annual OR (planned->>'bookValueStart')::numeric<>remaining THEN
      RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE='23514';
    END IF;
    IF yr=last_year THEN
      used_months := LEAST(months,extract(month FROM day)::integer - CASE WHEN yr=extract(year FROM a.acquired_at)::integer THEN extract(month FROM a.acquired_at)::integer-1 ELSE 0 END);
      partial := CASE WHEN is_linear THEN round(linear_basis*used_months/linear_months/100)*100
        ELSE round(remaining*rate*used_months/12/100/100)*100 END;
      partial := CASE WHEN used_months=remaining_months THEN remaining ELSE LEAST(remaining,partial) END;
      RETURN jsonb_build_object('year',yr,'book_value_start',remaining,'depreciation_amount',partial,'residual_book_value',remaining-partial);
    END IF;
    remaining := remaining-annual; remaining_months := remaining_months-months; yr := yr+1;
  END LOOP;
  RETURN jsonb_build_object('year',last_year,'book_value_start',0,'depreciation_amount',0,'residual_book_value',0);
END;
$$;


--
-- Name: asset_row_audit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.asset_row_audit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE previous jsonb; following jsonb; entity_name text; row_key text; entity_key uuid; event_id uuid;
BEGIN
  previous := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  following := to_jsonb(NEW);
  entity_name := CASE WHEN TG_TABLE_NAME = 'assets' THEN 'asset' ELSE 'asset_depreciation' END;
  entity_key := COALESCE(following->>'id', following->>'asset_id')::uuid;
  row_key := CASE WHEN TG_TABLE_NAME = 'assets' THEN entity_key::text ELSE entity_key::text || ':' || (following->>'year') END;
  event_id := CASE WHEN TG_OP = 'INSERT' THEN md5(TG_TABLE_NAME || ':insert:' || NEW.tenant_id::text || ':' || row_key)::uuid ELSE gen_random_uuid() END;
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
  VALUES(event_id,NEW.tenant_id,clock_timestamp(),COALESCE(NULLIF(current_setting('vibe.actor',true),''),session_user),
    entity_name || '.db.' || lower(TG_OP),entity_name,entity_key,
    COALESCE(NULLIF(current_setting('vibe.reason',true),''),'database write'),previous,following)
  ON CONFLICT(id) DO NOTHING;
  RETURN NULL;
END;
$$;


--
-- Name: asset_validate_plan(public.assets); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.asset_validate_plan(a public.assets) RETURNS void
    LANGUAGE plpgsql
    AS $$
DECLARE item jsonb; expected_year integer; remaining numeric; amount numeric; start_value numeric; end_value numeric;
BEGIN
  IF a.plan_snapshot IS NULL THEN RETURN; END IF;
  IF jsonb_typeof(a.plan_snapshot) <> 'array' THEN
    RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
  END IF;
  IF jsonb_array_length(a.plan_snapshot) = 0 OR jsonb_array_length(a.plan_snapshot) > 1201
    OR a.cost NOT BETWEEN 1 AND 9007199254740991
    OR a.basis_amount IS DISTINCT FROM a.cost
    OR a.basis_year IS DISTINCT FROM extract(year FROM a.acquired_at)::integer
    OR a.plan_version <> 1 OR a.disposal_year IS NOT NULL OR a.disposal_residual IS NOT NULL
    OR a.method NOT IN ('linear', 'declining', 'gwg') THEN
    RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
  END IF;
  remaining := a.basis_amount; expected_year := a.basis_year;
  FOR item IN SELECT value FROM jsonb_array_elements(a.plan_snapshot) LOOP
    IF jsonb_typeof(item->'year') IS DISTINCT FROM 'number'
      OR jsonb_typeof(item->'amount') IS DISTINCT FROM 'number'
      OR jsonb_typeof(item->'bookValueStart') IS DISTINCT FROM 'number'
      OR jsonb_typeof(item->'bookValueEnd') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
    END IF;
    amount := (item->>'amount')::numeric;
    start_value := (item->>'bookValueStart')::numeric;
    end_value := (item->>'bookValueEnd')::numeric;
    IF (item->>'year')::numeric <> expected_year OR amount <> trunc(amount)
      OR amount < 0 OR start_value <> remaining OR end_value <> remaining - amount OR end_value < 0 THEN
      RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514';
    END IF;
    remaining := end_value; expected_year := expected_year + 1;
  END LOOP;
  IF remaining <> 0 THEN RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM chart_of_accounts f JOIN chart_of_accounts d ON d.tenant_id = f.tenant_id
    WHERE f.tenant_id = a.tenant_id AND f.id = a.fixed_asset_coa_id AND d.id = a.depreciation_coa_id
      AND f.framework = '04' AND d.framework = '04'
      AND ((a.method = 'gwg' AND f.number = '670' AND d.number = '6260')
        OR (a.method <> 'gwg' AND f.number IN ('470', '500') AND d.number = '6220'))
  ) THEN RAISE EXCEPTION 'asset_accounts_invalid' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM bookings b WHERE b.tenant_id = a.tenant_id AND b.id = a.booking_id
      AND b.type = 'entry' AND journal_source_ready(b) AND b.currency = 'EUR'
      AND b.coa_id = a.fixed_asset_coa_id AND b.counter_coa_id IS NOT NULL AND b.counter_coa_id <> b.coa_id
      AND booking_acquisition_cost(b) = a.cost AND b.booking_date = a.acquired_at
      AND b.reversal_of IS NULL AND b.posting_kind NOT IN ('import', 'asset-depreciation')
  ) THEN RAISE EXCEPTION 'asset_acquisition_mismatch' USING ERRCODE = '23514'; END IF;
END;
$$;


--
-- Name: booking_tax_context_valid(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_tax_context_valid(ctx jsonb) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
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
$_$;


--
-- Name: bookings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bookings (
    id uuid NOT NULL,
    type text NOT NULL,
    parent_booking_id uuid,
    booking_date date NOT NULL,
    tax_date date,
    coa_id uuid,
    counter_coa_id uuid,
    tax_rate numeric(5,2),
    tax_amount bigint DEFAULT 0 NOT NULL,
    amount bigint NOT NULL,
    currency text DEFAULT 'EUR'::text NOT NULL,
    contact_id uuid,
    category_id uuid,
    document_number text DEFAULT ''::text NOT NULL,
    foreign_iban text DEFAULT ''::text NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    reversal_of uuid,
    reversed_by uuid,
    posted_at timestamp with time zone,
    tenant_id uuid NOT NULL,
    tax_category text,
    posting_kind text DEFAULT 'manual'::text NOT NULL,
    invoice_id uuid,
    invoice_payment_id uuid,
    invoice_correction_id uuid,
    invoice_refund_id uuid,
    monthly_service_event_id uuid,
    bank_account_id uuid,
    tax_subcase text,
    tax_rate_status text DEFAULT 'unknown'::text NOT NULL,
    input_tax_deduction text DEFAULT 'unknown'::text NOT NULL,
    input_tax_deduction_percent numeric(7,4),
    input_tax_deduction_basis text,
    input_tax_deduction_reason text,
    tax_context jsonb DEFAULT '{}'::jsonb NOT NULL,
    tax_model_version text NOT NULL,
    tax_rule_version text NOT NULL,
    tax_source_booking_id uuid,
    journal_draft_version text,
    journal_group_id uuid,
    CONSTRAINT bookings_input_tax_deduction_check CHECK (((input_tax_deduction = ANY (ARRAY['deductible'::text, 'not-deductible'::text, 'to-apportion'::text, 'not-applicable'::text, 'unknown'::text])) AND ((input_tax_deduction_percent IS NULL) OR ((input_tax_deduction_percent >= (0)::numeric) AND (input_tax_deduction_percent <= (100)::numeric))))),
    CONSTRAINT bookings_journal_draft_check CHECK ((((journal_draft_version IS NULL) AND (journal_group_id IS NULL)) OR ((journal_draft_version IS NOT NULL) AND (journal_draft_version = 'period-lock-v1'::text) AND (journal_group_id IS NOT NULL) AND (type = 'entry'::text)))),
    CONSTRAINT bookings_posted_invariant_check CHECK (((status = 'draft'::text) OR ((type = 'entry'::text) AND (coa_id IS NOT NULL) AND (counter_coa_id IS NOT NULL) AND (coa_id <> counter_coa_id) AND (amount <> 0)))),
    CONSTRAINT bookings_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'posted'::text, 'reversed'::text]))),
    CONSTRAINT bookings_tax_context_check CHECK ((jsonb_typeof(tax_context) = 'object'::text)),
    CONSTRAINT bookings_tax_context_values_check CHECK (public.booking_tax_context_valid(tax_context)),
    CONSTRAINT bookings_tax_deduction_context_check CHECK ((((input_tax_deduction_basis IS NULL) OR ((length(btrim(input_tax_deduction_basis)) > 0) AND (length(input_tax_deduction_basis) <= 4000))) AND ((input_tax_deduction_reason IS NULL) OR ((length(btrim(input_tax_deduction_reason)) > 0) AND (length(input_tax_deduction_reason) <= 4000))) AND ((input_tax_deduction <> ALL (ARRAY['not-applicable'::text, 'unknown'::text])) OR (input_tax_deduction_percent IS NULL)) AND ((input_tax_deduction <> 'not-deductible'::text) OR (input_tax_deduction_percent IS NULL) OR (input_tax_deduction_percent = (0)::numeric)))),
    CONSTRAINT bookings_tax_identity_check CHECK ((((tax_category IS NULL) OR ((tax_category ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'::text) AND (tax_category <> ALL (ARRAY['payment'::text, 'exempt-review'::text, 'non-taxable-capital'::text, 'domestic-standard'::text, 'domestic-reduced'::text, 'domestic-other'::text, 'domestic-zero'::text, 'input-standard'::text, 'input-reduced'::text, 'input-other'::text, 'input-rc-eu-service'::text, 'input-rc-third-country-service'::text, 'rc-incoming-third-country-service'::text])))) AND ((tax_subcase IS NULL) OR ((tax_category IS NOT NULL) AND (tax_subcase ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'::text))))),
    CONSTRAINT bookings_tax_rate_state_check CHECK ((((tax_rate_status = 'known'::text) AND (tax_rate IS NOT NULL) AND ((tax_rate >= (0)::numeric) AND (tax_rate <= (100)::numeric))) OR ((tax_rate_status = ANY (ARRAY['not-applicable'::text, 'unknown'::text])) AND (tax_rate IS NULL)))),
    CONSTRAINT bookings_tax_source_role_check CHECK ((((posting_kind = 'manual-tax'::text) = (tax_source_booking_id IS NOT NULL)) AND ((tax_source_booking_id IS NULL) OR ((tax_source_booking_id <> id) AND (type = 'entry'::text) AND ((status = ANY (ARRAY['posted'::text, 'reversed'::text])) OR ((status = 'draft'::text) AND (journal_draft_version IS NOT NULL) AND (journal_draft_version = 'period-lock-v1'::text) AND (journal_group_id IS NOT NULL))))))),
    CONSTRAINT bookings_tax_version_check CHECK (((tax_model_version = 'datev-v1'::text) AND (tax_rule_version = 'datev-v1-2026.1'::text)))
);


--
-- Name: booking_acquisition_cost(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_acquisition_cost(b public.bookings) RETURNS numeric
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT CASE WHEN b.posting_kind='manual' AND b.tax_source_booking_id IS NULL
    AND b.tax_category IN ('domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service')
    AND booking_tax_components_valid(b)
    THEN b.amount::numeric+b.tax_amount::numeric-CASE b.input_tax_deduction
      WHEN 'deductible' THEN round(b.tax_amount::numeric*COALESCE(b.input_tax_deduction_percent,100)/100)
      WHEN 'to-apportion' THEN round(b.tax_amount::numeric*b.input_tax_deduction_percent/100)
      ELSE 0 END ELSE NULL END
$$;


--
-- Name: booking_bank_lifecycle(public.bookings, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_bank_lifecycle(b public.bookings, cutoff date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  WITH RECURSIVE bank_account AS (
    SELECT a.id FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND
      (a.id=b.coa_id OR (b.coa_id IS NULL AND EXISTS(
        SELECT 1 FROM bank_accounts ba WHERE ba.tenant_id=b.tenant_id AND ba.id=b.bank_account_id AND ba.skr_account=a.number)))
  ), family AS (
    SELECT e.id AS root_id, e AS node, ARRAY[e.id] AS path,
      CASE WHEN e.posting_kind='import' AND e.amount<0 THEN -1 ELSE 1 END AS direction,
      e.posting_kind='import' AS import_chain
    FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id AND NOT va_workflow_is_removed(e.tenant_id,'booking',e.id) AND e.reversal_of IS NULL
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
       AND NOT EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=e.tenant_id AND c.parent_booking_id=e.id AND NOT va_workflow_is_removed(c.tenant_id,'booking',c.id))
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
    SELECT (SELECT count(*) FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id AND NOT va_workflow_is_removed(e.tenant_id,'booking',e.id)) AS total,
      count(*) FILTER(WHERE posted_effect<>0) AS posted,
      (count(*)>0 AND b.amount<>0 AND b.parent_booking_id IS NULL AND b.reversal_of IS NULL AND b.reversed_by IS NULL
       AND b.status<>'reversed' AND (SELECT count(*) FROM bank_account)=1
       AND NOT EXISTS(SELECT 1 FROM bookings e WHERE e.tenant_id=b.tenant_id AND e.parent_booking_id=b.id AND NOT va_workflow_is_removed(e.tenant_id,'booking',e.id) AND e.id NOT IN (SELECT id FROM evaluated))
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
$$;


--
-- Name: booking_evidence_generated(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_evidence_generated(b public.bookings) RETURNS boolean
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE WHEN b.posting_kind='manual-tax' THEN EXISTS(
    SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.tax_source_booking_id
      AND booking_tax_components_valid(s) AND booking_evidence_status(s)<>'missing'
  ) ELSE (
    (b.reversal_of IS NOT NULL AND EXISTS(SELECT 1 FROM bookings s WHERE s.tenant_id=b.tenant_id AND s.id=b.reversal_of AND ((s.reversed_by=b.id AND s.status='reversed') OR
        (journal_protected_draft(b) AND journal_source_ready(s) AND s.reversed_by IS NULL))))
    OR (b.posting_kind IN ('invoice-revenue','invoice-vat') AND EXISTS(SELECT 1 FROM invoices i WHERE i.tenant_id=b.tenant_id AND i.id=b.invoice_id AND i.status<>'draft' AND i.pdf_sha256 IS NOT NULL AND (i.xml_sha256 IS NOT NULL OR (i.invoice_format='pdf' AND i.pdf_business_case='domestic-standard' AND i.pdf_recipient_consent AND i.finalized_xml IS NULL AND i.xml_sha256 IS NULL))))
    OR (b.posting_kind IN ('invoice-payment','invoice-overpayment','invoice-vat-transfer') AND EXISTS(SELECT 1 FROM invoice_payments p WHERE p.tenant_id=b.tenant_id AND p.id=b.invoice_payment_id AND p.invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-credit-unpaid','invoice-credit-paid','invoice-credit-vat','invoice-credit-vat-pending','invoice-credit-liability') AND EXISTS(SELECT 1 FROM invoice_corrections c WHERE c.tenant_id=b.tenant_id AND c.id=b.invoice_correction_id AND c.original_invoice_id=b.invoice_id))
    OR (b.posting_kind IN ('invoice-refund','invoice-refund-vat','invoice-overpayment-refund') AND EXISTS(SELECT 1 FROM invoice_refunds r WHERE r.tenant_id=b.tenant_id AND r.id=b.invoice_refund_id AND r.invoice_id=b.invoice_id))
    OR (b.posting_kind='asset-depreciation' AND EXISTS(SELECT 1 FROM asset_depreciations a WHERE a.tenant_id=b.tenant_id AND a.booking_id=b.id))
    OR (b.posting_kind IN ('asset-disposal-depreciation','asset-disposal-residual') AND EXISTS(SELECT 1 FROM asset_disposals a WHERE a.tenant_id=b.tenant_id AND CASE WHEN b.posting_kind='asset-disposal-depreciation' THEN a.depreciation_booking_id ELSE a.residual_booking_id END=b.id))
) END
$$;


--
-- Name: booking_evidence_owner(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_evidence_owner(t uuid, actor text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT EXISTS(SELECT 1 FROM "user" WHERE tenant_id=t AND email=actor AND role='owner' AND NOT disabled)
$$;


--
-- Name: booking_evidence_snapshot(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_evidence_snapshot(b public.bookings) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT (journal_booking_json(b)-ARRAY['status','posted_at','updated_at','reversed_by'])
    - CASE WHEN b.bank_account_id IS NULL THEN ARRAY['bank_account_id'] ELSE ARRAY[]::text[] END
$$;


--
-- Name: booking_evidence_status(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_evidence_status(b public.bookings) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT CASE WHEN b.type='entry' AND booking_evidence_generated(b) THEN 'generated_source' ELSE COALESCE((
    SELECT CASE e.kind WHEN 'original' THEN 'verified_original' ELSE 'internal_exception' END
      FROM booking_evidence e WHERE e.tenant_id=b.tenant_id AND e.booking_id=b.id AND e.kind IN ('original','internal_exception')
        AND e.booking_snapshot=booking_evidence_snapshot(b) AND booking_evidence_valid(e)
      ORDER BY CASE e.kind WHEN 'internal_exception' THEN 0 ELSE 1 END,e.reviewed_at DESC LIMIT 1),'missing') END
$$;


--
-- Name: booking_evidence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_evidence (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    kind text NOT NULL,
    document_id uuid NOT NULL,
    document_sha256 text NOT NULL,
    document_bytes integer NOT NULL,
    content_base64 text NOT NULL,
    booking_snapshot jsonb NOT NULL,
    reason text DEFAULT ''::text NOT NULL,
    no_input_vat boolean DEFAULT false NOT NULL,
    reviewed_by text NOT NULL,
    reviewed_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT booking_evidence_check CHECK (((kind = 'original'::text) OR ((length(btrim(reason)) >= 10) AND (length(btrim(reason)) <= 4000)))),
    CONSTRAINT booking_evidence_check1 CHECK (((kind <> 'internal_exception'::text) OR no_input_vat)),
    CONSTRAINT booking_evidence_document_bytes_check CHECK (((document_bytes >= 1) AND (document_bytes <= 26214400))),
    CONSTRAINT booking_evidence_document_sha256_check CHECK ((document_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT booking_evidence_kind_check CHECK ((kind = ANY (ARRAY['original'::text, 'internal_exception'::text, 'capture_review'::text]))),
    CONSTRAINT booking_evidence_reason_check CHECK ((length(reason) <= 4000)),
    CONSTRAINT booking_evidence_reviewed_by_check CHECK ((btrim(reviewed_by) <> ''::text))
);


--
-- Name: booking_evidence_valid(public.booking_evidence); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_evidence_valid(e public.booking_evidence) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT EXISTS(SELECT 1 FROM documents d JOIN booking_documents l ON l.tenant_id=d.tenant_id AND l.document_id=d.id
    WHERE d.tenant_id=e.tenant_id AND d.id=e.document_id AND l.booking_id=e.booking_id
      AND d.content_sha256=e.document_sha256 AND d.bytes=e.document_bytes
      AND d.path<>''
      AND octet_length(decode(e.content_base64,'base64'))=e.document_bytes
      AND encode(sha256(decode(e.content_base64,'base64')),'hex')=e.document_sha256)
$$;


--
-- Name: booking_tax_capture_valid(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_tax_capture_valid(b public.bookings) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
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


--
-- Name: booking_tax_component_plan(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_tax_component_plan(b public.bookings) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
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
$_$;


--
-- Name: booking_tax_components_valid(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_tax_components_valid(s public.bookings) RETURNS boolean
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
DECLARE plan jsonb; leg record; c bookings%ROWTYPE; prior bookings%ROWTYPE; next bookings%ROWTYPE;
BEGIN
  IF (s.status NOT IN ('posted','reversed') AND NOT (s.status='draft' AND s.posted_at IS NULL
      AND (journal_protected_draft(s) OR EXISTS(SELECT 1 FROM bookings d
        WHERE d.tenant_id=s.tenant_id AND d.tax_source_booking_id=s.id AND journal_protected_draft(d)))))
      OR s.tax_source_booking_id IS NOT NULL THEN RETURN false; END IF;
  plan:=booking_tax_component_plan(s);
  IF jsonb_array_length(plan->'blocking_issues')<>0 THEN RETURN false; END IF;
  IF (SELECT count(*) FROM bookings WHERE tenant_id=s.tenant_id AND tax_source_booking_id=s.id)<>jsonb_array_length(plan->'components') THEN RETURN false; END IF;
  FOR leg IN SELECT * FROM jsonb_to_recordset(plan->'components') AS p(coa_id uuid,counter_coa_id uuid,amount numeric,parent_booking_id uuid,component text) LOOP
    SELECT * INTO c FROM bookings WHERE tenant_id=s.tenant_id AND tax_source_booking_id=s.id AND coa_id=leg.coa_id AND counter_coa_id=leg.counter_coa_id;
    IF NOT FOUND OR c.type<>'entry' OR c.posting_kind<>'manual-tax' OR c.status IS DISTINCT FROM s.status OR (CASE WHEN s.status='draft'
        THEN NOT journal_protected_draft(c) ELSE c.posted_at IS NULL END)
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
        OR (CASE WHEN s.status='draft' THEN NOT journal_source_ready(prior) OR prior.reversed_by IS NOT NULL
        ELSE prior.status<>'reversed' OR prior.reversed_by IS DISTINCT FROM c.id END)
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


--
-- Name: booking_tax_fields(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_tax_fields(b public.bookings) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT jsonb_build_object(
    'tax_category',b.tax_category,'tax_subcase',b.tax_subcase,'tax_rate_status',b.tax_rate_status,'tax_rate',b.tax_rate,
    'input_tax_deduction',b.input_tax_deduction,'input_tax_deduction_percent',b.input_tax_deduction_percent,
    'input_tax_deduction_basis',b.input_tax_deduction_basis,'input_tax_deduction_reason',b.input_tax_deduction_reason,
    'tax_context',b.tax_context,'tax_model_version',b.tax_model_version,'tax_rule_version',b.tax_rule_version)
$$;


--
-- Name: capital_classification_eligible(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.capital_classification_eligible(b public.bookings) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT COALESCE(b.status='posted' AND b.type='entry' AND b.posting_kind='manual'
    AND b.parent_booking_id IS NULL AND b.reversal_of IS NULL AND b.reversed_by IS NULL
    AND b.invoice_id IS NULL AND b.invoice_payment_id IS NULL AND b.invoice_correction_id IS NULL AND b.invoice_refund_id IS NULL
    AND b.tax_category='exempt-review' AND b.amount>0 AND b.currency='EUR' AND b.tax_rate=0 AND b.tax_amount=0
    AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id=b.coa_id AND a.framework='04' AND a.number='1298')
    AND EXISTS(SELECT 1 FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id=b.counter_coa_id AND a.framework='04' AND a.number='2900')
    AND NOT EXISTS(SELECT 1 FROM bookings r WHERE r.tenant_id=b.tenant_id AND (r.reversal_of=b.id OR r.parent_booking_id=b.id)),false)
$$;


--
-- Name: capital_classification_snapshot(public.bookings, public.booking_evidence); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.capital_classification_snapshot(b public.bookings, e public.booking_evidence) RETURNS jsonb
    LANGUAGE sql STABLE
    SET "TimeZone" TO 'UTC'
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT jsonb_build_object('version',1,'booking',journal_booking_json(b)
    - CASE WHEN b.bank_account_id IS NULL THEN ARRAY['bank_account_id'] ELSE ARRAY[]::text[] END,
    'evidence',to_jsonb(e)-'content_base64',
    'accounts',(SELECT jsonb_agg(jsonb_build_object('id',a.id,'tenant_id',a.tenant_id,'framework',a.framework,'number',a.number) ORDER BY a.id)
      FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id IN (b.coa_id,b.counter_coa_id)))
$$;


--
-- Name: booking_capital_classifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_capital_classifications (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    booking_id uuid NOT NULL,
    document_id uuid NOT NULL,
    evidence_id uuid NOT NULL,
    previous_category text NOT NULL,
    effective_category text NOT NULL,
    source_snapshot jsonb NOT NULL,
    source_hash text NOT NULL,
    reason text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT booking_capital_classifications_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT booking_capital_classifications_effective_category_check CHECK ((effective_category = 'non-taxable-capital'::text)),
    CONSTRAINT booking_capital_classifications_previous_category_check CHECK ((previous_category = 'exempt-review'::text)),
    CONSTRAINT booking_capital_classifications_reason_check CHECK (((length(btrim(reason)) >= 10) AND (length(btrim(reason)) <= 2000))),
    CONSTRAINT booking_capital_classifications_source_hash_check CHECK ((source_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT booking_capital_classifications_source_snapshot_check CHECK ((jsonb_typeof(source_snapshot) = 'object'::text))
);


--
-- Name: capital_classification_valid(public.booking_capital_classifications); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.capital_classification_valid(c public.booking_capital_classifications) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT EXISTS(SELECT 1 FROM bookings b JOIN booking_evidence e ON e.tenant_id=b.tenant_id AND e.booking_id=b.id
    WHERE b.tenant_id=c.tenant_id AND b.id=c.booking_id AND e.id=c.evidence_id AND e.document_id=c.document_id
      AND c.previous_category='exempt-review' AND c.effective_category='non-taxable-capital'
      AND capital_classification_eligible(b) AND e.kind='original' AND booking_evidence_valid(e)
      AND e.booking_snapshot=booking_evidence_snapshot(b)
      AND c.source_snapshot=capital_classification_snapshot(b,e)
      AND c.source_hash=encode(sha256(convert_to(c.source_snapshot::text,'UTF8')),'hex'))
$$;


--
-- Name: closing_canonical_json(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_canonical_json(value jsonb) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT
    AS $$
  SELECT CASE jsonb_typeof(value)
    WHEN 'object' THEN '{' || COALESCE((SELECT string_agg(to_jsonb(key)::text || ':' || closing_canonical_json(v), ',' ORDER BY key COLLATE "C") FROM jsonb_each(value) e(key,v)), '') || '}'
    WHEN 'array' THEN '[' || COALESCE((SELECT string_agg(closing_canonical_json(v), ',' ORDER BY n) FROM jsonb_array_elements(value) WITH ORDINALITY e(v,n)), '') || ']'
    WHEN 'number' THEN trim_scale(value::text::numeric)::text
    ELSE value::text END
$$;


--
-- Name: closing_capture_reviewed(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_capture_reviewed(b public.bookings) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT EXISTS(SELECT 1 FROM booking_evidence e
    WHERE e.tenant_id=b.tenant_id AND e.booking_id=b.id AND e.kind='capture_review'
      AND e.booking_snapshot=booking_evidence_snapshot(b) AND booking_evidence_valid(e)
      AND e.reviewed_at >= COALESCE((SELECT a.occurred_at FROM audit_events a
        WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND a.action='booking.db.insert'
        ORDER BY a.occurred_at,a.id LIMIT 1),'-infinity'::timestamptz)
      AND e.reviewed_at >= COALESCE((SELECT a.occurred_at FROM audit_events a
        WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND
          ((a.action='booking.db.insert' AND a.after->>'status'='posted') OR
           (a.action='booking.db.update' AND a.before->>'status'='draft' AND a.after->>'status'='posted'))
        ORDER BY a.occurred_at,a.id LIMIT 1),'-infinity'::timestamptz))
$$;


--
-- Name: closing_capture_sources(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_capture_sources(t uuid, y integer) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  WITH RECURSIVE relevant AS MATERIALIZED (
    SELECT b.* FROM bookings b
    LEFT JOIN LATERAL (SELECT a.after->>'booking_date' AS business_date FROM audit_events a
      WHERE a.tenant_id=b.tenant_id AND a.entity_id=b.id AND a.action='booking.db.insert'
      ORDER BY a.occurred_at,a.id LIMIT 1) cap ON true
    WHERE b.tenant_id=t AND NOT va_workflow_is_removed(b.tenant_id,'booking',b.id) AND (COALESCE(cap.business_date,b.booking_date::text)<=make_date(y,12,31)::text
      OR (b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('draft','posted','reversed')))
  ), allocation_family AS (
    SELECT e.id,e.reversed_by FROM bookings e WHERE e.tenant_id=t AND NOT va_workflow_is_removed(e.tenant_id,'booking',e.id) AND e.parent_booking_id IN (SELECT id FROM relevant WHERE type='bank')
    UNION
    SELECT r.id,r.reversed_by FROM bookings r JOIN allocation_family f ON r.id=f.reversed_by WHERE r.tenant_id=t
  )
  SELECT jsonb_build_object(
    'lifecycle_version','bank-source-v2',
    'bank_accounts',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM bank_accounts a WHERE a.tenant_id=t),'[]'::jsonb),
    'allocation_inputs',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM bookings e WHERE e.tenant_id=t AND
      e.id IN (SELECT id FROM allocation_family)),'[]'::jsonb),
    'bank_lifecycles',COALESCE((SELECT jsonb_agg(jsonb_build_object('booking_id',b.id)||booking_bank_lifecycle(b,make_date(y,12,31)) ORDER BY b.id)
      FROM bookings b JOIN relevant r ON r.id=b.id WHERE b.type='bank'),'[]'::jsonb),
    'bookings',COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM relevant b),'[]'::jsonb),
    'policies',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.created_at,p.id) FROM booking_capture_policies p WHERE p.tenant_id=t),'[]'::jsonb),
    'reviews',COALESCE((SELECT jsonb_agg(to_jsonb(e)-'content_base64' ORDER BY e.reviewed_at,e.id)
      FROM booking_evidence e WHERE e.tenant_id=t AND e.booking_id IN (SELECT id FROM relevant)),'[]'::jsonb),
    'approval_blocking_ids',COALESCE((SELECT jsonb_agg(b.id ORDER BY b.id) FROM bookings b JOIN relevant r ON r.id=b.id
      WHERE (b.type='entry' AND b.status IN ('draft')) OR booking_evidence_status(b)='missing' OR
        (b.type='bank' AND booking_bank_lifecycle(b,make_date(y,12,31))->>'journal_status'<>'posted')),'[]'::jsonb))
$$;


--
-- Name: closing_extra_sources(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_extra_sources(t uuid, y integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $_$
DECLARE result jsonb; disposals jsonb := '[]'::jsonb;
BEGIN
 -- Migration 0023 is additive and comes later. Resolve its relation at runtime
 -- so this migration also applies to an upgrade without disabling guards.
 IF to_regclass('asset_disposals') IS NOT NULL THEN
   EXECUTE 'SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.id),''[]''::jsonb) FROM asset_disposals d WHERE d.tenant_id=$1 AND d.disposed_at<=make_date($2,12,31)' INTO disposals USING t,y;
 END IF;
 SELECT jsonb_build_object('asset_disposals',disposals,
 'invoices',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoices i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_id=i.id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb),
 'invoice_items',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoice_items i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_id=i.invoice_id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb),
 'invoice_corrections',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM invoice_corrections i WHERE i.tenant_id=t AND EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=t AND b.invoice_correction_id=i.id AND b.type='entry' AND b.status IN ('posted','reversed') AND b.booking_date<=make_date(y,12,31))),'[]'::jsonb)) INTO result;
 RETURN result;
END;
$_$;


--
-- Name: closing_insert_audit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_insert_audit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 INSERT INTO audit_events(id,tenant_id,actor,action,entity,entity_id,reason,after)
 VALUES(gen_random_uuid(),NEW.tenant_id,COALESCE(to_jsonb(NEW)->>'created_by',NULLIF(current_setting('vibe.actor',true),''),current_user),
 TG_ARGV[0] || '.db.insert',TG_ARGV[0],COALESCE(to_jsonb(NEW)->>'closing_id',to_jsonb(NEW)->>'id')::uuid,
 COALESCE(to_jsonb(NEW)->>'reason',to_jsonb(NEW)->>'note',NULLIF(current_setting('vibe.reason',true),''),'Abschlussvorbereitung'),to_jsonb(NEW)-'content_base64');
 RETURN NULL;
END;
$$;


--
-- Name: closing_live_sources(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_live_sources(t uuid, y integer) RETURNS jsonb
    LANGUAGE sql STABLE
    AS $$
 SELECT jsonb_build_object(
  'bookings', COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','reversed')), '[]'::jsonb),
  'drafts', COALESCE((SELECT jsonb_agg(journal_booking_json(b) ORDER BY b.id) FROM bookings b WHERE b.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status='draft' AND NOT va_workflow_is_removed(b.tenant_id,'booking',b.id)), '[]'::jsonb),
  'accounts', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM chart_of_accounts c WHERE c.tenant_id=t), '[]'::jsonb),
  'assets', COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM assets a WHERE a.tenant_id=t AND a.acquired_at<=make_date(y,12,31)), '[]'::jsonb),
  'depreciations', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.asset_id,d.year) FROM asset_depreciations d JOIN assets a ON a.tenant_id=d.tenant_id AND a.id=d.asset_id WHERE d.tenant_id=t AND d.year<=y AND a.acquired_at<=make_date(y,12,31)), '[]'::jsonb),
  'asset_categories', COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM asset_categories c WHERE EXISTS(SELECT 1 FROM assets a WHERE a.tenant_id=t AND a.category_id=c.id AND a.acquired_at<=make_date(y,12,31))), '[]'::jsonb),
  'document_links', COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.booking_id,d.document_id) FROM booking_documents d JOIN bookings b ON b.tenant_id=d.tenant_id AND b.id=d.booking_id WHERE d.tenant_id=t AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','reversed')), '[]'::jsonb),
  'documents', COALESCE((SELECT jsonb_agg(to_jsonb(d)-'path' ORDER BY d.id) FROM documents d WHERE d.tenant_id=t AND EXISTS(SELECT 1 FROM booking_documents bd JOIN bookings b ON b.tenant_id=bd.tenant_id AND b.id=bd.booking_id WHERE bd.tenant_id=t AND bd.document_id=d.id AND b.type='entry' AND b.booking_date<=make_date(y,12,31) AND b.status IN ('posted','reversed'))), '[]'::jsonb)
 ) || closing_extra_sources(t,y)
$$;


--
-- Name: closing_lock(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_lock(t uuid, y integer) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF current_setting('transaction_isolation') <> 'read committed' THEN RAISE EXCEPTION 'closing_requires_read_committed' USING ERRCODE='23514'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('closing:' || t::text || ':' || y::text,0));
END;
$$;


--
-- Name: closing_lock_sources(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_lock_sources() RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
  LOCK TABLE bookings,chart_of_accounts,assets,asset_depreciations,asset_categories,
    booking_documents,documents,invoices,invoice_items,invoice_corrections IN SHARE MODE;
  IF to_regclass('asset_disposals') IS NOT NULL THEN EXECUTE 'LOCK TABLE asset_disposals IN SHARE MODE'; END IF;
  LOCK TABLE bank_accounts,booking_evidence,booking_capture_policies,
    invoice_service_contracts,invoice_service_events,invoice_payments IN SHARE MODE;
END;
$$;


--
-- Name: closing_monthly_report(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.closing_monthly_report(t uuid, y integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
DECLARE c invoice_service_contracts%ROWTYPE; e invoice_service_events%ROWTYPE;
  invoice jsonb; related jsonb; events jsonb; state jsonb; item jsonb; fact jsonb; allocation jsonb;
  sources jsonb := '[]'; issues jsonb := '[]'; cash jsonb := '[]'; identity jsonb;
  basis numeric := 0; tax numeric := 0; gross numeric; allocated_tax numeric;
  cash_gross numeric := 0; cash_net numeric := 0; cash_tax numeric := 0;
  first_day text := make_date(y,1,1)::text; last_day text := make_date(y,12,31)::text;
  original_valid boolean;
BEGIN
  FOR c IN SELECT * FROM invoice_service_contracts WHERE tenant_id=t ORDER BY invoice_id LOOP
    SELECT jsonb_build_object(
      'id',i.id,'number',i.number,'issue_date',i.issue_date,'delivery_date',i.delivery_date,
      'due_date',i.due_date,'payment_terms',i.payment_terms,'seller_snapshot',i.seller_snapshot,
      'buyer_snapshot',i.buyer_snapshot,'net_total',i.net_total::text,'tax_total',i.tax_total::text,
      'gross_total',i.gross_total::text,'document_type',i.document_type,'invoice_format',i.invoice_format,
      'pdf_business_case',i.pdf_business_case,'pdf_recipient_consent',i.pdf_recipient_consent,
      'finalized_pdf_b64',i.finalized_pdf_b64,'pdf_sha256',i.pdf_sha256,
      'finalized_xml',i.finalized_xml,'xml_sha256',i.xml_sha256)
    INTO invoice FROM invoices i WHERE i.tenant_id=t AND i.id=c.invoice_id;
    events := '[]'; state := c.initial_state;
    FOR e IN SELECT * FROM invoice_service_events WHERE tenant_id=t AND invoice_id=c.invoice_id ORDER BY version LOOP
      -- Drizzle raw queries return PostgreSQL timestamp text, not JSON's ISO T.
      events := events || jsonb_build_array(to_jsonb(e)||jsonb_build_object('created_at',e.created_at::text));
      state := e.state;
      FOR fact IN SELECT value FROM jsonb_array_elements(e.tax_facts) LOOP
        IF fact->>'date' BETWEEN first_day AND last_day
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) p
          WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=e.tenant_id
            AND b.id=(p->>'id')::uuid AND b.monthly_service_event_id=e.id
            AND b.status IN ('posted','reversed'))) THEN
          basis := basis+(fact->>'basis')::numeric; tax := tax+(fact->>'tax')::numeric;
        END IF;
      END LOOP;
      IF e.command->>'date' BETWEEN first_day AND last_day
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(e.postings) p
          WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=e.tenant_id
            AND b.id=(p->>'id')::uuid AND b.monthly_service_event_id=e.id
            AND b.status IN ('posted','reversed'))) THEN
        IF e.command->>'type'='receipt' THEN
          FOR allocation IN SELECT value FROM jsonb_array_elements(e.state->'receipts') WHERE value->>'event_id'=e.id::text LOOP
            gross := (allocation->>'gross')::numeric; allocated_tax := (allocation->>'tax')::numeric;
            cash := cash || jsonb_build_array(jsonb_build_object(
              'invoice_id',c.invoice_id,'event_id',e.id,'source_event_id',e.id,'source_bank_id',e.source_bank_id,
              'invoice_payment_id',e.invoice_payment_id,'item_id',allocation->'item_id','date',e.command->'date',
              'kind','receipt','revenue_coa_id',c.account_ids->'revenue','gross',gross,'net',gross-allocated_tax,'tax',allocated_tax));
            cash_gross:=cash_gross+gross; cash_net:=cash_net+gross-allocated_tax; cash_tax:=cash_tax+allocated_tax;
          END LOOP;
        ELSIF e.command->>'type'='refund' THEN
          gross := -(e.command->>'gross')::numeric;
          SELECT COALESCE(sum((v->>'tax')::numeric),0) INTO allocated_tax FROM jsonb_array_elements(e.tax_facts) v;
          cash := cash || jsonb_build_array(jsonb_build_object(
            'invoice_id',c.invoice_id,'event_id',e.id,'source_event_id',e.command->'source_event_id','source_bank_id',e.source_bank_id,
            'invoice_payment_id',e.invoice_payment_id,'item_id',e.command->'item_id','date',e.command->'date',
            'kind','refund','revenue_coa_id',c.account_ids->'revenue','gross',gross,'net',gross-allocated_tax,'tax',allocated_tax));
          cash_gross:=cash_gross+gross; cash_net:=cash_net+gross-allocated_tax; cash_tax:=cash_tax+allocated_tax;
        END IF;
      END IF;
    END LOOP;
    BEGIN
      original_valid := octet_length(decode(invoice->>'finalized_pdf_b64','base64'))>0
        AND encode(sha256(decode(invoice->>'finalized_pdf_b64','base64')),'hex')=invoice->>'pdf_sha256';
    EXCEPTION WHEN invalid_parameter_value THEN original_valid:=false;
    END;
    IF original_valid IS DISTINCT FROM true THEN
      issues := issues || jsonb_build_array(jsonb_build_object('invoice_id',c.invoice_id,'reason','monthly_invoice_original_invalid'));
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(state->'items') LOOP
      IF item->>'service_period_end'<=last_day AND NOT EXISTS(
        SELECT 1 FROM invoice_service_events ev WHERE ev.tenant_id=t AND ev.invoice_id=c.invoice_id
          AND ev.command->>'type' IN ('complete','cancel') AND ev.command->>'item_id'=item->>'id' AND ev.command->>'date'<=last_day
      ) THEN issues := issues || jsonb_build_array(jsonb_build_object('invoice_id',c.invoice_id,'item_id',item->'id','reason','service_completion_unconfirmed')); END IF;
    END LOOP;
    WITH ev AS (SELECT * FROM invoice_service_events WHERE tenant_id=t AND invoice_id=c.invoice_id),
    journal AS (SELECT b.* FROM bookings b WHERE b.tenant_id=t AND b.monthly_service_event_id IN (SELECT id FROM ev)),
    banks AS (SELECT b.* FROM bookings b WHERE b.tenant_id=t AND b.id IN (SELECT source_bank_id FROM ev)),
    links AS (SELECT d.* FROM booking_documents d WHERE d.tenant_id=t AND d.booking_id IN (SELECT id FROM journal UNION SELECT id FROM banks)),
    reviews AS (SELECT r.* FROM booking_evidence r WHERE r.tenant_id=t AND r.booking_id IN (SELECT id FROM journal UNION SELECT id FROM banks))
    SELECT jsonb_build_object(
      'invoice_items',COALESCE((SELECT jsonb_agg(to_jsonb(i)||jsonb_build_object('net_price',i.net_price::text) ORDER BY i.position,i.id) FROM invoice_items i WHERE i.tenant_id=t AND i.invoice_id=c.invoice_id),'[]'),
      'source_banks',COALESCE((SELECT jsonb_agg(journal_booking_json(b)||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) ORDER BY b.id) FROM banks b),'[]'),
      'invoice_payments',COALESCE((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text) ORDER BY p.id) FROM invoice_payments p WHERE p.tenant_id=t AND p.id IN (SELECT invoice_payment_id FROM ev)),'[]'),
      'journal',COALESCE((SELECT jsonb_agg(journal_booking_json(b)||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) ORDER BY b.id) FROM journal b),'[]'),
      'booking_evidence',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM reviews r),'[]'),
      'document_links',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.booking_id,d.document_id) FROM links d),'[]'),
      'documents',COALESCE((SELECT jsonb_agg(to_jsonb(d)-'path' ORDER BY d.id) FROM documents d WHERE d.tenant_id=t AND d.id IN (
        SELECT c.document_id UNION SELECT document_id FROM ev UNION SELECT document_id FROM links UNION SELECT document_id FROM reviews)),'[]'),
      'accounts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'framework',a.framework,'number',a.number,'name',a.name) ORDER BY a.id)
        FROM chart_of_accounts a WHERE a.tenant_id=t AND a.id IN (SELECT value::uuid FROM jsonb_each_text(c.account_ids) UNION SELECT coa_id FROM banks)),'[]')
    ) INTO related;
    sources := sources || jsonb_build_array(jsonb_build_object('contract',to_jsonb(c)||jsonb_build_object('created_at',c.created_at::text),
      'state',state,'events',events,'invoice',invoice,'related_sources',related));
  END LOOP;
  identity := jsonb_build_object('mapping_version','monthly-domestic-19-soll-v2-cash-provenance',
    'tenant_id',t,'from',first_day,'to',last_day,'method','soll','sources',sources,'blocking_issues',issues,
    'cash_allocations',cash,'cash_totals',jsonb_build_object('gross',cash_gross,'net',cash_net,'tax',cash_tax),
    'kz81_basis_19',basis,'kz81_tax_19',tax);
  RETURN identity || jsonb_build_object('snapshot_hash',encode(sha256(convert_to(closing_canonical_json(identity),'UTF8')),'hex'));
END;
$$;


--
-- Name: filing_insert_audit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.filing_insert_audit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE value jsonb; key text; entity_name text;
BEGIN
  value := to_jsonb(NEW);
  key := COALESCE(value->>'id', (value->>'filing_id') || ':' || (value->>'booking_id'));
  entity_name := TG_ARGV[0];
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,after)
  VALUES (md5(TG_TABLE_NAME || ':insert:' || (value->>'tenant_id') || ':' || key)::uuid,
    NEW.tenant_id, clock_timestamp(), COALESCE(value->>'created_by', NULLIF(current_setting('vibe.actor',true),''),session_user),
    entity_name || '.db.insert', entity_name, COALESCE(value->>'id',value->>'filing_id')::uuid,
    COALESCE(value->>'reason',value->>'note',NULLIF(current_setting('vibe.reason',true),''),'Ursprungsbuchung verknüpft'),value)
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END;
$$;


--
-- Name: filing_lock(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.filing_lock(t uuid, k text, p text) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'filing_requires_read_committed' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('filing:' || t::text || ':' || k || ':' || p, 0));
END;
$$;


--
-- Name: invoice_payment_terms_valid(jsonb, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.invoice_payment_terms_valid(value jsonb, reusable boolean) RETURNS boolean
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE kind text; due text;
BEGIN
  IF value IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(value) <> 'object' THEN RETURN false; END IF;
  kind := value->>'kind';
  IF value ? 'text' AND (jsonb_typeof(value->'text') <> 'string' OR length(btrim(value->>'text')) NOT BETWEEN 1 AND 2000) THEN RETURN false; END IF;
  IF kind = 'relative' THEN
    RETURN coalesce(value - ARRAY['kind','anchor','days','text'] = '{}'::jsonb
      AND value->>'anchor' = 'issue_date' AND jsonb_typeof(value->'days')='number'
      AND (value->>'days')::numeric BETWEEN 0 AND 3650
      AND (value->>'days')::numeric = trunc((value->>'days')::numeric),false);
  END IF;
  IF kind NOT IN ('fixed','custom') OR kind IS NULL OR value - ARRAY['kind','due_date','text'] <> '{}'::jsonb THEN RETURN false; END IF;
  IF kind='fixed' AND reusable THEN RETURN false; END IF;
  IF kind='custom' AND (NOT value ? 'text' OR jsonb_typeof(value->'text') <> 'string' OR length(btrim(value->>'text')) NOT BETWEEN 1 AND 2000) THEN RETURN false; END IF;
  IF reusable AND value ? 'due_date' THEN RETURN false; END IF;
  IF kind='fixed' OR value ? 'due_date' THEN
    due := value->>'due_date';
    RETURN coalesce(jsonb_typeof(value->'due_date')='string' AND due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND due >= '0001-01-01' AND to_char(due::date,'YYYY-MM-DD')=due,false);
  END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $_$;


--
-- Name: journal_begin_restore(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_begin_restore(reason text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
  IF NOT pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'bookings'::regclass), 'MEMBER')
     OR btrim(COALESCE(reason, '')) = '' THEN
    RAISE EXCEPTION 'restricted_restore_required' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('vibe.restore', 'on', true);
  PERFORM set_config('vibe.reason', reason, true);
END;
$$;


--
-- Name: journal_booking_json(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_booking_json(b public.bookings) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT to_jsonb(b)
    - CASE WHEN b.journal_draft_version IS NULL THEN ARRAY['journal_draft_version','journal_group_id'] ELSE ARRAY[]::text[] END
$$;


--
-- Name: journal_disposal_booking_json(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_disposal_booking_json(b public.bookings) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT CASE WHEN b.journal_draft_version IS NULL THEN journal_booking_json(b)
    ELSE journal_booking_json(b)-ARRAY['status','posted_at','updated_at','reversed_by'] END
$$;


--
-- Name: journal_lock_tenant(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_lock_tenant(t uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
  -- An advisory lock cannot refresh a REPEATABLE READ snapshot. Fail closed
  -- instead of posting against a period state captured before its closure.
  -- Runtime mutations use READ COMMITTED; read-only exports may use RR.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'journal_requires_read_committed' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('journal:' || t::text, 0));
END;
$$;


--
-- Name: journal_period_lock_transition(public.bookings, public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_period_lock_transition(before_row public.bookings, after_row public.bookings) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT COALESCE(current_setting('accounting.period_lock',true)='on'
    AND before_row.status='draft' AND before_row.posted_at IS NULL
    AND after_row.status='posted' AND after_row.posted_at IS NOT NULL
    AND (to_jsonb(before_row)-ARRAY['status','posted_at','updated_at'])
      = (to_jsonb(after_row)-ARRAY['status','posted_at','updated_at']),false)
$$;


--
-- Name: journal_protected_draft(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_protected_draft(b public.bookings) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT COALESCE(b.type='entry' AND b.status='draft' AND b.posted_at IS NULL
    AND b.journal_draft_version='period-lock-v1' AND b.journal_group_id IS NOT NULL,false)
$$;


--
-- Name: journal_restore_allowed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_restore_allowed() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT COALESCE(current_setting('vibe.restore', true) = 'on', false)
    AND pg_has_role(current_user, (SELECT relowner FROM pg_class WHERE oid = 'bookings'::regclass), 'MEMBER')
$$;


--
-- Name: journal_restore_audit_observation(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_restore_audit_observation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
  IF journal_restore_allowed() THEN
    NEW.id := gen_random_uuid(); -- Also defeats deterministic INSERT ... ON CONFLICT writers.
    NEW.action := 'restore.' || NEW.action;
    NEW.reason := current_setting('vibe.reason', true);
    NEW.actor := COALESCE(NULLIF(current_setting('vibe.actor',true),''),current_user);
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: journal_row_audit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_row_audit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
DECLARE previous jsonb; following jsonb; value jsonb; entity_name text;
BEGIN
  previous := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  following := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  value := COALESCE(following, previous);
  entity_name := TG_ARGV[0];
  INSERT INTO audit_events (id, tenant_id, occurred_at, actor, action, entity, entity_id, reason, before, after)
  VALUES (gen_random_uuid(), (value->>'tenant_id')::uuid, clock_timestamp(),
    COALESCE(NULLIF(current_setting('vibe.actor', true), ''), current_user),
    entity_name || '.db.' || lower(TG_OP),
    entity_name, COALESCE(value->>'id', value->>'booking_id')::uuid,
    COALESCE(NULLIF(current_setting('vibe.reason', true), ''), value->>'note', 'database write'),
    previous, following);
  RETURN NULL;
END;
$$;


--
-- Name: journal_source_ready(public.bookings); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.journal_source_ready(b public.bookings) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT b.status='posted' OR journal_protected_draft(b)
$$;


--
-- Name: masterdata_bank_number_used(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.masterdata_bank_number_used(t uuid, account_number text) RETURNS boolean
    LANGUAGE sql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
  SELECT COALESCE($2,'')<>'' AND EXISTS (
    SELECT 1 FROM bookings b JOIN chart_of_accounts c
      ON c.tenant_id=b.tenant_id AND c.id IN (b.coa_id,b.counter_coa_id)
    WHERE b.tenant_id=$1 AND c.number=$2)
$_$;


--
-- Name: masterdata_contact_child_audit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.masterdata_contact_child_audit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
DECLARE previous jsonb; following jsonb; value jsonb;
BEGIN
  previous := CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  following := CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  value := COALESCE(following,previous);
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
    VALUES(gen_random_uuid(),(value->>'tenant_id')::uuid,clock_timestamp(),
      COALESCE(NULLIF(current_setting('vibe.actor',true),''),current_user),
      TG_TABLE_NAME||'.db.'||lower(TG_OP),TG_TABLE_NAME,(value->>'contact_id')::uuid,
      COALESCE(NULLIF(current_setting('vibe.reason',true),''),'database write'),previous,following);
  -- Core 0020 centrally labels restore observations; no suppression/replay GUC here.
  RETURN NULL;
END;
$$;


--
-- Name: masterdata_referenced(regclass, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.masterdata_referenced(target regclass, target_id uuid) RETURNS boolean
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE ref record; present boolean;
BEGIN
  -- Include both composite tenant FKs and legacy single-ID FKs. Root IDs are
  -- globally unique. In particular, do not let ON DELETE SET NULL/CASCADE erase
  -- a booking, invoice, child category, asset or refund relationship.
  FOR ref IN
    SELECT n.nspname, c.relname, child.attname
    FROM pg_constraint f JOIN pg_class c ON c.oid=f.conrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL unnest(f.conkey,f.confkey) AS keys(child_num,parent_num)
      JOIN pg_attribute child ON child.attrelid=f.conrelid AND child.attnum=keys.child_num
      JOIN pg_attribute parent ON parent.attrelid=f.confrelid AND parent.attnum=keys.parent_num
    WHERE f.contype='f' AND f.confrelid=target AND parent.attname='id'
      -- Contact components form one CRUD object; their own full-row DELETE
      -- events retain each child ID. They do not prohibit deleting an unused contact.
      AND NOT (target='contacts'::regclass AND c.relname IN
        ('contact_addresses','company_details','person_details','contact_type_links','person_roles'))
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I WHERE %I=$1)',ref.nspname,ref.relname,ref.attname)
      INTO present USING target_id;
    IF present THEN RETURN true; END IF;
  END LOOP;
  RETURN false;
END;
$_$;


--
-- Name: monthly_service_pair(text, text, text, text, bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.monthly_service_pair(item text, day text, debit text, credit text, amount bigint) RETURNS jsonb
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT CASE WHEN amount=0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('item_id',item,'date',day,'debit',debit,'credit',credit,'amount',amount)) END
$$;


--
-- Name: monthly_service_ratio(bigint, bigint, bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.monthly_service_ratio(a bigint, n bigint, d bigint) RETURNS bigint
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT (round(a::numeric*n::numeric/d::numeric/100)*100)::bigint
$$;


--
-- Name: va_delete_workflow_record(uuid, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_delete_workflow_record(t uuid, k text, i uuid, a text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE v jsonb; why text; previous_booking text;
BEGIN
  PERFORM journal_lock_tenant(t);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',va_workflow_table(k))
    INTO v USING t,i;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  -- Lock the relation before catalog admission.
  EXECUTE format('LOCK TABLE %s IN ROW EXCLUSIVE MODE',va_workflow_table(k));
  why:=va_workflow_delete_reason(t,k,i);
  IF why IS NOT NULL THEN
    RAISE EXCEPTION 'workflow_delete_blocked' USING ERRCODE='23514',DETAIL=why;
  END IF;
  PERFORM set_config('vibe.delete','on',true);
  IF k='booking' THEN
    -- Delete evidence first, so the immutable link guard needs no exception.
    -- The existing audit trigger retains its complete before-image atomically.
    previous_booking := current_setting('vibe.delete_booking',true);
    PERFORM set_config('vibe.delete_booking',t::text||':'||i::text,true);
    DELETE FROM booking_evidence WHERE tenant_id=t AND booking_id=i;
    PERFORM set_config('vibe.delete_booking',COALESCE(previous_booking,''),true);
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
    EXECUTE format('DELETE FROM %s WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) USING t,i;
  END IF;
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
  VALUES(gen_random_uuid(),t,clock_timestamp(),COALESCE(NULLIF(btrim(a),''),'unknown'),
    k||'.delete',
    k,i,'Endgültige Löschung eines nie festgeschriebenen Entwurfs',v,
    jsonb_build_object('id',i::text,'deleted',true,'path',v->>'path'));
  RETURN jsonb_build_object('deleted',true,'id',i::text,'path',COALESCE(v->>'path',''));
END $_$;


--
-- Name: va_restore_workflow_record(uuid, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_restore_workflow_record(t uuid, k text, i uuid, a text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
  PERFORM journal_lock_tenant(t);
  IF k<>'booking' OR NOT EXISTS(SELECT 1 FROM bookings b JOIN bank_transactions bt ON bt.tenant_id=b.tenant_id AND bt.booking_id=b.id
    WHERE b.tenant_id=t AND b.id=i AND b.type='bank' AND b.status='draft' AND bt.status='imported') THEN RAISE EXCEPTION 'workflow_restore_forbidden' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM bookings WHERE tenant_id=t AND id=i FOR UPDATE;
  UPDATE workflow_removals SET restored_at=clock_timestamp(),restored_by=a WHERE tenant_id=t AND entity_kind=k AND entity_id=i AND restored_at IS NULL;
  RETURN va_workflow_removal_state(t,k,i);
END $$;


--
-- Name: va_withdraw_imported_booking(uuid, text, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_withdraw_imported_booking(t uuid, k text, i uuid, a text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE tab regclass; v jsonb;
BEGIN
  PERFORM journal_lock_tenant(t);
  IF k<>'booking' OR NOT EXISTS(SELECT 1 FROM bookings b JOIN bank_transactions bt
    ON bt.tenant_id=b.tenant_id AND bt.booking_id=b.id
    WHERE b.tenant_id=t AND b.id=i AND b.type='bank' AND bt.status='imported') THEN
    RAISE EXCEPTION 'import_withdrawal_only' USING ERRCODE='23514',DETAIL='protected_reference';
  END IF;
  tab:=va_workflow_table(k);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2 FOR UPDATE',tab) INTO v USING t,i;
  IF v IS NULL THEN RAISE EXCEPTION 'not_found' USING ERRCODE='P0002'; END IF;
  IF NOT va_workflow_is_removed(t,k,i) THEN
    INSERT INTO workflow_removals(tenant_id,entity_kind,entity_id,actor,original_state) VALUES(t,k,i,a,v)
      ON CONFLICT(tenant_id,entity_kind,entity_id) DO UPDATE SET actor=excluded.actor,restored_at=NULL,restored_by=NULL;
  END IF;
  RETURN va_workflow_removal_state(t,k,i);
END $_$;


--
-- Name: va_workflow_archive_reason(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_archive_reason(t uuid, k text, i uuid) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE v jsonb; tab regclass;
BEGIN
  tab:=va_workflow_table(k);
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',tab) INTO v USING t,i;
  IF v IS NULL THEN RETURN 'not_found'; END IF;
  IF k='skr' AND v->>'is_default'='true' THEN RETURN 'system_record'; END IF;
  IF k='bank_account' AND v->>'is_cash'='true' THEN RETURN 'system_record'; END IF;
  IF k='contact' AND EXISTS(SELECT 1 FROM contact_type_links WHERE tenant_id=t AND contact_id=i AND type='own') THEN RETURN 'system_record'; END IF;
  IF k='number_range' AND (v->>'current')::bigint>0 THEN RETURN 'issued_number_range'; END IF;
  RETURN va_workflow_protected(t,tab,v);
END $_$;


--
-- Name: va_workflow_delete_active(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_delete_active() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT COALESCE(current_setting('vibe.delete', true) = 'on', false)
$$;


--
-- Name: va_workflow_delete_reason(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_delete_reason(t uuid, k text, i uuid) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE v jsonb; tab regclass; fk record; used boolean; why text;
BEGIN

  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) INTO v USING t,i;
  IF v IS NULL THEN RETURN 'not_found'; END IF;
  -- Entfernte Datensätze sind Archivbestand; es gibt keinen zweiten Löschweg.
  IF va_workflow_is_removed(t,k,i) THEN RETURN 'archived'; END IF;
  IF k NOT IN ('booking','invoice','document') THEN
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
  IF k='booking' THEN
    IF v->>'journal_draft_version' IS NOT NULL OR EXISTS(SELECT 1 FROM bookings c
      WHERE c.tenant_id=t AND c.journal_draft_version='period-lock-v1'
        AND (c.tax_source_booking_id=i OR c.parent_booking_id=i)) THEN RETURN 'generated_draft'; END IF;
    -- Nur echte, nie festgeschriebene Kopf-Entwürfe ohne Kinder und ohne
    -- festgeschriebene oder fachlich verwendete Herkünfte. Archived Kinder
    -- blockieren ebenfalls: ihr Wächter verbietet jede Kaskade.
    IF v->>'status' IS DISTINCT FROM 'draft' OR v->>'posted_at' IS NOT NULL THEN RETURN 'posted_booking'; END IF;
    IF v->>'reversal_of' IS NOT NULL OR v->>'reversed_by' IS NOT NULL
      OR v->>'tax_source_booking_id' IS NOT NULL THEN RETURN 'posted_booking'; END IF;
    IF EXISTS(SELECT 1 FROM bookings c WHERE c.tenant_id=t AND c.parent_booking_id=i) THEN
      RETURN 'has_children'; END IF;
    IF EXISTS(SELECT 1 FROM bank_transactions r WHERE r.tenant_id=t AND r.booking_id=i)
      OR v->>'invoice_id' IS NOT NULL OR v->>'invoice_payment_id' IS NOT NULL
      OR v->>'invoice_correction_id' IS NOT NULL OR v->>'monthly_service_event_id' IS NOT NULL
      OR EXISTS(SELECT 1 FROM invoice_payments r WHERE r.tenant_id=t AND r.booking_id=i)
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
      RETURN 'quote_in_use'; END IF;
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
      RETURN 'has_children'; END IF;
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
    OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t AND r.document_id=i) THEN
    RETURN 'retained_evidence'; END IF;
  -- Fremde Auditzeilen nennen den Beleg weiter. Eigene create/update-Ereignisse
  -- des Belegs zählen nicht als Verwendung; das entspricht der bisherigen
  -- Löschfreigabe vor diesem Purge.
  IF EXISTS(SELECT 1 FROM audit_events r WHERE r.tenant_id=t
      AND NOT (r.entity='document' AND r.entity_id=i AND r.action IN ('create','update'))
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
            OR h.before->>'posted_at' IS NOT NULL OR h.after->>'posted_at' IS NOT NULL)))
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
END $_$;


--
-- Name: va_workflow_delete_state(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_delete_state(t uuid, k text, i uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE v jsonb; why text;
BEGIN
  EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE tenant_id=$1 AND id=$2',va_workflow_table(k)) INTO v USING t,i;
  IF v IS NULL THEN RETURN jsonb_build_object('exists',false,'deleted',false,'can_delete',false,'delete_block_reason','not_found'); END IF;
  IF va_workflow_is_removed(t,k,i) THEN
    RETURN jsonb_build_object('exists',true,'deleted',false,'can_delete',false,'delete_block_reason','archived');
  END IF;
  why:=va_workflow_delete_reason(t,k,i);
  RETURN jsonb_build_object('exists',true,'deleted',false,'can_delete',why IS NULL,'delete_block_reason',why);
END $_$;


--
-- Name: va_workflow_invoice_issued(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_invoice_issued(t uuid, v jsonb) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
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


--
-- Name: va_workflow_is_removed(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_is_removed(t uuid, k text, i uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT EXISTS(SELECT 1 FROM workflow_removals WHERE tenant_id=t AND entity_kind=k AND entity_id=i AND restored_at IS NULL)
$$;


--
-- Name: va_workflow_kind(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_kind(n text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
  SELECT CASE n WHEN 'documents' THEN 'document' WHEN 'bookings' THEN 'booking' WHEN 'invoices' THEN 'invoice'
    WHEN 'contacts' THEN 'contact' WHEN 'categories' THEN 'category' WHEN 'chart_of_accounts' THEN 'skr'
    WHEN 'bank_accounts' THEN 'bank_account' WHEN 'articles' THEN 'article' WHEN 'number_ranges' THEN 'number_range'
    WHEN 'invoice_templates' THEN 'invoice_template' WHEN 'trips' THEN 'trip' WHEN 'work_times' THEN 'worktime'
    WHEN 'reminders' THEN 'reminder' WHEN 'closing_records' THEN 'closing' WHEN 'filing_records' THEN 'filing' WHEN 'assets' THEN 'asset' END
$$;


--
-- Name: va_workflow_protected(uuid, regclass, jsonb, text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_protected(t uuid, tab regclass, v jsonb, seen text[] DEFAULT '{}'::text[]) RETURNS text
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $_$
DECLARE n text; ns oid; token text; fk record; child jsonb; why text; owner_table regclass; owner_column text;
BEGIN
  SELECT relname,relnamespace INTO n,ns FROM pg_class WHERE oid=tab;
  token:=tab::oid::text||':'||v::text;
  IF token=ANY(seen) THEN RETURN NULL; END IF;
  IF cardinality(seen)>64 THEN RETURN 'unverifiable_reference'; END IF;
  seen:=seen||token;
  IF v->>'tenant_id' IS DISTINCT FROM t::text THEN RETURN 'foreign_tenant_reference'; END IF;
  IF n='bookings' AND v->>'journal_draft_version' IS NOT NULL THEN RETURN 'generated_draft'; END IF;
  IF n='bookings' AND (v->>'status' IS DISTINCT FROM 'draft' OR v->>'reversal_of' IS NOT NULL OR v->>'reversed_by' IS NOT NULL) THEN RETURN 'posted_booking'; END IF;
  IF n='invoices' AND va_workflow_invoice_issued(t,v) THEN RETURN 'issued_invoice'; END IF;
  IF n=ANY(ARRAY['invoice_payments','invoice_refunds','invoice_corrections','invoice_service_contracts','invoice_service_events',
    'invoice_tax_supplements','invoice_tax_supplement_attempts','invoice_tax_supplement_outcomes','invoice_pending_tax_attempts','invoice_pending_tax_outcomes',
    'asset_depreciations','asset_disposals','booking_capital_classifications','filing_events','closing_events']) THEN RETURN 'final_use'; END IF;
  IF n='reminders' AND v->>'sent_at' IS NOT NULL THEN RETURN 'sent_record'; END IF;
  -- Archived snapshots protect their sources even if the snapshot is withdrawn.
  IF v->>'id' IS NOT NULL AND (
    EXISTS(SELECT 1 FROM closing_records r WHERE r.tenant_id=t AND NOT(n='closing_records' AND r.id::text=v->>'id')
      AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
    OR EXISTS(SELECT 1 FROM filing_records r WHERE r.tenant_id=t AND NOT(n='filing_records' AND r.id::text=v->>'id')
      AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
    OR EXISTS(SELECT 1 FROM asset_disposals r WHERE r.tenant_id=t AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
  ) THEN RETURN 'retained_snapshot'; END IF;
  IF v->>'id' IS NOT NULL AND (
    EXISTS(SELECT 1 FROM invoices r WHERE r.tenant_id=t AND va_workflow_invoice_issued(t,to_jsonb(r))
      AND NOT(n='invoices' AND r.id::text=v->>'id') AND jsonb_path_exists(to_jsonb(r),'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
    OR EXISTS(SELECT 1 FROM invoice_items it JOIN invoices r ON r.tenant_id=it.tenant_id AND r.id=it.invoice_id
      WHERE r.tenant_id=t AND va_workflow_invoice_issued(t,to_jsonb(r)) AND jsonb_path_exists(to_jsonb(it),'$.** ? (@ == $id)',jsonb_build_object('id',v->>'id')))
  ) THEN RETURN 'issued_invoice'; END IF;
  IF n='documents' AND nullif(v->>'path','') IS NOT NULL AND (
    EXISTS(SELECT 1 FROM closing_records r WHERE r.tenant_id=t AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $path)',jsonb_build_object('path',v->>'path')))
    OR EXISTS(SELECT 1 FROM filing_records r WHERE r.tenant_id=t AND jsonb_path_exists(r.snapshot,'$.** ? (@ == $path)',jsonb_build_object('path',v->>'path')))
  ) THEN RETURN 'retained_snapshot'; END IF;
  IF n='bookings' AND v->>'invoice_id' IS NOT NULL THEN
    SELECT to_jsonb(r) INTO child FROM invoices r WHERE r.tenant_id=t AND r.id::text=v->>'invoice_id';
    IF child IS NULL THEN RETURN 'unverifiable_reference'; END IF;
    why:=va_workflow_protected(t,'invoices',child,seen); IF why IS NOT NULL THEN RETURN why; END IF;
  END IF;
  -- These link rows belong to the named working record, not to all its sources.
  owner_table:=CASE WHEN n IN ('booking_documents','booking_evidence','bank_transactions','assets') THEN 'bookings'::regclass
    WHEN n IN ('invoice_attachments','invoice_items','reminders') THEN 'invoices'::regclass END;
  owner_column:=CASE WHEN owner_table='bookings'::regclass THEN 'booking_id' ELSE 'invoice_id' END;
  IF owner_table IS NOT NULL AND v->>owner_column IS NOT NULL THEN
    EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE r.tenant_id=$1 AND r.id::text=$2',owner_table) INTO child USING t,v->>owner_column;
    IF child IS NULL THEN RETURN 'unverifiable_reference'; END IF;
    why:=va_workflow_protected(t,owner_table,child,seen); IF why IS NOT NULL THEN RETURN why; END IF;
  END IF;
  IF n IN ('filing_sources','closing_sources','closing_documents') THEN RETURN 'retained_snapshot'; END IF;
  IF va_workflow_kind(n) IS NULL AND n<>ALL(ARRAY['booking_documents','booking_evidence','bank_transactions','bank_sources',
    'invoice_attachments','invoice_items','invoice_required_field_requests','contact_addresses','company_details','person_details','contact_type_links','person_roles','bank_account_links']) THEN RETURN 'unverifiable_reference'; END IF;
  FOR fk IN
    SELECT c.oid,r.oid AS relation,r.relname,r.relnamespace,r.relrowsecurity,r.relforcerowsecurity,
      string_agg(format('r.%I::text=($1->>%L)',a.attname,b.attname),' AND ' ORDER BY key.position) AS predicate
    FROM pg_constraint c JOIN pg_class r ON r.oid=c.conrelid
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY key(source,target,position)
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=key.source
    JOIN pg_attribute b ON b.attrelid=c.confrelid AND b.attnum=key.target
    WHERE c.contype='f' AND c.confrelid=tab
    GROUP BY c.oid,r.oid ORDER BY c.oid
  LOOP
    IF n='closing_records' AND fk.relname IN ('closing_sources','closing_documents') THEN CONTINUE; END IF;
    IF n='filing_records' AND fk.relname='filing_sources' THEN CONTINUE; END IF;
    IF fk.relrowsecurity OR fk.relforcerowsecurity OR NOT has_schema_privilege(fk.relnamespace,'USAGE') OR NOT has_table_privilege(fk.relation,'SELECT') THEN RETURN 'unverifiable_reference'; END IF;
    FOR child IN EXECUTE format('SELECT to_jsonb(r) FROM %s r WHERE %s',fk.relation::regclass,fk.predicate) USING v LOOP
      IF fk.relnamespace<>ns THEN RETURN 'unverifiable_reference'; END IF;
      -- A retained import's raw occurrence is not a financial use of its head.
      why:=va_workflow_protected(t,fk.relation::regclass,child,seen);
      IF why IS NOT NULL THEN RETURN why; END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $_$;


--
-- Name: va_workflow_removal_audit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_removal_audit() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
BEGIN
  INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
  VALUES(gen_random_uuid(),NEW.tenant_id,clock_timestamp(),COALESCE(NEW.restored_by,NEW.actor),
    CASE WHEN NEW.restored_at IS NULL THEN 'workflow.archive' ELSE 'workflow.restore' END,NEW.entity_kind,NEW.entity_id,
    'Original und Identität bleiben erhalten',CASE WHEN TG_OP='UPDATE' THEN to_jsonb(OLD) ELSE NEW.original_state END,to_jsonb(NEW));
  RETURN NULL;
END $$;


--
-- Name: va_workflow_removal_state(uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_removal_state(t uuid, k text, i uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
DECLARE r workflow_removals%ROWTYPE; why text;
BEGIN
  SELECT * INTO r FROM workflow_removals WHERE tenant_id=t AND entity_kind=k AND entity_id=i;
  why:=CASE WHEN r.entity_id IS NOT NULL AND r.restored_at IS NULL THEN 'archived' ELSE va_workflow_archive_reason(t,k,i) END;
  RETURN jsonb_build_object('exists',why IS DISTINCT FROM 'not_found','archived',r.entity_id IS NOT NULL AND r.restored_at IS NULL,
    'archived_at',CASE WHEN r.restored_at IS NULL THEN r.archived_at ELSE NULL END,'can_delete',va_workflow_delete_reason(t,k,i) IS NULL,
        'delete_block_reason',va_workflow_delete_reason(t,k,i));
END $$;


--
-- Name: va_workflow_table(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.va_workflow_table(k text) RETURNS regclass
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'pg_catalog', 'pg_temp'
    AS $$
DECLARE n text;
BEGIN
  n:=CASE k WHEN 'document' THEN 'documents' WHEN 'booking' THEN 'bookings' WHEN 'invoice' THEN 'invoices'
    WHEN 'contact' THEN 'contacts' WHEN 'category' THEN 'categories' WHEN 'skr' THEN 'chart_of_accounts'
    WHEN 'bank_account' THEN 'bank_accounts' WHEN 'article' THEN 'articles' WHEN 'number_range' THEN 'number_ranges'
    WHEN 'invoice_template' THEN 'invoice_templates' WHEN 'trip' THEN 'trips' WHEN 'worktime' THEN 'work_times'
    WHEN 'reminder' THEN 'reminders' WHEN 'closing' THEN 'closing_records' WHEN 'filing' THEN 'filing_records' WHEN 'asset' THEN 'assets' END;
  IF n IS NULL THEN RAISE EXCEPTION 'workflow_kind_unknown' USING ERRCODE='23514'; END IF;
  RETURN n::regclass;
END $$;


--
-- Name: account; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.account (
    id text NOT NULL,
    issuer text NOT NULL,
    account_id text NOT NULL,
    provider_id text NOT NULL,
    user_id text NOT NULL,
    access_token text,
    refresh_token text,
    id_token text,
    access_token_expires_at timestamp without time zone,
    refresh_token_expires_at timestamp without time zone,
    scope text,
    password text,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL
);


--
-- Name: accounting_periods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.accounting_periods (
    period text NOT NULL,
    locked boolean DEFAULT false NOT NULL,
    locked_at timestamp with time zone,
    locked_by text,
    note text DEFAULT ''::text NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: api_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.api_tokens (
    id uuid NOT NULL,
    owner_email text NOT NULL,
    name text NOT NULL,
    token_hash text NOT NULL,
    prefix text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    tenant_id uuid NOT NULL,
    owner_user_id text,
    scopes text[] NOT NULL,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT api_tokens_bound_or_revoked CHECK (((owner_user_id IS NOT NULL) OR (revoked_at IS NOT NULL))),
    CONSTRAINT api_tokens_expiry_finite CHECK (isfinite(expires_at)),
    CONSTRAINT api_tokens_scopes_valid CHECK ((((cardinality(scopes) >= 1) AND (cardinality(scopes) <= 3)) AND (scopes <@ ARRAY['read'::text, 'write'::text, 'admin'::text]) AND (array_position(scopes, NULL::text) IS NULL)))
);


--
-- Name: articles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.articles (
    id uuid NOT NULL,
    name text NOT NULL,
    unit text DEFAULT 'Stk'::text NOT NULL,
    net_price bigint DEFAULT 0 NOT NULL,
    tax_rate numeric(5,2) DEFAULT '19'::numeric NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: asset_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.asset_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    code text DEFAULT ''::text NOT NULL,
    name text NOT NULL,
    useful_life_years numeric,
    depreciation_method text DEFAULT 'both'::text NOT NULL,
    notes text DEFAULT ''::text NOT NULL
);


--
-- Name: asset_depreciations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.asset_depreciations (
    asset_id uuid NOT NULL,
    year integer NOT NULL,
    amount bigint DEFAULT 0 NOT NULL,
    book_value_start bigint DEFAULT 0 NOT NULL,
    book_value_end bigint DEFAULT 0 NOT NULL,
    tenant_id uuid NOT NULL,
    booking_id uuid
);


--
-- Name: asset_disposals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.asset_disposals (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    disposed_at date NOT NULL,
    kind text NOT NULL,
    reason text NOT NULL,
    document_id uuid NOT NULL,
    document_sha256 text NOT NULL,
    document_bytes bigint NOT NULL,
    residual_coa_id uuid NOT NULL,
    sale_invoice_id uuid,
    sale_revenue_booking_id uuid,
    book_value_start bigint NOT NULL,
    depreciation_amount bigint NOT NULL,
    residual_book_value bigint NOT NULL,
    depreciation_booking_id uuid,
    residual_booking_id uuid,
    snapshot jsonb NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT asset_disposals_book_value_start_check CHECK (((book_value_start >= 0) AND (book_value_start <= '9007199254740991'::bigint))),
    CONSTRAINT asset_disposals_created_by_check CHECK ((btrim(created_by) <> ''::text)),
    CONSTRAINT asset_disposals_depreciation_amount_check CHECK ((depreciation_amount >= 0)),
    CONSTRAINT asset_disposals_document_bytes_check CHECK (((document_bytes >= 1) AND (document_bytes <= 26214400))),
    CONSTRAINT asset_disposals_document_sha256_check CHECK ((document_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT asset_disposals_kind_check CHECK ((kind = ANY (ARRAY['scrapping'::text, 'invoiced-sale'::text]))),
    CONSTRAINT asset_disposals_links CHECK (((((depreciation_amount > 0) = (depreciation_booking_id IS NOT NULL)) AND ((residual_book_value > 0) = (residual_booking_id IS NOT NULL)) AND (depreciation_booking_id IS DISTINCT FROM residual_booking_id)) OR ((depreciation_amount = 0) AND (residual_book_value = 0) AND (depreciation_booking_id IS NULL) AND (residual_booking_id IS NULL)))),
    CONSTRAINT asset_disposals_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 2000))),
    CONSTRAINT asset_disposals_residual_book_value_check CHECK ((residual_book_value >= 0)),
    CONSTRAINT asset_disposals_sale CHECK ((((kind = 'scrapping'::text) AND (sale_invoice_id IS NULL) AND (sale_revenue_booking_id IS NULL)) OR ((kind = 'invoiced-sale'::text) AND (sale_invoice_id IS NOT NULL) AND (sale_revenue_booking_id IS NOT NULL)))),
    CONSTRAINT asset_disposals_values CHECK ((book_value_start = (depreciation_amount + residual_book_value)))
);


--
-- Name: audit_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_events (
    id uuid NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    actor text NOT NULL,
    action text NOT NULL,
    entity text NOT NULL,
    entity_id uuid,
    reason text DEFAULT ''::text NOT NULL,
    before jsonb,
    after jsonb,
    tenant_id uuid NOT NULL
);


--
-- Name: bank_account_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bank_account_links (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    bank_account_id uuid NOT NULL,
    account_key text NOT NULL,
    account_identity text NOT NULL,
    account_number text DEFAULT ''::text NOT NULL,
    sub_account text DEFAULT ''::text NOT NULL,
    iban text DEFAULT ''::text NOT NULL,
    bic text DEFAULT ''::text NOT NULL,
    name text DEFAULT ''::text NOT NULL,
    holder text DEFAULT ''::text NOT NULL,
    currency text DEFAULT 'EUR'::text NOT NULL,
    can_sync boolean DEFAULT false NOT NULL,
    can_balance boolean DEFAULT false NOT NULL,
    active boolean DEFAULT true NOT NULL,
    last_sync_at timestamp with time zone,
    balance_eur text,
    balance_as_of timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bank_account_links_account_identity_check CHECK ((btrim(account_identity) <> ''::text)),
    CONSTRAINT bank_account_links_account_key_check CHECK ((btrim(account_key) <> ''::text)),
    CONSTRAINT bank_account_links_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text))
);


--
-- Name: bank_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bank_accounts (
    id uuid NOT NULL,
    name text NOT NULL,
    holder text DEFAULT ''::text NOT NULL,
    iban text DEFAULT ''::text NOT NULL,
    bic text DEFAULT ''::text NOT NULL,
    bank_name text DEFAULT ''::text NOT NULL,
    skr_account text DEFAULT ''::text NOT NULL,
    is_cash boolean DEFAULT false NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: bank_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bank_connections (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    bank_id text NOT NULL,
    bank_url text NOT NULL,
    user_id text,
    status text DEFAULT 'draft'::text NOT NULL,
    banking_info jsonb,
    selected_tan_method_id integer,
    selected_tan_media_name text,
    last_sync_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bank_connections_bank_id_check CHECK ((bank_id ~ '^[0-9]{8}$'::text)),
    CONSTRAINT bank_connections_bank_url_check CHECK ((btrim(bank_url) <> ''::text)),
    CONSTRAINT bank_connections_banking_info_check CHECK ((jsonb_typeof(banking_info) = 'object'::text)),
    CONSTRAINT bank_connections_name_check CHECK ((btrim(name) <> ''::text)),
    CONSTRAINT bank_connections_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'connected'::text, 'disconnected'::text, 'error'::text])))
);


--
-- Name: bank_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bank_sources (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    run_id uuid NOT NULL,
    document_id uuid NOT NULL,
    source_key text NOT NULL,
    account_link_id uuid NOT NULL,
    sha256 text NOT NULL,
    format text NOT NULL,
    CONSTRAINT bank_sources_format_check CHECK ((format = ANY (ARRAY['camt'::text, 'mt940'::text]))),
    CONSTRAINT bank_sources_sha256_check CHECK ((sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT bank_sources_source_key_check CHECK ((btrim(source_key) <> ''::text))
);


--
-- Name: bank_sync_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bank_sync_runs (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    status text DEFAULT 'preview'::text NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    from_date date NOT NULL,
    to_date date NOT NULL,
    commit_hash text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    committed_at timestamp with time zone,
    CONSTRAINT bank_sync_runs_commit_check CHECK ((((status = 'committed'::text) AND (commit_hash IS NOT NULL) AND (committed_at IS NOT NULL)) OR ((status <> 'committed'::text) AND (commit_hash IS NULL) AND (committed_at IS NULL)))),
    CONSTRAINT bank_sync_runs_commit_hash_check CHECK ((commit_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT bank_sync_runs_dates_check CHECK ((isfinite(from_date) AND isfinite(to_date) AND (from_date <= to_date))),
    CONSTRAINT bank_sync_runs_status_check CHECK ((status = ANY (ARRAY['preview'::text, 'committed'::text, 'failed'::text]))),
    CONSTRAINT bank_sync_runs_version_check CHECK ((version > 0))
);


--
-- Name: bank_transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bank_transactions (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    run_id uuid NOT NULL,
    account_link_id uuid NOT NULL,
    bank_account_id uuid NOT NULL,
    account_identity text NOT NULL,
    source_id uuid NOT NULL,
    source_entry_key text NOT NULL,
    identity_key text NOT NULL,
    fingerprint text NOT NULL,
    bank_reference text,
    booking_date date NOT NULL,
    value_date date,
    amount bigint NOT NULL,
    amount_decimal text NOT NULL,
    currency text NOT NULL,
    counterparty_name text DEFAULT ''::text NOT NULL,
    counterparty_iban text DEFAULT ''::text NOT NULL,
    purpose text DEFAULT ''::text NOT NULL,
    booked boolean NOT NULL,
    status text DEFAULT 'new'::text NOT NULL,
    review_reason text,
    booking_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bank_transactions_account_identity_check CHECK ((btrim(account_identity) <> ''::text)),
    CONSTRAINT bank_transactions_amount_check CHECK (
CASE
    WHEN ((length(amount_decimal) <= 100) AND (amount_decimal ~ '^-?[0-9]+([.][0-9]+)?$'::text)) THEN (round(((amount_decimal)::numeric * (10000)::numeric)) = (amount)::numeric)
    ELSE false
END),
    CONSTRAINT bank_transactions_booking_date_check CHECK (isfinite(booking_date)),
    CONSTRAINT bank_transactions_currency_check CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT bank_transactions_fingerprint_check CHECK ((btrim(fingerprint) <> ''::text)),
    CONSTRAINT bank_transactions_identity_key_check CHECK ((btrim(identity_key) <> ''::text)),
    CONSTRAINT bank_transactions_imported_check CHECK ((((status = 'imported'::text) AND (booking_id IS NOT NULL) AND booked AND (currency = 'EUR'::text)) OR ((status <> 'imported'::text) AND (booking_id IS NULL)))),
    CONSTRAINT bank_transactions_source_entry_key_check CHECK ((btrim(source_entry_key) <> ''::text)),
    CONSTRAINT bank_transactions_status_check CHECK ((status = ANY (ARRAY['new'::text, 'duplicate'::text, 'review'::text, 'unsupported'::text, 'imported'::text]))),
    CONSTRAINT bank_transactions_value_date_check CHECK (isfinite(value_date))
);


--
-- Name: booking_capture_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_capture_policies (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    general_capture_days integer NOT NULL,
    draft_post_days integer NOT NULL,
    cash_coa_ids uuid[] NOT NULL,
    timezone text NOT NULL,
    reason text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT booking_capture_policies_cash_coa_ids_check CHECK ((array_position(cash_coa_ids, NULL::uuid) IS NULL)),
    CONSTRAINT booking_capture_policies_created_by_check CHECK ((btrim(created_by) <> ''::text)),
    CONSTRAINT booking_capture_policies_draft_post_days_check CHECK (((draft_post_days >= 1) AND (draft_post_days <= 366))),
    CONSTRAINT booking_capture_policies_general_capture_days_check CHECK (((general_capture_days >= 0) AND (general_capture_days <= 366))),
    CONSTRAINT booking_capture_policies_reason_check CHECK (((length(btrim(reason)) >= 10) AND (length(btrim(reason)) <= 4000)))
);


--
-- Name: booking_documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.booking_documents (
    booking_id uuid NOT NULL,
    document_id uuid NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    id uuid NOT NULL,
    name text NOT NULL,
    parent_id uuid,
    kind text DEFAULT 'business'::text NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: chart_of_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chart_of_accounts (
    id uuid NOT NULL,
    framework text NOT NULL,
    number text NOT NULL,
    name text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    show_in_menu boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: closing_documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.closing_documents (
    tenant_id uuid NOT NULL,
    closing_id uuid NOT NULL,
    document_id uuid NOT NULL,
    content_base64 text NOT NULL,
    content_sha256 text NOT NULL,
    bytes integer NOT NULL,
    metadata jsonb NOT NULL,
    CONSTRAINT closing_documents_bytes_check CHECK (((bytes >= 1) AND (bytes <= 26214400))),
    CONSTRAINT closing_documents_check CHECK ((octet_length(decode(content_base64, 'base64'::text)) = bytes)),
    CONSTRAINT closing_documents_check1 CHECK ((encode(sha256(decode(content_base64, 'base64'::text)), 'hex'::text) = content_sha256)),
    CONSTRAINT closing_documents_content_sha256_check CHECK ((content_sha256 ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: closing_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.closing_events (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    closing_id uuid NOT NULL,
    type text NOT NULL,
    document_id uuid NOT NULL,
    reference text NOT NULL,
    note text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT closing_events_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT closing_events_note_check CHECK (((length(btrim(note)) >= 1) AND (length(btrim(note)) <= 2000))),
    CONSTRAINT closing_events_reference_check CHECK (((length(btrim(reference)) >= 1) AND (length(btrim(reference)) <= 200))),
    CONSTRAINT closing_events_type_check CHECK ((type = ANY (ARRAY['approved_preparation'::text, 'rejected'::text])))
);


--
-- Name: closing_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.closing_records (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    year integer NOT NULL,
    version integer NOT NULL,
    replaces_id uuid,
    reason text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    snapshot jsonb NOT NULL,
    snapshot_hash text NOT NULL,
    source_hash text NOT NULL,
    CONSTRAINT closing_records_check CHECK (((NOT (((snapshot ->> 'year'::text))::integer IS DISTINCT FROM year)) AND (NOT ((snapshot ->> 'tenant_id'::text) IS DISTINCT FROM (tenant_id)::text)) AND (NOT ((snapshot ->> 'artifact_type'::text) IS DISTINCT FROM 'annual-close-preparation'::text)) AND (NOT ((snapshot -> 'completed_hgb'::text) IS DISTINCT FROM 'false'::jsonb)) AND (NOT ((snapshot -> 'submission_ready'::text) IS DISTINCT FROM 'false'::jsonb)) AND (NOT ((snapshot -> 'taxonomy'::text) IS DISTINCT FROM 'null'::jsonb)) AND (NOT (jsonb_typeof((snapshot -> 'blocking_issues'::text)) IS DISTINCT FROM 'array'::text)) AND (NOT (jsonb_typeof(((snapshot -> 'sources'::text) -> 'bookings'::text)) IS DISTINCT FROM 'array'::text)) AND (NOT (jsonb_typeof((snapshot -> 'decisions'::text)) IS DISTINCT FROM 'array'::text)))),
    CONSTRAINT closing_records_check1 CHECK ((snapshot_hash = encode(sha256(convert_to(public.closing_canonical_json(snapshot), 'UTF8'::name)), 'hex'::text))),
    CONSTRAINT closing_records_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT closing_records_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 2000))),
    CONSTRAINT closing_records_snapshot_hash_check CHECK ((snapshot_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT closing_records_source_hash_check CHECK ((source_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT closing_records_version_check CHECK ((version > 0)),
    CONSTRAINT closing_records_year_check CHECK (((year >= 1900) AND (year <= 9998)))
);


--
-- Name: closing_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.closing_sources (
    tenant_id uuid NOT NULL,
    closing_id uuid NOT NULL,
    booking_id uuid NOT NULL
);


--
-- Name: company_details; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.company_details (
    contact_id uuid NOT NULL,
    legal_name text DEFAULT ''::text NOT NULL,
    tax_id text DEFAULT ''::text NOT NULL,
    tax_number text DEFAULT ''::text NOT NULL,
    commercial_register text DEFAULT ''::text NOT NULL,
    managing_director text DEFAULT ''::text NOT NULL,
    logo_path text DEFAULT ''::text NOT NULL,
    tenant_id uuid NOT NULL,
    iban text DEFAULT ''::text NOT NULL,
    bic text DEFAULT ''::text NOT NULL,
    registered_office text DEFAULT ''::text NOT NULL
);


--
-- Name: contact_addresses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_addresses (
    id uuid NOT NULL,
    contact_id uuid NOT NULL,
    kind text DEFAULT 'other'::text NOT NULL,
    street text DEFAULT ''::text NOT NULL,
    zip text DEFAULT ''::text NOT NULL,
    city text DEFAULT ''::text NOT NULL,
    country text DEFAULT 'DE'::text NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: contact_type_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_type_links (
    contact_id uuid NOT NULL,
    type text NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contacts (
    id uuid NOT NULL,
    entity_type text DEFAULT 'company'::text NOT NULL,
    display_name text NOT NULL,
    abbreviation text DEFAULT ''::text NOT NULL,
    email text DEFAULT ''::text NOT NULL,
    phone text DEFAULT ''::text NOT NULL,
    website text DEFAULT ''::text NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.documents (
    id uuid NOT NULL,
    number text,
    date date,
    filename text DEFAULT ''::text NOT NULL,
    path text DEFAULT ''::text NOT NULL,
    info text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid NOT NULL,
    bytes bigint DEFAULT 0 NOT NULL,
    quarantined boolean DEFAULT false NOT NULL,
    original_format text,
    extracted_json jsonb,
    content_sha256 text,
    kind text DEFAULT 'document'::text NOT NULL,
    CONSTRAINT documents_kind_check CHECK ((kind = ANY (ARRAY['document'::text, 'bank_source'::text, 'invoice_attachment'::text]))),
    CONSTRAINT documents_receipt_identity CHECK ((((kind = 'invoice_attachment'::text) AND (number IS NULL) AND (date IS NULL) AND (path <> ''::text) AND (bytes > 0) AND (content_sha256 IS NOT NULL)) OR ((kind <> 'invoice_attachment'::text) AND (number IS NOT NULL) AND (date IS NOT NULL))))
);


--
-- Name: filing_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.filing_events (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    filing_id uuid NOT NULL,
    type text NOT NULL,
    document_id uuid NOT NULL,
    document_sha256 text NOT NULL,
    document_bytes bigint NOT NULL,
    reference text NOT NULL,
    note text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT filing_events_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT filing_events_document_bytes_check CHECK (((document_bytes >= 1) AND (document_bytes <= 26214400))),
    CONSTRAINT filing_events_document_sha256_check CHECK ((document_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT filing_events_note_check CHECK (((length(btrim(note)) >= 1) AND (length(btrim(note)) <= 2000))),
    CONSTRAINT filing_events_reference_check CHECK (((length(btrim(reference)) >= 1) AND (length(btrim(reference)) <= 200))),
    CONSTRAINT filing_events_type_check CHECK ((type = ANY (ARRAY['submitted'::text, 'accepted'::text, 'rejected'::text])))
);


--
-- Name: filing_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.filing_records (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    kind text NOT NULL,
    period text NOT NULL,
    method text NOT NULL,
    version integer NOT NULL,
    replaces_id uuid,
    reason text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    snapshot jsonb NOT NULL,
    snapshot_hash text NOT NULL,
    CONSTRAINT filing_records_check CHECK ((id IS DISTINCT FROM replaces_id)),
    CONSTRAINT filing_records_check1 CHECK (((NOT ((snapshot ->> 'period'::text) IS DISTINCT FROM period)) AND (NOT ((snapshot ->> 'method'::text) IS DISTINCT FROM method)) AND (NOT ((snapshot ->> 'snapshot_hash'::text) IS DISTINCT FROM snapshot_hash)) AND (NOT (jsonb_typeof((snapshot -> 'source_rows'::text)) IS DISTINCT FROM 'array'::text)))),
    CONSTRAINT filing_records_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT filing_records_kind_check CHECK ((kind = 'ustva'::text)),
    CONSTRAINT filing_records_method_check CHECK ((method = ANY (ARRAY['soll'::text, 'ist'::text]))),
    CONSTRAINT filing_records_period_check CHECK ((period ~ '^2026-(0[1-9]|1[0-2]|Q[1-4])$'::text)),
    CONSTRAINT filing_records_reason_check CHECK (((length(btrim(reason)) >= 1) AND (length(btrim(reason)) <= 2000))),
    CONSTRAINT filing_records_snapshot_check CHECK ((jsonb_typeof(snapshot) = 'object'::text)),
    CONSTRAINT filing_records_snapshot_hash_check CHECK ((snapshot_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT filing_records_version_check CHECK ((version > 0))
);


--
-- Name: filing_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.filing_sources (
    tenant_id uuid NOT NULL,
    filing_id uuid NOT NULL,
    booking_id uuid NOT NULL
);


--
-- Name: invoice_attachments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_attachments (
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    document_id uuid NOT NULL,
    "position" integer NOT NULL,
    filename text NOT NULL,
    document_path text NOT NULL,
    document_sha256 text NOT NULL,
    document_bytes integer NOT NULL,
    media_type text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invoice_attachments_document_bytes_check CHECK (((document_bytes >= 1) AND (document_bytes <= 20971520))),
    CONSTRAINT invoice_attachments_document_path_check CHECK ((document_path <> ''::text)),
    CONSTRAINT invoice_attachments_document_sha256_check CHECK ((document_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT invoice_attachments_filename_check CHECK (((length(filename) >= 1) AND (length(filename) <= 255))),
    CONSTRAINT invoice_attachments_media_type_check CHECK ((media_type = ANY (ARRAY['application/pdf'::text, 'text/xml'::text, 'application/zip'::text, 'image/jpeg'::text, 'image/png'::text, 'text/plain'::text]))),
    CONSTRAINT invoice_attachments_position_check CHECK ((("position" >= 1) AND ("position" <= 20)))
);


--
-- Name: invoice_corrections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_corrections (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    original_invoice_id uuid NOT NULL,
    number text NOT NULL,
    issue_date date NOT NULL,
    reason text NOT NULL,
    net_total bigint NOT NULL,
    tax_total bigint NOT NULL,
    gross_total bigint NOT NULL,
    finalized_xml text NOT NULL,
    finalized_pdf_b64 text NOT NULL,
    xml_sha256 text NOT NULL,
    pdf_sha256 text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    legal_ground text,
    document_id uuid,
    document_sha256 text,
    vat_pending_account_id uuid,
    CONSTRAINT invoice_corrections_ground_check CHECK ((((legal_ground IS NULL) AND (document_id IS NULL) AND (document_sha256 IS NULL) AND (vat_pending_account_id IS NULL)) OR ((legal_ground = 'agreed_repayment'::text) AND (document_id IS NOT NULL) AND (document_sha256 ~ '^[0-9a-f]{64}$'::text) AND (vat_pending_account_id IS NOT NULL)))),
    CONSTRAINT invoice_corrections_pdf_hash CHECK ((pdf_sha256 = encode(sha256(decode(finalized_pdf_b64, 'base64'::text)), 'hex'::text))),
    CONSTRAINT invoice_corrections_reason_check CHECK ((btrim(reason) <> ''::text)),
    CONSTRAINT invoice_corrections_totals CHECK ((((net_total + tax_total) = gross_total) AND (gross_total > 0))),
    CONSTRAINT invoice_corrections_xml_hash CHECK ((xml_sha256 = encode(sha256(convert_to(finalized_xml, 'UTF8'::name)), 'hex'::text)))
);


--
-- Name: invoice_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_items (
    id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    article_id uuid,
    description text NOT NULL,
    quantity numeric(12,4),
    unit text DEFAULT 'Stk'::text NOT NULL,
    net_price bigint,
    tax_rate numeric(5,2),
    tenant_id uuid NOT NULL,
    service_period_start date,
    service_period_end date,
    tax_exemption_reason text,
    name text,
    discount jsonb,
    CONSTRAINT invoice_item_service_period_pair CHECK (((service_period_start IS NULL) OR (service_period_end IS NULL) OR (service_period_start <= service_period_end))),
    CONSTRAINT invoice_items_discount_check CHECK (((discount IS NULL) OR (jsonb_typeof(discount) = 'object'::text))),
    CONSTRAINT invoice_items_name_check CHECK (((name IS NULL) OR (length(name) <= 300))),
    CONSTRAINT invoice_items_tax_exemption_reason_check CHECK (((tax_exemption_reason IS NULL) OR ((length(btrim(tax_exemption_reason)) >= 1) AND (length(btrim(tax_exemption_reason)) <= 2000))))
);


--
-- Name: invoice_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_payments (
    id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    booking_id uuid,
    amount bigint NOT NULL,
    paid_at date,
    tenant_id uuid NOT NULL
);


--
-- Name: invoice_pending_tax_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_pending_tax_attempts (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    recipient text NOT NULL,
    created_by text NOT NULL,
    started_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    cc text[] DEFAULT ARRAY[]::text[] NOT NULL,
    bcc text[] DEFAULT ARRAY[]::text[] NOT NULL,
    CONSTRAINT invoice_pending_tax_attempts_bcc_check CHECK (((cardinality(bcc) <= 10) AND (array_position(bcc, NULL::text) IS NULL) AND (array_to_string(bcc, ','::text) !~ '[[:cntrl:][:space:]]'::text))),
    CONSTRAINT invoice_pending_tax_attempts_cc_check CHECK (((cardinality(cc) <= 10) AND (array_position(cc, NULL::text) IS NULL) AND (array_to_string(cc, ','::text) !~ '[[:cntrl:][:space:]]'::text))),
    CONSTRAINT invoice_pending_tax_attempts_copy_limit_check CHECK (((cardinality(cc) + cardinality(bcc)) <= 10)),
    CONSTRAINT invoice_pending_tax_attempts_created_by_check CHECK ((((length(created_by) >= 3) AND (length(created_by) <= 320)) AND (created_by ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'::text))),
    CONSTRAINT invoice_pending_tax_attempts_recipient_check CHECK ((((length(recipient) >= 3) AND (length(recipient) <= 254)) AND (recipient !~ '[[:cntrl:][:space:]]'::text) AND (recipient ~ '^[^@]+@[^@]+\.[^@]+$'::text))),
    CONSTRAINT invoice_pending_tax_attempts_started_at_check CHECK (isfinite(started_at))
);


--
-- Name: invoice_pending_tax_outcomes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_pending_tax_outcomes (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    status text NOT NULL,
    created_by text NOT NULL,
    finished_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT invoice_pending_tax_outcomes_created_by_check CHECK ((((length(created_by) >= 3) AND (length(created_by) <= 320)) AND (created_by ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'::text))),
    CONSTRAINT invoice_pending_tax_outcomes_finished_at_check CHECK (isfinite(finished_at)),
    CONSTRAINT invoice_pending_tax_outcomes_status_check CHECK ((status = ANY (ARRAY['provider_accepted'::text, 'failed'::text, 'unknown'::text])))
);


--
-- Name: invoice_refunds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_refunds (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    source_payment_id uuid NOT NULL,
    correction_id uuid,
    kind text NOT NULL,
    amount bigint NOT NULL,
    refunded_at date NOT NULL,
    bank_account_id uuid NOT NULL,
    bank_coa_id uuid NOT NULL,
    document_id uuid NOT NULL,
    document_sha256 text NOT NULL,
    reference text NOT NULL,
    reason text NOT NULL,
    idempotency_key uuid NOT NULL,
    source_booking_id uuid,
    allocations jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invoice_refunds_allocations_check CHECK (((jsonb_typeof(allocations) = 'array'::text) AND (jsonb_array_length(allocations) > 0))),
    CONSTRAINT invoice_refunds_amount_check CHECK (((amount > 0) AND (amount <= '9007199254740991'::bigint))),
    CONSTRAINT invoice_refunds_document_sha256_check CHECK ((document_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT invoice_refunds_kind_check CHECK ((kind = ANY (ARRAY['consideration'::text, 'overpayment'::text]))),
    CONSTRAINT invoice_refunds_kind_correction CHECK ((((kind = 'consideration'::text) AND (correction_id IS NOT NULL)) OR ((kind = 'overpayment'::text) AND (correction_id IS NULL)))),
    CONSTRAINT invoice_refunds_reason_check CHECK (((btrim(reason) <> ''::text) AND (length(reason) <= 2000))),
    CONSTRAINT invoice_refunds_reference_check CHECK (((btrim(reference) <> ''::text) AND (length(reference) <= 256)))
);


--
-- Name: invoice_required_field_requests; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_required_field_requests (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    operation text NOT NULL,
    request_hash text NOT NULL,
    invoice_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT invoice_required_field_requests_operation_check CHECK ((operation = ANY (ARRAY['draft.create'::text, 'template.copy'::text]))),
    CONSTRAINT invoice_required_field_requests_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: invoice_service_contracts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_service_contracts (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    request_hash text NOT NULL,
    initial_state jsonb NOT NULL,
    account_ids jsonb NOT NULL,
    document_id uuid NOT NULL,
    document_sha256 text NOT NULL,
    content_base64 text NOT NULL,
    reason text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT invoice_service_contracts_account_ids_check CHECK ((jsonb_typeof(account_ids) = 'object'::text)),
    CONSTRAINT invoice_service_contracts_check CHECK ((document_sha256 = encode(sha256(decode(content_base64, 'base64'::text)), 'hex'::text))),
    CONSTRAINT invoice_service_contracts_document_sha256_check CHECK ((document_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT invoice_service_contracts_initial_state_check CHECK ((jsonb_typeof(initial_state) = 'object'::text)),
    CONSTRAINT invoice_service_contracts_reason_check CHECK (((length(btrim(reason)) >= 10) AND (length(btrim(reason)) <= 4000))),
    CONSTRAINT invoice_service_contracts_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text))
);


--
-- Name: invoice_service_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_service_events (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    version integer NOT NULL,
    previous_event_id uuid,
    idempotency_key uuid NOT NULL,
    request_hash text NOT NULL,
    command jsonb NOT NULL,
    state jsonb NOT NULL,
    pairs jsonb NOT NULL,
    tax_facts jsonb NOT NULL,
    postings jsonb NOT NULL,
    source_bank_id uuid,
    invoice_payment_id uuid,
    document_id uuid NOT NULL,
    document_sha256 text NOT NULL,
    content_base64 text NOT NULL,
    reason text NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT invoice_service_events_check CHECK ((((command ->> 'type'::text) = 'receipt'::text) = (invoice_payment_id IS NOT NULL))),
    CONSTRAINT invoice_service_events_check1 CHECK ((((command ->> 'type'::text) = ANY (ARRAY['receipt'::text, 'refund'::text])) = (source_bank_id IS NOT NULL))),
    CONSTRAINT invoice_service_events_check2 CHECK ((document_sha256 = encode(sha256(decode(content_base64, 'base64'::text)), 'hex'::text))),
    CONSTRAINT invoice_service_events_check3 CHECK ((jsonb_array_length(pairs) = jsonb_array_length(postings))),
    CONSTRAINT invoice_service_events_command_check CHECK (((jsonb_typeof(command) = 'object'::text) AND ((command ->> 'type'::text) = ANY (ARRAY['receipt'::text, 'complete'::text, 'cancel'::text, 'refund'::text])))),
    CONSTRAINT invoice_service_events_document_sha256_check CHECK ((document_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT invoice_service_events_pairs_check CHECK ((jsonb_typeof(pairs) = 'array'::text)),
    CONSTRAINT invoice_service_events_postings_check CHECK ((jsonb_typeof(postings) = 'array'::text)),
    CONSTRAINT invoice_service_events_reason_check CHECK (((length(btrim(reason)) >= 10) AND (length(btrim(reason)) <= 4000))),
    CONSTRAINT invoice_service_events_request_hash_check CHECK ((request_hash ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT invoice_service_events_state_check CHECK ((jsonb_typeof(state) = 'object'::text)),
    CONSTRAINT invoice_service_events_tax_facts_check CHECK ((jsonb_typeof(tax_facts) = 'array'::text)),
    CONSTRAINT invoice_service_events_version_check CHECK ((version > 0))
);


--
-- Name: invoice_tax_supplement_attempts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_tax_supplement_attempts (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    supplement_id uuid NOT NULL,
    idempotency_key uuid NOT NULL,
    recipient text NOT NULL,
    started_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    created_by text NOT NULL,
    cc text[] DEFAULT ARRAY[]::text[] NOT NULL,
    bcc text[] DEFAULT ARRAY[]::text[] NOT NULL,
    CONSTRAINT invoice_tax_supplement_attempts_bcc_check CHECK (((cardinality(bcc) <= 10) AND (array_position(bcc, NULL::text) IS NULL) AND (array_to_string(bcc, ','::text) !~ '[[:cntrl:][:space:]]'::text))),
    CONSTRAINT invoice_tax_supplement_attempts_cc_check CHECK (((cardinality(cc) <= 10) AND (array_position(cc, NULL::text) IS NULL) AND (array_to_string(cc, ','::text) !~ '[[:cntrl:][:space:]]'::text))),
    CONSTRAINT invoice_tax_supplement_attempts_copy_limit_check CHECK (((cardinality(cc) + cardinality(bcc)) <= 10)),
    CONSTRAINT invoice_tax_supplement_attempts_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT invoice_tax_supplement_attempts_recipient_check CHECK ((((length(recipient) >= 3) AND (length(recipient) <= 254)) AND (recipient !~ '[[:cntrl:]]'::text)))
);


--
-- Name: invoice_tax_supplement_outcomes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_tax_supplement_outcomes (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    supplement_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    status text NOT NULL,
    finished_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    created_by text NOT NULL,
    CONSTRAINT invoice_tax_supplement_outcomes_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT invoice_tax_supplement_outcomes_status_check CHECK ((status = ANY (ARRAY['smtp_accepted'::text, 'failed'::text, 'unknown'::text])))
);


--
-- Name: invoice_tax_supplements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_tax_supplements (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    original_number text NOT NULL,
    original_issue_date date NOT NULL,
    original_pdf_sha256 text NOT NULL,
    kind text NOT NULL,
    value text NOT NULL,
    reason text NOT NULL,
    number_assignment_confirmed boolean NOT NULL,
    idempotency_key uuid NOT NULL,
    issue_date date NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    finalized_pdf_b64 text NOT NULL,
    pdf_sha256 text NOT NULL,
    voluntary boolean NOT NULL,
    CONSTRAINT invoice_tax_supplements_check CHECK ((((kind = 'tax_number'::text) AND (value ~ '^([0-9]{2,3}/[0-9]{3}/[0-9]{4,5}|[0-9]{13})$'::text)) OR ((kind = 'vat_id'::text) AND (value ~ '^DE[0-9]{9}$'::text)))),
    CONSTRAINT invoice_tax_supplements_created_by_check CHECK (((length(btrim(created_by)) >= 1) AND (length(btrim(created_by)) <= 320))),
    CONSTRAINT invoice_tax_supplements_finalized_pdf_b64_check CHECK ((length(finalized_pdf_b64) > 0)),
    CONSTRAINT invoice_tax_supplements_kind_check CHECK ((kind = ANY (ARRAY['tax_number'::text, 'vat_id'::text]))),
    CONSTRAINT invoice_tax_supplements_number_assignment_confirmed_check CHECK (number_assignment_confirmed),
    CONSTRAINT invoice_tax_supplements_original_pdf_sha256_check CHECK ((original_pdf_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT invoice_tax_supplements_pdf_sha256_check CHECK ((pdf_sha256 ~ '^[a-f0-9]{64}$'::text)),
    CONSTRAINT invoice_tax_supplements_reason_check CHECK (((length(btrim(reason)) >= 10) AND (length(btrim(reason)) <= 2000)))
);


--
-- Name: invoice_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoice_templates (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    contact_id uuid,
    buyer_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    version integer DEFAULT 1 NOT NULL,
    idempotency_key uuid NOT NULL,
    request_hash text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    payment_terms jsonb,
    CONSTRAINT invoice_templates_buyer_snapshot_check CHECK ((jsonb_typeof(buyer_snapshot) = 'object'::text)),
    CONSTRAINT invoice_templates_items_check CHECK (((jsonb_typeof(items) = 'array'::text) AND (jsonb_array_length(items) <= 200))),
    CONSTRAINT invoice_templates_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 200))),
    CONSTRAINT invoice_templates_notes_check CHECK ((length(notes) <= 10000)),
    CONSTRAINT invoice_templates_payment_terms_check CHECK (public.invoice_payment_terms_valid(payment_terms, true)),
    CONSTRAINT invoice_templates_version_check CHECK ((version > 0))
);


--
-- Name: invoices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.invoices (
    id uuid NOT NULL,
    document_type text DEFAULT 'invoice'::text NOT NULL,
    number text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    seller_snapshot jsonb NOT NULL,
    buyer_snapshot jsonb NOT NULL,
    contact_id uuid,
    source_quote_id uuid,
    issue_date date,
    due_date date,
    valid_until date,
    notes text DEFAULT ''::text NOT NULL,
    net_total bigint,
    tax_total bigint,
    gross_total bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid NOT NULL,
    delivery_date date,
    finalized_xml text,
    finalized_pdf_b64 text,
    xml_sha256 text,
    pdf_sha256 text,
    invoice_format text DEFAULT 'xrechnung'::text NOT NULL,
    pdf_business_case text,
    pdf_recipient_consent boolean DEFAULT false NOT NULL,
    source_template_id uuid,
    template_month text,
    idempotency_key uuid,
    template_request_hash text,
    pending_tax jsonb,
    pending_tax_fingerprint text,
    payment_terms jsonb,
    seller_contact_id uuid,
    draft_version integer DEFAULT 1 NOT NULL,
    document_settings jsonb,
    recipient jsonb,
    service_period_start date,
    service_period_end date,
    CONSTRAINT invoice_common_period_order CHECK (((service_period_start IS NULL) OR (service_period_end IS NULL) OR (service_period_start <= service_period_end))),
    CONSTRAINT invoice_format_check CHECK ((((invoice_format = 'xrechnung'::text) AND (pdf_business_case IS NULL) AND (NOT pdf_recipient_consent)) OR ((invoice_format = 'pdf'::text) AND (document_type = 'invoice'::text) AND (NOT (pdf_business_case IS DISTINCT FROM 'domestic-standard'::text)) AND pdf_recipient_consent AND (finalized_xml IS NULL) AND (xml_sha256 IS NULL)))),
    CONSTRAINT invoice_pending_tax_pair CHECK ((((pending_tax IS NULL) AND (pending_tax_fingerprint IS NULL)) OR ((pending_tax IS NOT NULL) AND (jsonb_typeof(pending_tax) = 'object'::text) AND (pending_tax_fingerprint IS NOT NULL) AND (pending_tax_fingerprint ~ '^[a-f0-9]{64}$'::text)))),
    CONSTRAINT invoice_template_source_complete CHECK ((((source_template_id IS NULL) AND (template_month IS NULL) AND (idempotency_key IS NULL) AND (template_request_hash IS NULL)) OR ((source_template_id IS NOT NULL) AND (template_month IS NOT NULL) AND (template_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'::text) AND (idempotency_key IS NOT NULL) AND (template_request_hash IS NOT NULL)))),
    CONSTRAINT invoices_document_settings_check CHECK (((document_settings IS NULL) OR (jsonb_typeof(document_settings) = 'object'::text))),
    CONSTRAINT invoices_draft_version_check CHECK ((draft_version > 0)),
    CONSTRAINT invoices_payment_terms_check CHECK ((((status = ANY (ARRAY['draft'::text, 'cancelled'::text])) AND ((payment_terms IS NULL) OR (jsonb_typeof(payment_terms) = 'object'::text))) OR public.invoice_payment_terms_valid(payment_terms, false))),
    CONSTRAINT invoices_recipient_check CHECK (((recipient IS NULL) OR (jsonb_typeof(recipient) = 'object'::text)))
);


--
-- Name: number_ranges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.number_ranges (
    id uuid NOT NULL,
    kind text NOT NULL,
    prefix text DEFAULT ''::text NOT NULL,
    letter text DEFAULT ''::text NOT NULL,
    current integer DEFAULT 0 NOT NULL,
    year integer,
    tenant_id uuid NOT NULL,
    CONSTRAINT number_ranges_values_check CHECK (((kind = ANY (ARRAY['invoice'::text, 'quote'::text, 'receipt'::text])) AND (current >= 0) AND ((year IS NULL) OR ((year >= 1900) AND (year <= 9999)))))
);


--
-- Name: person_details; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.person_details (
    contact_id uuid NOT NULL,
    first_name text DEFAULT ''::text NOT NULL,
    last_name text DEFAULT ''::text NOT NULL,
    birth_date date,
    "position" text DEFAULT ''::text NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: person_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.person_roles (
    contact_id uuid NOT NULL,
    role text NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: reminders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reminders (
    id uuid NOT NULL,
    invoice_id uuid NOT NULL,
    level integer NOT NULL,
    sent_at timestamp with time zone DEFAULT now(),
    notes text DEFAULT ''::text NOT NULL,
    tenant_id uuid NOT NULL
);


--
-- Name: session; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.session (
    id text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    token text NOT NULL,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL,
    ip_address text,
    user_agent text,
    user_id text NOT NULL
);


--
-- Name: tax_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tax_keys (
    key text NOT NULL,
    tax_rate numeric,
    description text DEFAULT ''::text NOT NULL,
    tax_type text
);


--
-- Name: tenant_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_settings (
    tenant_id uuid NOT NULL,
    registration_open boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."user" (
    id text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    email_verified boolean DEFAULT false NOT NULL,
    image text,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL,
    tenant_id uuid NOT NULL,
    role text DEFAULT 'member'::text NOT NULL,
    disabled boolean DEFAULT false NOT NULL,
    credentials_invalid_before timestamp with time zone DEFAULT '1970-01-01 00:00:00+00'::timestamp with time zone NOT NULL,
    CONSTRAINT user_role_valid CHECK ((role = ANY (ARRAY['member'::text, 'owner'::text])))
);


--
-- Name: verification; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.verification (
    id text NOT NULL,
    identifier text NOT NULL,
    value text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL
);


--
-- Name: workflow_removals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workflow_removals (
    tenant_id uuid NOT NULL,
    entity_kind text NOT NULL,
    entity_id uuid NOT NULL,
    archived_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    actor text NOT NULL,
    original_state jsonb NOT NULL,
    restored_at timestamp with time zone,
    restored_by text,
    CONSTRAINT workflow_removals_actor_check CHECK (((length(btrim(actor)) >= 1) AND (length(btrim(actor)) <= 320))),
    CONSTRAINT workflow_removals_check CHECK ((isfinite(archived_at) AND isfinite(restored_at))),
    CONSTRAINT workflow_removals_check1 CHECK ((((restored_at IS NULL) AND (restored_by IS NULL)) OR ((entity_kind = 'booking'::text) AND (restored_at >= archived_at) AND ((length(btrim(restored_by)) >= 1) AND (length(btrim(restored_by)) <= 320))))),
    CONSTRAINT workflow_removals_entity_kind_check CHECK ((entity_kind = ANY (ARRAY['document'::text, 'booking'::text, 'invoice'::text, 'contact'::text, 'category'::text, 'skr'::text, 'bank_account'::text, 'article'::text, 'number_range'::text, 'invoice_template'::text, 'trip'::text, 'worktime'::text, 'reminder'::text, 'closing'::text, 'filing'::text, 'asset'::text]))),
    CONSTRAINT workflow_removals_original_state_check CHECK ((jsonb_typeof(original_state) = 'object'::text))
);


--
-- Name: account account_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT account_pkey PRIMARY KEY (id);


--
-- Name: accounting_periods accounting_periods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounting_periods
    ADD CONSTRAINT accounting_periods_pkey PRIMARY KEY (tenant_id, period);


--
-- Name: api_tokens api_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_pkey PRIMARY KEY (id);


--
-- Name: api_tokens api_tokens_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_token_hash_unique UNIQUE (token_hash);


--
-- Name: articles articles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_pkey PRIMARY KEY (id);


--
-- Name: asset_categories asset_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_categories
    ADD CONSTRAINT asset_categories_pkey PRIMARY KEY (id);


--
-- Name: asset_depreciations asset_depreciations_asset_id_year_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_depreciations
    ADD CONSTRAINT asset_depreciations_asset_id_year_pk PRIMARY KEY (asset_id, year);


--
-- Name: asset_depreciations asset_depreciations_tenant_booking_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_depreciations
    ADD CONSTRAINT asset_depreciations_tenant_booking_unique UNIQUE (tenant_id, booking_id);


--
-- Name: asset_disposals asset_disposals_one_asset; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_one_asset UNIQUE (tenant_id, asset_id);


--
-- Name: asset_disposals asset_disposals_one_depreciation; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_one_depreciation UNIQUE (tenant_id, depreciation_booking_id);


--
-- Name: asset_disposals asset_disposals_one_invoice; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_one_invoice UNIQUE (tenant_id, sale_invoice_id);


--
-- Name: asset_disposals asset_disposals_one_residual; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_one_residual UNIQUE (tenant_id, residual_booking_id);


--
-- Name: asset_disposals asset_disposals_one_revenue; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_one_revenue UNIQUE (tenant_id, sale_revenue_booking_id);


--
-- Name: asset_disposals asset_disposals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_pkey PRIMARY KEY (id);


--
-- Name: asset_disposals asset_disposals_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: assets assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_pkey PRIMARY KEY (id);


--
-- Name: assets assets_tenant_acquisition_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_acquisition_unique UNIQUE (tenant_id, booking_id);


--
-- Name: assets assets_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: assets assets_tenant_inventory_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_inventory_unique UNIQUE (tenant_id, inventory_number);


--
-- Name: audit_events audit_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_pkey PRIMARY KEY (id);


--
-- Name: bank_account_links bank_account_links_account_scope_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_account_scope_unique UNIQUE (tenant_id, id, bank_account_id, account_identity);


--
-- Name: bank_account_links bank_account_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_pkey PRIMARY KEY (id);


--
-- Name: bank_account_links bank_account_links_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: bank_accounts bank_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_accounts
    ADD CONSTRAINT bank_accounts_pkey PRIMARY KEY (id);


--
-- Name: bank_accounts bank_accounts_refund_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_accounts
    ADD CONSTRAINT bank_accounts_refund_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: bank_accounts bank_accounts_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_accounts
    ADD CONSTRAINT bank_accounts_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: bank_connections bank_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_pkey PRIMARY KEY (id);


--
-- Name: bank_connections bank_connections_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: bank_sources bank_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_pkey PRIMARY KEY (id);


--
-- Name: bank_sources bank_sources_run_key_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_run_key_unique UNIQUE (tenant_id, run_id, source_key);


--
-- Name: bank_sources bank_sources_scope_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_scope_unique UNIQUE (tenant_id, run_id, account_link_id, id);


--
-- Name: bank_sources bank_sources_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: bank_sync_runs bank_sync_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sync_runs
    ADD CONSTRAINT bank_sync_runs_pkey PRIMARY KEY (id);


--
-- Name: bank_sync_runs bank_sync_runs_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sync_runs
    ADD CONSTRAINT bank_sync_runs_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: bank_transactions bank_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_pkey PRIMARY KEY (id);


--
-- Name: bank_transactions bank_transactions_source_entry_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_source_entry_unique UNIQUE (tenant_id, source_id, source_entry_key);


--
-- Name: bank_transactions bank_transactions_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: booking_capital_classifications booking_capital_classifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capital_classifications
    ADD CONSTRAINT booking_capital_classifications_pkey PRIMARY KEY (id);


--
-- Name: booking_capital_classifications booking_capital_classifications_tenant_id_booking_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capital_classifications
    ADD CONSTRAINT booking_capital_classifications_tenant_id_booking_id_key UNIQUE (tenant_id, booking_id);


--
-- Name: booking_capture_policies booking_capture_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capture_policies
    ADD CONSTRAINT booking_capture_policies_pkey PRIMARY KEY (id);


--
-- Name: booking_documents booking_documents_booking_id_document_id_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_documents
    ADD CONSTRAINT booking_documents_booking_id_document_id_pk PRIMARY KEY (booking_id, document_id);


--
-- Name: booking_evidence booking_evidence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_evidence
    ADD CONSTRAINT booking_evidence_pkey PRIMARY KEY (id);


--
-- Name: booking_evidence booking_evidence_scope_identity; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_evidence
    ADD CONSTRAINT booking_evidence_scope_identity UNIQUE (tenant_id, booking_id, document_id, id);


--
-- Name: bookings bookings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_pkey PRIMARY KEY (id);


--
-- Name: bookings bookings_tax_capture_check; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.bookings
    ADD CONSTRAINT bookings_tax_capture_check CHECK (public.booking_tax_capture_valid(bookings.*));


--
-- Name: bookings bookings_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: categories categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (id);


--
-- Name: categories categories_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: chart_of_accounts chart_of_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chart_of_accounts
    ADD CONSTRAINT chart_of_accounts_pkey PRIMARY KEY (id);


--
-- Name: chart_of_accounts chart_of_accounts_tenant_framework_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chart_of_accounts
    ADD CONSTRAINT chart_of_accounts_tenant_framework_number_unique UNIQUE (tenant_id, framework, number);


--
-- Name: chart_of_accounts chart_of_accounts_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chart_of_accounts
    ADD CONSTRAINT chart_of_accounts_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: closing_documents closing_documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_documents
    ADD CONSTRAINT closing_documents_pkey PRIMARY KEY (tenant_id, closing_id, document_id);


--
-- Name: closing_events closing_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_events
    ADD CONSTRAINT closing_events_pkey PRIMARY KEY (id);


--
-- Name: closing_events closing_events_tenant_id_closing_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_events
    ADD CONSTRAINT closing_events_tenant_id_closing_id_key UNIQUE (tenant_id, closing_id);


--
-- Name: closing_events closing_events_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_events
    ADD CONSTRAINT closing_events_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: closing_records closing_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_records
    ADD CONSTRAINT closing_records_pkey PRIMARY KEY (id);


--
-- Name: closing_records closing_records_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_records
    ADD CONSTRAINT closing_records_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: closing_records closing_records_tenant_id_year_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_records
    ADD CONSTRAINT closing_records_tenant_id_year_version_key UNIQUE (tenant_id, year, version);


--
-- Name: closing_sources closing_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_sources
    ADD CONSTRAINT closing_sources_pkey PRIMARY KEY (tenant_id, closing_id, booking_id);


--
-- Name: company_details company_details_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_details
    ADD CONSTRAINT company_details_pkey PRIMARY KEY (contact_id);


--
-- Name: contact_addresses contact_addresses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_addresses
    ADD CONSTRAINT contact_addresses_pkey PRIMARY KEY (id);


--
-- Name: contact_type_links contact_type_links_contact_id_type_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_type_links
    ADD CONSTRAINT contact_type_links_contact_id_type_pk PRIMARY KEY (contact_id, type);


--
-- Name: contacts contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_pkey PRIMARY KEY (id);


--
-- Name: contacts contacts_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (id);


--
-- Name: documents documents_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: filing_events filing_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_events
    ADD CONSTRAINT filing_events_pkey PRIMARY KEY (id);


--
-- Name: filing_events filing_events_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_events
    ADD CONSTRAINT filing_events_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: filing_records filing_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_records
    ADD CONSTRAINT filing_records_pkey PRIMARY KEY (id);


--
-- Name: filing_records filing_records_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_records
    ADD CONSTRAINT filing_records_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: filing_records filing_records_tenant_id_kind_period_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_records
    ADD CONSTRAINT filing_records_tenant_id_kind_period_version_key UNIQUE (tenant_id, kind, period, version);


--
-- Name: filing_sources filing_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_sources
    ADD CONSTRAINT filing_sources_pkey PRIMARY KEY (tenant_id, filing_id, booking_id);


--
-- Name: invoice_attachments invoice_attachments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_attachments
    ADD CONSTRAINT invoice_attachments_pkey PRIMARY KEY (tenant_id, invoice_id, document_id);


--
-- Name: invoice_attachments invoice_attachments_tenant_id_invoice_id_position_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_attachments
    ADD CONSTRAINT invoice_attachments_tenant_id_invoice_id_position_key UNIQUE (tenant_id, invoice_id, "position");


--
-- Name: invoice_corrections invoice_corrections_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_number_unique UNIQUE (tenant_id, number);


--
-- Name: invoice_corrections invoice_corrections_original_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_original_unique UNIQUE (tenant_id, original_invoice_id);


--
-- Name: invoice_corrections invoice_corrections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_pkey PRIMARY KEY (id);


--
-- Name: invoice_corrections invoice_corrections_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: invoice_items invoice_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT invoice_items_pkey PRIMARY KEY (id);


--
-- Name: invoices invoice_non_draft_amounts; Type: CHECK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE public.invoices
    ADD CONSTRAINT invoice_non_draft_amounts CHECK (((status = ANY (ARRAY['draft'::text, 'cancelled'::text])) OR ((net_total IS NOT NULL) AND (tax_total IS NOT NULL) AND (gross_total IS NOT NULL)))) NOT VALID;


--
-- Name: invoice_payments invoice_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_payments
    ADD CONSTRAINT invoice_payments_pkey PRIMARY KEY (id);


--
-- Name: invoice_payments invoice_payments_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_payments
    ADD CONSTRAINT invoice_payments_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: invoice_pending_tax_attempts invoice_pending_tax_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_attempts
    ADD CONSTRAINT invoice_pending_tax_attempts_pkey PRIMARY KEY (id);


--
-- Name: invoice_pending_tax_attempts invoice_pending_tax_attempts_tenant_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_attempts
    ADD CONSTRAINT invoice_pending_tax_attempts_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_pending_tax_attempts invoice_pending_tax_attempts_tenant_id_invoice_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_attempts
    ADD CONSTRAINT invoice_pending_tax_attempts_tenant_id_invoice_id_id_key UNIQUE (tenant_id, invoice_id, id);


--
-- Name: invoice_pending_tax_outcomes invoice_pending_tax_outcomes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_outcomes
    ADD CONSTRAINT invoice_pending_tax_outcomes_pkey PRIMARY KEY (id);


--
-- Name: invoice_pending_tax_outcomes invoice_pending_tax_outcomes_tenant_id_attempt_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_outcomes
    ADD CONSTRAINT invoice_pending_tax_outcomes_tenant_id_attempt_id_key UNIQUE (tenant_id, attempt_id);


--
-- Name: invoice_refunds invoice_refunds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_pkey PRIMARY KEY (id);


--
-- Name: invoice_refunds invoice_refunds_reference_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_reference_unique UNIQUE (tenant_id, bank_account_id, reference);


--
-- Name: invoice_refunds invoice_refunds_replay_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_replay_unique UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_refunds invoice_refunds_source_booking_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_source_booking_unique UNIQUE (tenant_id, source_booking_id);


--
-- Name: invoice_refunds invoice_refunds_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: invoice_required_field_requests invoice_required_field_requests_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_required_field_requests
    ADD CONSTRAINT invoice_required_field_requests_pkey PRIMARY KEY (id);


--
-- Name: invoice_required_field_requests invoice_required_field_requests_tenant_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_required_field_requests
    ADD CONSTRAINT invoice_required_field_requests_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_service_contracts invoice_service_contracts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_contracts
    ADD CONSTRAINT invoice_service_contracts_pkey PRIMARY KEY (id);


--
-- Name: invoice_service_contracts invoice_service_contracts_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_contracts
    ADD CONSTRAINT invoice_service_contracts_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: invoice_service_contracts invoice_service_contracts_tenant_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_contracts
    ADD CONSTRAINT invoice_service_contracts_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_service_contracts invoice_service_contracts_tenant_id_invoice_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_contracts
    ADD CONSTRAINT invoice_service_contracts_tenant_id_invoice_id_key UNIQUE (tenant_id, invoice_id);


--
-- Name: invoice_service_events invoice_service_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_pkey PRIMARY KEY (id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_invoice_id_version_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_invoice_id_version_key UNIQUE (tenant_id, invoice_id, version);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_invoice_payment_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_invoice_payment_id_key UNIQUE (tenant_id, invoice_payment_id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_source_bank_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_source_bank_id_key UNIQUE (tenant_id, source_bank_id);


--
-- Name: invoice_tax_supplement_attempts invoice_tax_supplement_attemp_tenant_id_invoice_id_suppleme_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_attempts
    ADD CONSTRAINT invoice_tax_supplement_attemp_tenant_id_invoice_id_suppleme_key UNIQUE (tenant_id, invoice_id, supplement_id, id);


--
-- Name: invoice_tax_supplement_attempts invoice_tax_supplement_attempts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_attempts
    ADD CONSTRAINT invoice_tax_supplement_attempts_pkey PRIMARY KEY (id);


--
-- Name: invoice_tax_supplement_attempts invoice_tax_supplement_attempts_tenant_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_attempts
    ADD CONSTRAINT invoice_tax_supplement_attempts_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_tax_supplement_outcomes invoice_tax_supplement_outcomes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_outcomes
    ADD CONSTRAINT invoice_tax_supplement_outcomes_pkey PRIMARY KEY (id);


--
-- Name: invoice_tax_supplement_outcomes invoice_tax_supplement_outcomes_tenant_id_attempt_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_outcomes
    ADD CONSTRAINT invoice_tax_supplement_outcomes_tenant_id_attempt_id_key UNIQUE (tenant_id, attempt_id);


--
-- Name: invoice_tax_supplements invoice_tax_supplements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplements
    ADD CONSTRAINT invoice_tax_supplements_pkey PRIMARY KEY (id);


--
-- Name: invoice_tax_supplements invoice_tax_supplements_tenant_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplements
    ADD CONSTRAINT invoice_tax_supplements_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_tax_supplements invoice_tax_supplements_tenant_id_invoice_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplements
    ADD CONSTRAINT invoice_tax_supplements_tenant_id_invoice_id_id_key UNIQUE (tenant_id, invoice_id, id);


--
-- Name: invoice_tax_supplements invoice_tax_supplements_tenant_id_invoice_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplements
    ADD CONSTRAINT invoice_tax_supplements_tenant_id_invoice_id_key UNIQUE (tenant_id, invoice_id);


--
-- Name: invoices invoice_template_request_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoice_template_request_unique UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoice_templates invoice_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_templates
    ADD CONSTRAINT invoice_templates_pkey PRIMARY KEY (id);


--
-- Name: invoice_templates invoice_templates_tenant_id_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_templates
    ADD CONSTRAINT invoice_templates_tenant_id_id_key UNIQUE (tenant_id, id);


--
-- Name: invoice_templates invoice_templates_tenant_id_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_templates
    ADD CONSTRAINT invoice_templates_tenant_id_idempotency_key_key UNIQUE (tenant_id, idempotency_key);


--
-- Name: invoices invoices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_pkey PRIMARY KEY (id);


--
-- Name: invoices invoices_tenant_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_tenant_id_unique UNIQUE (tenant_id, id);


--
-- Name: invoices invoices_tenant_type_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_tenant_type_number_unique UNIQUE (tenant_id, document_type, number);


--
-- Name: number_ranges number_ranges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.number_ranges
    ADD CONSTRAINT number_ranges_pkey PRIMARY KEY (id);


--
-- Name: person_details person_details_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_details
    ADD CONSTRAINT person_details_pkey PRIMARY KEY (contact_id);


--
-- Name: person_roles person_roles_contact_id_role_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_roles
    ADD CONSTRAINT person_roles_contact_id_role_pk PRIMARY KEY (contact_id, role);


--
-- Name: reminders reminders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reminders
    ADD CONSTRAINT reminders_pkey PRIMARY KEY (id);


--
-- Name: session session_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_pkey PRIMARY KEY (id);


--
-- Name: session session_token_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_token_unique UNIQUE (token);


--
-- Name: tax_keys tax_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tax_keys
    ADD CONSTRAINT tax_keys_pkey PRIMARY KEY (key);


--
-- Name: tenant_settings tenant_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_settings
    ADD CONSTRAINT tenant_settings_pkey PRIMARY KEY (tenant_id);


--
-- Name: tenants tenants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_pkey PRIMARY KEY (id);


--
-- Name: user user_email_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_email_unique UNIQUE (email);


--
-- Name: user user_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_pkey PRIMARY KEY (id);


--
-- Name: verification verification_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.verification
    ADD CONSTRAINT verification_pkey PRIMARY KEY (id);


--
-- Name: workflow_removals workflow_removals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_removals
    ADD CONSTRAINT workflow_removals_pkey PRIMARY KEY (tenant_id, entity_kind, entity_id);


--
-- Name: account_issuer_account_id_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX account_issuer_account_id_unique ON public.account USING btree (issuer, account_id);


--
-- Name: account_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX account_user_id_idx ON public.account USING btree (user_id);


--
-- Name: api_tokens_owner_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_tokens_owner_email_idx ON public.api_tokens USING btree (owner_email);


--
-- Name: api_tokens_owner_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX api_tokens_owner_tenant_idx ON public.api_tokens USING btree (tenant_id, owner_user_id);


--
-- Name: audit_events_entity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_events_entity_idx ON public.audit_events USING btree (entity, entity_id);


--
-- Name: audit_events_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_events_tenant_idx ON public.audit_events USING btree (tenant_id);


--
-- Name: audit_masterdata_history_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_masterdata_history_idx ON public.audit_events USING btree (tenant_id, entity_id, occurred_at, id) WHERE (entity = ANY (ARRAY['chart_of_accounts'::text, 'categories'::text, 'bank_accounts'::text, 'contacts'::text, 'contact_addresses'::text, 'company_details'::text, 'person_details'::text, 'contact_type_links'::text, 'person_roles'::text]));


--
-- Name: audit_number_allocation_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX audit_number_allocation_unique ON public.audit_events USING btree (tenant_id, ((after ->> 'kind'::text)), ((after ->> 'number'::text))) WHERE (action = 'number_range.allocate'::text);


--
-- Name: bank_account_links_active_account_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bank_account_links_active_account_unique ON public.bank_account_links USING btree (tenant_id, bank_account_id) WHERE active;


--
-- Name: bank_account_links_active_key_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bank_account_links_active_key_unique ON public.bank_account_links USING btree (tenant_id, connection_id, account_key) WHERE active;


--
-- Name: bank_account_links_connection_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_account_links_connection_idx ON public.bank_account_links USING btree (tenant_id, connection_id);


--
-- Name: bank_connections_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_connections_tenant_created_idx ON public.bank_connections USING btree (tenant_id, created_at, id);


--
-- Name: bank_sources_account_link_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_sources_account_link_idx ON public.bank_sources USING btree (tenant_id, account_link_id);


--
-- Name: bank_sources_document_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_sources_document_idx ON public.bank_sources USING btree (tenant_id, document_id);


--
-- Name: bank_sync_runs_connection_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_sync_runs_connection_idx ON public.bank_sync_runs USING btree (tenant_id, connection_id);


--
-- Name: bank_sync_runs_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_sync_runs_tenant_created_idx ON public.bank_sync_runs USING btree (tenant_id, created_at, id);


--
-- Name: bank_transactions_booking_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bank_transactions_booking_unique ON public.bank_transactions USING btree (tenant_id, booking_id) WHERE (booking_id IS NOT NULL);


--
-- Name: bank_transactions_fingerprint_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_transactions_fingerprint_idx ON public.bank_transactions USING btree (tenant_id, account_identity, fingerprint);


--
-- Name: bank_transactions_imported_account_identity_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bank_transactions_imported_account_identity_unique ON public.bank_transactions USING btree (tenant_id, bank_account_id, identity_key) WHERE (status = 'imported'::text);


--
-- Name: bank_transactions_imported_identity_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bank_transactions_imported_identity_unique ON public.bank_transactions USING btree (tenant_id, account_identity, identity_key) WHERE (status = 'imported'::text);


--
-- Name: bank_transactions_run_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bank_transactions_run_idx ON public.bank_transactions USING btree (tenant_id, run_id, created_at, id);


--
-- Name: booking_capture_policy_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_capture_policy_time_idx ON public.booking_capture_policies USING btree (tenant_id, created_at);


--
-- Name: booking_evidence_booking_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX booking_evidence_booking_idx ON public.booking_evidence USING btree (tenant_id, booking_id);


--
-- Name: bookings_booking_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_booking_date_idx ON public.bookings USING btree (booking_date);


--
-- Name: bookings_coa_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_coa_id_idx ON public.bookings USING btree (coa_id);


--
-- Name: bookings_journal_group_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_journal_group_idx ON public.bookings USING btree (tenant_id, journal_group_id);


--
-- Name: bookings_monthly_service_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_monthly_service_idx ON public.bookings USING btree (tenant_id, monthly_service_event_id) WHERE (monthly_service_event_id IS NOT NULL);


--
-- Name: bookings_one_reversal_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bookings_one_reversal_unique ON public.bookings USING btree (tenant_id, reversal_of) WHERE (reversal_of IS NOT NULL);


--
-- Name: bookings_parent_booking_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_parent_booking_id_idx ON public.bookings USING btree (parent_booking_id);


--
-- Name: bookings_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_status_idx ON public.bookings USING btree (status);


--
-- Name: bookings_tax_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_tax_idx ON public.bookings USING btree (tenant_id, tax_category, posting_kind);


--
-- Name: bookings_tax_source_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_tax_source_idx ON public.bookings USING btree (tenant_id, tax_source_booking_id);


--
-- Name: bookings_tax_source_pair_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bookings_tax_source_pair_unique ON public.bookings USING btree (tenant_id, tax_source_booking_id, coa_id, counter_coa_id) WHERE (tax_source_booking_id IS NOT NULL);


--
-- Name: bookings_tenant_bank_account_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_tenant_bank_account_idx ON public.bookings USING btree (tenant_id, bank_account_id);


--
-- Name: bookings_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX bookings_tenant_idx ON public.bookings USING btree (tenant_id);


--
-- Name: closing_one_root; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX closing_one_root ON public.closing_records USING btree (tenant_id, year) WHERE (replaces_id IS NULL);


--
-- Name: closing_one_successor; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX closing_one_successor ON public.closing_records USING btree (tenant_id, replaces_id) WHERE (replaces_id IS NOT NULL);


--
-- Name: contact_addresses_contact_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contact_addresses_contact_idx ON public.contact_addresses USING btree (contact_id);


--
-- Name: contacts_display_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contacts_display_name_idx ON public.contacts USING btree (display_name);


--
-- Name: contacts_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX contacts_tenant_idx ON public.contacts USING btree (tenant_id);


--
-- Name: documents_tenant_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_tenant_created_idx ON public.documents USING btree (tenant_id, created_at);


--
-- Name: documents_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_tenant_idx ON public.documents USING btree (tenant_id);


--
-- Name: filing_events_history; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX filing_events_history ON public.filing_events USING btree (tenant_id, filing_id, created_at, id);


--
-- Name: filing_events_one_submission; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX filing_events_one_submission ON public.filing_events USING btree (tenant_id, filing_id) WHERE (type = 'submitted'::text);


--
-- Name: filing_events_one_terminal; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX filing_events_one_terminal ON public.filing_events USING btree (tenant_id, filing_id) WHERE (type = ANY (ARRAY['accepted'::text, 'rejected'::text]));


--
-- Name: filing_records_list; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX filing_records_list ON public.filing_records USING btree (tenant_id, created_at DESC, id DESC);


--
-- Name: filing_records_one_root; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX filing_records_one_root ON public.filing_records USING btree (tenant_id, kind, period) WHERE (replaces_id IS NULL);


--
-- Name: filing_records_one_successor; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX filing_records_one_successor ON public.filing_records USING btree (tenant_id, replaces_id) WHERE (replaces_id IS NOT NULL);


--
-- Name: invoice_attachments_document_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoice_attachments_document_idx ON public.invoice_attachments USING btree (tenant_id, document_id);


--
-- Name: invoice_items_invoice_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoice_items_invoice_idx ON public.invoice_items USING btree (invoice_id);


--
-- Name: invoice_payments_invoice_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoice_payments_invoice_idx ON public.invoice_payments USING btree (invoice_id);


--
-- Name: invoice_payments_one_bank_reference; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invoice_payments_one_bank_reference ON public.invoice_payments USING btree (tenant_id, booking_id) WHERE (booking_id IS NOT NULL);


--
-- Name: invoice_pending_tax_request_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invoice_pending_tax_request_unique ON public.invoices USING btree (tenant_id, lower((pending_tax ->> 'idempotency_key'::text))) WHERE (pending_tax IS NOT NULL);


--
-- Name: invoice_template_drafts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoice_template_drafts ON public.invoices USING btree (tenant_id, source_template_id, created_at, id);


--
-- Name: invoice_templates_tenant_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoice_templates_tenant_created ON public.invoice_templates USING btree (tenant_id, created_at, id);


--
-- Name: invoices_document_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoices_document_type_idx ON public.invoices USING btree (document_type);


--
-- Name: invoices_due_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoices_due_date_idx ON public.invoices USING btree (due_date);


--
-- Name: invoices_one_quote_conversion; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX invoices_one_quote_conversion ON public.invoices USING btree (tenant_id, source_quote_id) WHERE (source_quote_id IS NOT NULL);


--
-- Name: invoices_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoices_status_idx ON public.invoices USING btree (status);


--
-- Name: invoices_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX invoices_tenant_idx ON public.invoices USING btree (tenant_id);


--
-- Name: number_ranges_tenant_kind_year_letter_prefix_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX number_ranges_tenant_kind_year_letter_prefix_unique ON public.number_ranges USING btree (tenant_id, kind, COALESCE(year, 0), letter, prefix);


--
-- Name: reminders_invoice_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX reminders_invoice_idx ON public.reminders USING btree (invoice_id);


--
-- Name: session_user_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX session_user_id_idx ON public.session USING btree (user_id);


--
-- Name: user_email_lower_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_email_lower_unique ON public."user" USING btree (lower(email));


--
-- Name: user_tenant_id_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX user_tenant_id_unique ON public."user" USING btree (tenant_id, id);


--
-- Name: verification_identifier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX verification_identifier_idx ON public.verification USING btree (identifier);


--
-- Name: workflow_removals_archive; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workflow_removals_archive ON public.workflow_removals USING btree (tenant_id, entity_kind, archived_at, entity_id) WHERE (restored_at IS NULL);


--
-- Name: accounting_periods accounting_periods_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER accounting_periods_audit AFTER INSERT OR DELETE OR UPDATE ON public.accounting_periods FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('period');


--
-- Name: asset_depreciations asset_depreciations_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER asset_depreciations_audit AFTER INSERT ON public.asset_depreciations FOR EACH ROW EXECUTE FUNCTION public.asset_row_audit();


--
-- Name: asset_disposals asset_disposals_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER asset_disposals_audit AFTER INSERT ON public.asset_disposals FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('asset_disposal');


--
-- Name: assets assets_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER assets_audit AFTER INSERT OR UPDATE ON public.assets FOR EACH ROW EXECUTE FUNCTION public.asset_row_audit();


--
-- Name: audit_events audit_events_restore_observation; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_events_restore_observation BEFORE INSERT ON public.audit_events FOR EACH ROW EXECUTE FUNCTION public.journal_restore_audit_observation();


--
-- Name: bank_account_links bank_account_links_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bank_account_links_audit AFTER INSERT OR UPDATE ON public.bank_account_links FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('bank_account_links');


--
-- Name: bank_sources bank_sources_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bank_sources_audit AFTER INSERT OR UPDATE ON public.bank_sources FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('bank_sources');


--
-- Name: bank_sync_runs bank_sync_runs_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bank_sync_runs_audit AFTER INSERT OR UPDATE ON public.bank_sync_runs FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('bank_sync_runs');


--
-- Name: bank_transactions bank_transactions_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bank_transactions_audit AFTER INSERT OR UPDATE ON public.bank_transactions FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('bank_transactions');


--
-- Name: booking_capture_policies booking_capture_policy_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER booking_capture_policy_audit AFTER INSERT ON public.booking_capture_policies FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('booking_capture_policy');


--
-- Name: booking_documents booking_documents_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER booking_documents_audit AFTER INSERT OR DELETE OR UPDATE ON public.booking_documents FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('booking_document');


--
-- Name: booking_evidence booking_evidence_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER booking_evidence_audit AFTER INSERT ON public.booking_evidence FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('booking_evidence');


--
-- Name: booking_evidence booking_evidence_delete_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER booking_evidence_delete_audit AFTER DELETE ON public.booking_evidence FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('booking_evidence');


--
-- Name: bookings bookings_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER bookings_audit AFTER INSERT OR DELETE OR UPDATE ON public.bookings FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('booking');


--
-- Name: booking_capital_classifications capital_classification_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER capital_classification_audit AFTER INSERT ON public.booking_capital_classifications FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('capital_classification');


--
-- Name: closing_documents closing_documents_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER closing_documents_audit AFTER INSERT ON public.closing_documents FOR EACH ROW EXECUTE FUNCTION public.closing_insert_audit('closing_document');


--
-- Name: closing_events closing_events_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER closing_events_audit AFTER INSERT ON public.closing_events FOR EACH ROW EXECUTE FUNCTION public.closing_insert_audit('closing_event');


--
-- Name: closing_records closing_records_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER closing_records_audit AFTER INSERT ON public.closing_records FOR EACH ROW EXECUTE FUNCTION public.closing_insert_audit('closing');


--
-- Name: closing_sources closing_sources_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER closing_sources_audit AFTER INSERT ON public.closing_sources FOR EACH ROW EXECUTE FUNCTION public.closing_insert_audit('closing_source');


--
-- Name: filing_events filing_events_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER filing_events_audit AFTER INSERT ON public.filing_events FOR EACH ROW EXECUTE FUNCTION public.filing_insert_audit('filing_event');


--
-- Name: filing_records filing_records_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER filing_records_audit AFTER INSERT ON public.filing_records FOR EACH ROW EXECUTE FUNCTION public.filing_insert_audit('filing');


--
-- Name: filing_sources filing_sources_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER filing_sources_audit AFTER INSERT ON public.filing_sources FOR EACH ROW EXECUTE FUNCTION public.filing_insert_audit('filing_source');


--
-- Name: invoice_corrections invoice_corrections_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invoice_corrections_audit AFTER INSERT ON public.invoice_corrections FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('invoice_correction');


--
-- Name: invoice_refunds invoice_refunds_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER invoice_refunds_audit AFTER INSERT ON public.invoice_refunds FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('invoice_refund');


--
-- Name: bank_accounts masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.bank_accounts FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('bank_accounts');


--
-- Name: categories masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('categories');


--
-- Name: chart_of_accounts masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.chart_of_accounts FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('chart_of_accounts');


--
-- Name: company_details masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.company_details FOR EACH ROW EXECUTE FUNCTION public.masterdata_contact_child_audit();


--
-- Name: contact_addresses masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.contact_addresses FOR EACH ROW EXECUTE FUNCTION public.masterdata_contact_child_audit();


--
-- Name: contact_type_links masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.contact_type_links FOR EACH ROW EXECUTE FUNCTION public.masterdata_contact_child_audit();


--
-- Name: contacts masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('contacts');


--
-- Name: person_details masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.person_details FOR EACH ROW EXECUTE FUNCTION public.masterdata_contact_child_audit();


--
-- Name: person_roles masterdata_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER masterdata_audit AFTER INSERT OR DELETE OR UPDATE ON public.person_roles FOR EACH ROW EXECUTE FUNCTION public.masterdata_contact_child_audit();


--
-- Name: invoice_service_contracts monthly_contract_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER monthly_contract_audit AFTER INSERT ON public.invoice_service_contracts FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('monthly_service_contract');


--
-- Name: invoice_service_events monthly_event_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER monthly_event_audit AFTER INSERT ON public.invoice_service_events FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('monthly_service_event');


--
-- Name: number_ranges number_ranges_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER number_ranges_audit AFTER INSERT OR DELETE OR UPDATE ON public.number_ranges FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('number_range');


--
-- Name: invoice_pending_tax_attempts pending_tax_attempt_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER pending_tax_attempt_audit AFTER INSERT ON public.invoice_pending_tax_attempts FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('invoice_pending_tax_attempt');


--
-- Name: invoice_pending_tax_outcomes pending_tax_outcome_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER pending_tax_outcome_audit AFTER INSERT ON public.invoice_pending_tax_outcomes FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('invoice_pending_tax_outcome');


--
-- Name: invoice_tax_supplement_attempts tax_supplement_attempt_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER tax_supplement_attempt_audit AFTER INSERT ON public.invoice_tax_supplement_attempts FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('invoice_tax_supplement_attempt');


--
-- Name: invoice_tax_supplements tax_supplement_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER tax_supplement_audit AFTER INSERT ON public.invoice_tax_supplements FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('invoice_tax_supplement');


--
-- Name: invoice_tax_supplement_outcomes tax_supplement_outcome_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER tax_supplement_outcome_audit AFTER INSERT ON public.invoice_tax_supplement_outcomes FOR EACH ROW EXECUTE FUNCTION public.journal_row_audit('invoice_tax_supplement_outcome');


--
-- Name: workflow_removals workflow_removal_audit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER workflow_removal_audit AFTER INSERT OR UPDATE ON public.workflow_removals FOR EACH ROW EXECUTE FUNCTION public.va_workflow_removal_audit();


--
-- Name: account account_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.account
    ADD CONSTRAINT account_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: accounting_periods accounting_periods_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.accounting_periods
    ADD CONSTRAINT accounting_periods_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: api_tokens api_tokens_owner_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_owner_tenant_fk FOREIGN KEY (tenant_id, owner_user_id) REFERENCES public."user"(tenant_id, id) ON DELETE CASCADE;


--
-- Name: api_tokens api_tokens_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.api_tokens
    ADD CONSTRAINT api_tokens_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: articles articles_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.articles
    ADD CONSTRAINT articles_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: asset_depreciations asset_depreciations_tenant_asset_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_depreciations
    ADD CONSTRAINT asset_depreciations_tenant_asset_fk FOREIGN KEY (tenant_id, asset_id) REFERENCES public.assets(tenant_id, id);


--
-- Name: asset_depreciations asset_depreciations_tenant_booking_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_depreciations
    ADD CONSTRAINT asset_depreciations_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: asset_depreciations asset_depreciations_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_depreciations
    ADD CONSTRAINT asset_depreciations_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: asset_disposals asset_disposals_tenant_account_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_account_fk FOREIGN KEY (tenant_id, residual_coa_id) REFERENCES public.chart_of_accounts(tenant_id, id);


--
-- Name: asset_disposals asset_disposals_tenant_asset_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_asset_fk FOREIGN KEY (tenant_id, asset_id) REFERENCES public.assets(tenant_id, id);


--
-- Name: asset_disposals asset_disposals_tenant_depreciation_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_depreciation_fk FOREIGN KEY (tenant_id, depreciation_booking_id) REFERENCES public.bookings(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: asset_disposals asset_disposals_tenant_document_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_document_fk FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: asset_disposals asset_disposals_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: asset_disposals asset_disposals_tenant_invoice_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_invoice_fk FOREIGN KEY (tenant_id, sale_invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: asset_disposals asset_disposals_tenant_residual_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_residual_fk FOREIGN KEY (tenant_id, residual_booking_id) REFERENCES public.bookings(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: asset_disposals asset_disposals_tenant_revenue_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.asset_disposals
    ADD CONSTRAINT asset_disposals_tenant_revenue_fk FOREIGN KEY (tenant_id, sale_revenue_booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: assets assets_category_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_category_fk FOREIGN KEY (category_id) REFERENCES public.asset_categories(id);


--
-- Name: assets assets_tenant_booking_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: assets assets_tenant_depreciation_coa_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_depreciation_coa_fk FOREIGN KEY (tenant_id, depreciation_coa_id) REFERENCES public.chart_of_accounts(tenant_id, id);


--
-- Name: assets assets_tenant_fixed_coa_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_fixed_coa_fk FOREIGN KEY (tenant_id, fixed_asset_coa_id) REFERENCES public.chart_of_accounts(tenant_id, id);


--
-- Name: assets assets_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: assets assets_tenant_parent_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assets
    ADD CONSTRAINT assets_tenant_parent_fk FOREIGN KEY (tenant_id, parent_id) REFERENCES public.assets(tenant_id, id);


--
-- Name: audit_events audit_events_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_events
    ADD CONSTRAINT audit_events_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: bank_account_links bank_account_links_bank_account_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_bank_account_fk FOREIGN KEY (tenant_id, bank_account_id) REFERENCES public.bank_accounts(tenant_id, id);


--
-- Name: bank_account_links bank_account_links_connection_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_connection_fk FOREIGN KEY (tenant_id, connection_id) REFERENCES public.bank_connections(tenant_id, id);


--
-- Name: bank_account_links bank_account_links_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_account_links
    ADD CONSTRAINT bank_account_links_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: bank_accounts bank_accounts_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_accounts
    ADD CONSTRAINT bank_accounts_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: bank_connections bank_connections_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_connections
    ADD CONSTRAINT bank_connections_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: bank_sources bank_sources_account_link_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_account_link_fk FOREIGN KEY (tenant_id, account_link_id) REFERENCES public.bank_account_links(tenant_id, id);


--
-- Name: bank_sources bank_sources_document_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_document_fk FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: bank_sources bank_sources_run_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_run_fk FOREIGN KEY (tenant_id, run_id) REFERENCES public.bank_sync_runs(tenant_id, id);


--
-- Name: bank_sources bank_sources_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sources
    ADD CONSTRAINT bank_sources_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: bank_sync_runs bank_sync_runs_connection_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sync_runs
    ADD CONSTRAINT bank_sync_runs_connection_fk FOREIGN KEY (tenant_id, connection_id) REFERENCES public.bank_connections(tenant_id, id);


--
-- Name: bank_sync_runs bank_sync_runs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_sync_runs
    ADD CONSTRAINT bank_sync_runs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: bank_transactions bank_transactions_account_link_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_account_link_fk FOREIGN KEY (tenant_id, account_link_id, bank_account_id, account_identity) REFERENCES public.bank_account_links(tenant_id, id, bank_account_id, account_identity);


--
-- Name: bank_transactions bank_transactions_bank_account_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_bank_account_fk FOREIGN KEY (tenant_id, bank_account_id) REFERENCES public.bank_accounts(tenant_id, id);


--
-- Name: bank_transactions bank_transactions_booking_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: bank_transactions bank_transactions_run_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_run_fk FOREIGN KEY (tenant_id, run_id) REFERENCES public.bank_sync_runs(tenant_id, id);


--
-- Name: bank_transactions bank_transactions_source_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_source_fk FOREIGN KEY (tenant_id, run_id, account_link_id, source_id) REFERENCES public.bank_sources(tenant_id, run_id, account_link_id, id);


--
-- Name: bank_transactions bank_transactions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bank_transactions
    ADD CONSTRAINT bank_transactions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: booking_capital_classifications booking_capital_classificatio_tenant_id_booking_id_documen_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capital_classifications
    ADD CONSTRAINT booking_capital_classificatio_tenant_id_booking_id_documen_fkey FOREIGN KEY (tenant_id, booking_id, document_id, evidence_id) REFERENCES public.booking_evidence(tenant_id, booking_id, document_id, id);


--
-- Name: booking_capital_classifications booking_capital_classifications_tenant_id_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capital_classifications
    ADD CONSTRAINT booking_capital_classifications_tenant_id_booking_id_fkey FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: booking_capital_classifications booking_capital_classifications_tenant_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capital_classifications
    ADD CONSTRAINT booking_capital_classifications_tenant_id_document_id_fkey FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: booking_capital_classifications booking_capital_classifications_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capital_classifications
    ADD CONSTRAINT booking_capital_classifications_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: booking_capture_policies booking_capture_policies_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_capture_policies
    ADD CONSTRAINT booking_capture_policies_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: booking_documents booking_documents_booking_id_bookings_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_documents
    ADD CONSTRAINT booking_documents_booking_id_bookings_id_fk FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE CASCADE;


--
-- Name: booking_documents booking_documents_document_id_documents_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_documents
    ADD CONSTRAINT booking_documents_document_id_documents_id_fk FOREIGN KEY (document_id) REFERENCES public.documents(id) ON DELETE CASCADE;


--
-- Name: booking_documents booking_documents_tenant_booking_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_documents
    ADD CONSTRAINT booking_documents_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: booking_documents booking_documents_tenant_document_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_documents
    ADD CONSTRAINT booking_documents_tenant_document_fk FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: booking_documents booking_documents_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_documents
    ADD CONSTRAINT booking_documents_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: booking_evidence booking_evidence_tenant_id_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_evidence
    ADD CONSTRAINT booking_evidence_tenant_id_booking_id_fkey FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: booking_evidence booking_evidence_tenant_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_evidence
    ADD CONSTRAINT booking_evidence_tenant_id_document_id_fkey FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: booking_evidence booking_evidence_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.booking_evidence
    ADD CONSTRAINT booking_evidence_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: bookings bookings_category_id_categories_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_category_id_categories_id_fk FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE SET NULL;


--
-- Name: bookings bookings_coa_id_chart_of_accounts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_coa_id_chart_of_accounts_id_fk FOREIGN KEY (coa_id) REFERENCES public.chart_of_accounts(id);


--
-- Name: bookings bookings_counter_coa_id_chart_of_accounts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_counter_coa_id_chart_of_accounts_id_fk FOREIGN KEY (counter_coa_id) REFERENCES public.chart_of_accounts(id);


--
-- Name: bookings bookings_parent_booking_id_bookings_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_parent_booking_id_bookings_id_fk FOREIGN KEY (parent_booking_id) REFERENCES public.bookings(id) ON DELETE CASCADE;


--
-- Name: bookings bookings_reversal_of_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_reversal_of_fk FOREIGN KEY (reversal_of) REFERENCES public.bookings(id) ON DELETE SET NULL;


--
-- Name: bookings bookings_reversed_by_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_reversed_by_fk FOREIGN KEY (reversed_by) REFERENCES public.bookings(id) ON DELETE SET NULL;


--
-- Name: bookings bookings_tenant_bank_account_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_bank_account_fk FOREIGN KEY (tenant_id, bank_account_id) REFERENCES public.bank_accounts(tenant_id, id);


--
-- Name: bookings bookings_tenant_category_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_category_fk FOREIGN KEY (tenant_id, category_id) REFERENCES public.categories(tenant_id, id);


--
-- Name: bookings bookings_tenant_coa_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_coa_fk FOREIGN KEY (tenant_id, coa_id) REFERENCES public.chart_of_accounts(tenant_id, id);


--
-- Name: bookings bookings_tenant_contact_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id);


--
-- Name: bookings bookings_tenant_counter_coa_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_counter_coa_fk FOREIGN KEY (tenant_id, counter_coa_id) REFERENCES public.chart_of_accounts(tenant_id, id);


--
-- Name: bookings bookings_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: bookings bookings_tenant_invoice_correction_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_invoice_correction_fk FOREIGN KEY (tenant_id, invoice_correction_id) REFERENCES public.invoice_corrections(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: bookings bookings_tenant_invoice_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: bookings bookings_tenant_invoice_payment_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_invoice_payment_fk FOREIGN KEY (tenant_id, invoice_payment_id) REFERENCES public.invoice_payments(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: bookings bookings_tenant_invoice_refund_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_invoice_refund_fk FOREIGN KEY (tenant_id, invoice_refund_id) REFERENCES public.invoice_refunds(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: bookings bookings_tenant_parent_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_parent_fk FOREIGN KEY (tenant_id, parent_booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: bookings bookings_tenant_reversal_of_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_reversal_of_fk FOREIGN KEY (tenant_id, reversal_of) REFERENCES public.bookings(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: bookings bookings_tenant_reversed_by_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_reversed_by_fk FOREIGN KEY (tenant_id, reversed_by) REFERENCES public.bookings(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: bookings bookings_tenant_tax_source_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_tenant_tax_source_fk FOREIGN KEY (tenant_id, tax_source_booking_id) REFERENCES public.bookings(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: categories categories_parent_id_categories_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_parent_id_categories_id_fk FOREIGN KEY (parent_id) REFERENCES public.categories(id) ON DELETE SET NULL;


--
-- Name: categories categories_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: categories categories_tenant_parent_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_tenant_parent_fk FOREIGN KEY (tenant_id, parent_id) REFERENCES public.categories(tenant_id, id);


--
-- Name: chart_of_accounts chart_of_accounts_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chart_of_accounts
    ADD CONSTRAINT chart_of_accounts_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: closing_documents closing_documents_tenant_id_closing_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_documents
    ADD CONSTRAINT closing_documents_tenant_id_closing_id_fkey FOREIGN KEY (tenant_id, closing_id) REFERENCES public.closing_records(tenant_id, id);


--
-- Name: closing_documents closing_documents_tenant_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_documents
    ADD CONSTRAINT closing_documents_tenant_id_document_id_fkey FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: closing_events closing_events_tenant_id_closing_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_events
    ADD CONSTRAINT closing_events_tenant_id_closing_id_document_id_fkey FOREIGN KEY (tenant_id, closing_id, document_id) REFERENCES public.closing_documents(tenant_id, closing_id, document_id);


--
-- Name: closing_events closing_events_tenant_id_closing_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_events
    ADD CONSTRAINT closing_events_tenant_id_closing_id_fkey FOREIGN KEY (tenant_id, closing_id) REFERENCES public.closing_records(tenant_id, id);


--
-- Name: closing_records closing_records_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_records
    ADD CONSTRAINT closing_records_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: closing_records closing_records_tenant_id_replaces_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_records
    ADD CONSTRAINT closing_records_tenant_id_replaces_id_fkey FOREIGN KEY (tenant_id, replaces_id) REFERENCES public.closing_records(tenant_id, id);


--
-- Name: closing_sources closing_sources_tenant_id_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_sources
    ADD CONSTRAINT closing_sources_tenant_id_booking_id_fkey FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: closing_sources closing_sources_tenant_id_closing_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.closing_sources
    ADD CONSTRAINT closing_sources_tenant_id_closing_id_fkey FOREIGN KEY (tenant_id, closing_id) REFERENCES public.closing_records(tenant_id, id);


--
-- Name: company_details company_details_contact_id_contacts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_details
    ADD CONSTRAINT company_details_contact_id_contacts_id_fk FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: company_details company_details_masterdata_tenant_contact_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_details
    ADD CONSTRAINT company_details_masterdata_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id) ON DELETE CASCADE;


--
-- Name: company_details company_details_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.company_details
    ADD CONSTRAINT company_details_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: contact_addresses contact_addresses_contact_id_contacts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_addresses
    ADD CONSTRAINT contact_addresses_contact_id_contacts_id_fk FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: contact_addresses contact_addresses_masterdata_tenant_contact_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_addresses
    ADD CONSTRAINT contact_addresses_masterdata_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id) ON DELETE CASCADE;


--
-- Name: contact_addresses contact_addresses_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_addresses
    ADD CONSTRAINT contact_addresses_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: contact_type_links contact_type_links_contact_id_contacts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_type_links
    ADD CONSTRAINT contact_type_links_contact_id_contacts_id_fk FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: contact_type_links contact_type_links_masterdata_tenant_contact_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_type_links
    ADD CONSTRAINT contact_type_links_masterdata_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id) ON DELETE CASCADE;


--
-- Name: contact_type_links contact_type_links_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_type_links
    ADD CONSTRAINT contact_type_links_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: contacts contacts_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: documents documents_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: filing_events filing_events_tenant_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_events
    ADD CONSTRAINT filing_events_tenant_id_document_id_fkey FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: filing_events filing_events_tenant_id_filing_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_events
    ADD CONSTRAINT filing_events_tenant_id_filing_id_fkey FOREIGN KEY (tenant_id, filing_id) REFERENCES public.filing_records(tenant_id, id);


--
-- Name: filing_records filing_records_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_records
    ADD CONSTRAINT filing_records_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: filing_records filing_records_tenant_id_replaces_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_records
    ADD CONSTRAINT filing_records_tenant_id_replaces_id_fkey FOREIGN KEY (tenant_id, replaces_id) REFERENCES public.filing_records(tenant_id, id);


--
-- Name: filing_sources filing_sources_tenant_id_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_sources
    ADD CONSTRAINT filing_sources_tenant_id_booking_id_fkey FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: filing_sources filing_sources_tenant_id_filing_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.filing_sources
    ADD CONSTRAINT filing_sources_tenant_id_filing_id_fkey FOREIGN KEY (tenant_id, filing_id) REFERENCES public.filing_records(tenant_id, id);


--
-- Name: invoice_attachments invoice_attachments_tenant_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_attachments
    ADD CONSTRAINT invoice_attachments_tenant_id_document_id_fkey FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: invoice_attachments invoice_attachments_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_attachments
    ADD CONSTRAINT invoice_attachments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_attachments invoice_attachments_tenant_id_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_attachments
    ADD CONSTRAINT invoice_attachments_tenant_id_invoice_id_fkey FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_corrections invoice_corrections_evidence_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_evidence_fk FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: invoice_corrections invoice_corrections_original_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_original_fk FOREIGN KEY (tenant_id, original_invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_corrections invoice_corrections_pending_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_pending_fk FOREIGN KEY (tenant_id, vat_pending_account_id) REFERENCES public.chart_of_accounts(tenant_id, id);


--
-- Name: invoice_corrections invoice_corrections_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_corrections
    ADD CONSTRAINT invoice_corrections_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_items invoice_items_invoice_id_invoices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT invoice_items_invoice_id_invoices_id_fk FOREIGN KEY (invoice_id) REFERENCES public.invoices(id) ON DELETE CASCADE;


--
-- Name: invoice_items invoice_items_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT invoice_items_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: invoice_items invoice_items_tenant_invoice_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_items
    ADD CONSTRAINT invoice_items_tenant_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_payments invoice_payments_invoice_id_invoices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_payments
    ADD CONSTRAINT invoice_payments_invoice_id_invoices_id_fk FOREIGN KEY (invoice_id) REFERENCES public.invoices(id) ON DELETE CASCADE;


--
-- Name: invoice_payments invoice_payments_tenant_booking_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_payments
    ADD CONSTRAINT invoice_payments_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: invoice_payments invoice_payments_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_payments
    ADD CONSTRAINT invoice_payments_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: invoice_payments invoice_payments_tenant_invoice_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_payments
    ADD CONSTRAINT invoice_payments_tenant_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_pending_tax_attempts invoice_pending_tax_attempts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_attempts
    ADD CONSTRAINT invoice_pending_tax_attempts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_pending_tax_attempts invoice_pending_tax_attempts_tenant_id_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_attempts
    ADD CONSTRAINT invoice_pending_tax_attempts_tenant_id_invoice_id_fkey FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_pending_tax_outcomes invoice_pending_tax_outcomes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_outcomes
    ADD CONSTRAINT invoice_pending_tax_outcomes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_pending_tax_outcomes invoice_pending_tax_outcomes_tenant_id_invoice_id_attempt__fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_pending_tax_outcomes
    ADD CONSTRAINT invoice_pending_tax_outcomes_tenant_id_invoice_id_attempt__fkey FOREIGN KEY (tenant_id, invoice_id, attempt_id) REFERENCES public.invoice_pending_tax_attempts(tenant_id, invoice_id, id);


--
-- Name: invoice_refunds invoice_refunds_bank_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_bank_fk FOREIGN KEY (tenant_id, bank_account_id) REFERENCES public.bank_accounts(tenant_id, id);


--
-- Name: invoice_refunds invoice_refunds_coa_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_coa_fk FOREIGN KEY (tenant_id, bank_coa_id) REFERENCES public.chart_of_accounts(tenant_id, id);


--
-- Name: invoice_refunds invoice_refunds_correction_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_correction_fk FOREIGN KEY (tenant_id, correction_id) REFERENCES public.invoice_corrections(tenant_id, id);


--
-- Name: invoice_refunds invoice_refunds_document_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_document_fk FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: invoice_refunds invoice_refunds_invoice_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_refunds invoice_refunds_payment_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_payment_fk FOREIGN KEY (tenant_id, source_payment_id) REFERENCES public.invoice_payments(tenant_id, id);


--
-- Name: invoice_refunds invoice_refunds_source_booking_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_source_booking_fk FOREIGN KEY (tenant_id, source_booking_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: invoice_refunds invoice_refunds_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_refunds
    ADD CONSTRAINT invoice_refunds_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_required_field_requests invoice_required_field_requests_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_required_field_requests
    ADD CONSTRAINT invoice_required_field_requests_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_required_field_requests invoice_required_field_requests_tenant_id_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_required_field_requests
    ADD CONSTRAINT invoice_required_field_requests_tenant_id_invoice_id_fkey FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoices invoice_required_seller_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoice_required_seller_tenant_fk FOREIGN KEY (tenant_id, seller_contact_id) REFERENCES public.contacts(tenant_id, id);


--
-- Name: invoice_service_contracts invoice_service_contracts_tenant_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_contracts
    ADD CONSTRAINT invoice_service_contracts_tenant_id_document_id_fkey FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: invoice_service_contracts invoice_service_contracts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_contracts
    ADD CONSTRAINT invoice_service_contracts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_service_contracts invoice_service_contracts_tenant_id_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_contracts
    ADD CONSTRAINT invoice_service_contracts_tenant_id_invoice_id_fkey FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_document_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_document_id_fkey FOREIGN KEY (tenant_id, document_id) REFERENCES public.documents(tenant_id, id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_invoice_id_fkey FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoice_service_contracts(tenant_id, invoice_id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_invoice_payment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_invoice_payment_id_fkey FOREIGN KEY (tenant_id, invoice_payment_id) REFERENCES public.invoice_payments(tenant_id, id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_previous_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_previous_event_id_fkey FOREIGN KEY (tenant_id, previous_event_id) REFERENCES public.invoice_service_events(tenant_id, id);


--
-- Name: invoice_service_events invoice_service_events_tenant_id_source_bank_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_service_events
    ADD CONSTRAINT invoice_service_events_tenant_id_source_bank_id_fkey FOREIGN KEY (tenant_id, source_bank_id) REFERENCES public.bookings(tenant_id, id);


--
-- Name: invoices invoice_source_template_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoice_source_template_tenant_fk FOREIGN KEY (tenant_id, source_template_id) REFERENCES public.invoice_templates(tenant_id, id);


--
-- Name: invoice_tax_supplement_attempts invoice_tax_supplement_attemp_tenant_id_invoice_id_supplem_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_attempts
    ADD CONSTRAINT invoice_tax_supplement_attemp_tenant_id_invoice_id_supplem_fkey FOREIGN KEY (tenant_id, invoice_id, supplement_id) REFERENCES public.invoice_tax_supplements(tenant_id, invoice_id, id);


--
-- Name: invoice_tax_supplement_attempts invoice_tax_supplement_attempts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_attempts
    ADD CONSTRAINT invoice_tax_supplement_attempts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_tax_supplement_outcomes invoice_tax_supplement_outcom_tenant_id_invoice_id_supplem_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_outcomes
    ADD CONSTRAINT invoice_tax_supplement_outcom_tenant_id_invoice_id_supplem_fkey FOREIGN KEY (tenant_id, invoice_id, supplement_id, attempt_id) REFERENCES public.invoice_tax_supplement_attempts(tenant_id, invoice_id, supplement_id, id);


--
-- Name: invoice_tax_supplement_outcomes invoice_tax_supplement_outcomes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplement_outcomes
    ADD CONSTRAINT invoice_tax_supplement_outcomes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_tax_supplements invoice_tax_supplements_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplements
    ADD CONSTRAINT invoice_tax_supplements_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoice_tax_supplements invoice_tax_supplements_tenant_id_invoice_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_tax_supplements
    ADD CONSTRAINT invoice_tax_supplements_tenant_id_invoice_id_fkey FOREIGN KEY (tenant_id, invoice_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: invoice_templates invoice_templates_tenant_id_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_templates
    ADD CONSTRAINT invoice_templates_tenant_id_contact_id_fkey FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id);


--
-- Name: invoice_templates invoice_templates_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoice_templates
    ADD CONSTRAINT invoice_templates_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- Name: invoices invoices_contact_id_contacts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_contact_id_contacts_id_fk FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: invoices invoices_source_quote_id_invoices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_source_quote_id_invoices_id_fk FOREIGN KEY (source_quote_id) REFERENCES public.invoices(id) ON DELETE SET NULL;


--
-- Name: invoices invoices_tenant_contact_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id);


--
-- Name: invoices invoices_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: invoices invoices_tenant_quote_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.invoices
    ADD CONSTRAINT invoices_tenant_quote_fk FOREIGN KEY (tenant_id, source_quote_id) REFERENCES public.invoices(tenant_id, id);


--
-- Name: bookings monthly_service_event_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT monthly_service_event_fk FOREIGN KEY (tenant_id, monthly_service_event_id) REFERENCES public.invoice_service_events(tenant_id, id) DEFERRABLE INITIALLY DEFERRED;


--
-- Name: number_ranges number_ranges_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.number_ranges
    ADD CONSTRAINT number_ranges_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: person_details person_details_contact_id_contacts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_details
    ADD CONSTRAINT person_details_contact_id_contacts_id_fk FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: person_details person_details_masterdata_tenant_contact_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_details
    ADD CONSTRAINT person_details_masterdata_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id) ON DELETE CASCADE;


--
-- Name: person_details person_details_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_details
    ADD CONSTRAINT person_details_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: person_roles person_roles_contact_id_contacts_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_roles
    ADD CONSTRAINT person_roles_contact_id_contacts_id_fk FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: person_roles person_roles_masterdata_tenant_contact_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_roles
    ADD CONSTRAINT person_roles_masterdata_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES public.contacts(tenant_id, id) ON DELETE CASCADE;


--
-- Name: person_roles person_roles_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.person_roles
    ADD CONSTRAINT person_roles_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: reminders reminders_invoice_id_invoices_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reminders
    ADD CONSTRAINT reminders_invoice_id_invoices_id_fk FOREIGN KEY (invoice_id) REFERENCES public.invoices(id) ON DELETE CASCADE;


--
-- Name: reminders reminders_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reminders
    ADD CONSTRAINT reminders_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: session session_user_id_user_id_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.session
    ADD CONSTRAINT session_user_id_user_id_fk FOREIGN KEY (user_id) REFERENCES public."user"(id) ON DELETE CASCADE;


--
-- Name: tenant_settings tenant_settings_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_settings
    ADD CONSTRAINT tenant_settings_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: user user_tenant_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT user_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT;


--
-- Name: workflow_removals workflow_removals_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workflow_removals
    ADD CONSTRAINT workflow_removals_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id);


--
-- PostgreSQL database dump complete
--



-- Restore normal name resolution and routine validation for later migrations.
SET LOCAL search_path TO DEFAULT;
SET LOCAL check_function_bodies TO DEFAULT;
