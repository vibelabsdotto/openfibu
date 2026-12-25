-- Der abziehbare Vorsteueranteil wird auf ganze Cent gerundet, gleichlautend mit
-- deductibleTaxAmount in apps/api/src/common/tax-cases.ts. Die Angabe
-- tax_context.deduction_rounding='cent' setzt die API an neuen und geaenderten
-- Entwuerfen mit Teilabzug. Buchungen ohne diese Angabe behalten ihren bisherigen
-- Anteil, ihre gespeicherten Steuerkomponenten bleiben gueltig.
-- Konvergent: volle Zielkoerper, unabhaengig vom vorgefundenen Stand.
CREATE OR REPLACE FUNCTION public.booking_tax_context_valid(ctx jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE item record; component jsonb; value text; valid boolean;
BEGIN
  IF jsonb_typeof(ctx) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
  FOR item IN SELECT * FROM jsonb_each(ctx) LOOP
    value:=item.value #>> '{}'; valid:=false;
    IF item.key IN ('supplier_country','customer_country','origin_country','destination_country','tax_country') THEN
      valid:=jsonb_typeof(item.value)='string' AND value=ANY(ARRAY['AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ','BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS','BT','BV','BW','BY','BZ','CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW','CX','CY','CZ','DE','DJ','DK','DM','DO','DZ','EC','EE','EG','EH','ER','ES','ET','FI','FJ','FK','FM','FO','FR','GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT','GU','GW','GY','HK','HM','HN','HR','HT','HU','ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT','JE','JM','JO','JP','KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ','LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY','MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS','MT','MU','MV','MW','MX','MY','MZ','NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ','OM','PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY','QA','RE','RO','RS','RU','RW','SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS','ST','SV','SX','SY','SZ','TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ','UA','UG','UM','US','UY','UZ','VA','VC','VE','VG','VI','VN','VU','WF','WS','YE','YT','ZA','ZM','ZW']);
    ELSIF item.key='vat_id' THEN
      valid:=jsonb_typeof(item.value)='string' AND value ~ '^[A-Z]{2}[A-Z0-9]{2,12}$';
    ELSIF item.key IN ('legal_basis','reason','valuation_basis','calculation_basis','adjustment_reason','reference_object_id','customs_document_id','vehicle_id','tax_profile_id') THEN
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
    ELSIF item.key='deduction_rounding' THEN valid:=value='cent';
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_tax_component_plan(b bookings)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
DECLARE debit chart_of_accounts%ROWTYPE; credit chart_of_accounts%ROWTYPE; leg record;
  debit_id uuid; credit_id uuid; tax numeric; deductible numeric; expected numeric; from_gross numeric; from_gross_once numeric;
  rc boolean; digits integer; issue text; message text; components jsonb:='[]'::jsonb;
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
    from_gross:=b.amount::numeric+b.tax_amount::numeric;
    from_gross_once:=round(from_gross*b.tax_rate/(100+b.tax_rate)/100)*100;
    from_gross:=round((from_gross-round(from_gross*100/(100+b.tax_rate)))/100)*100;
    IF b.tax_amount::numeric<>expected AND b.tax_amount::numeric<>round(expected/100)*100
      AND (rc OR b.tax_amount::numeric NOT IN (from_gross,from_gross_once)) THEN
      issue:='tax_amount_inconsistent'; message:='Der gesamte Steuerbetrag entspricht nicht der Nettoquelle und ihrem Satz.';
    END IF;
  END IF;
  IF issue IS NOT NULL THEN
    RETURN jsonb_build_object('components','[]'::jsonb,'blocking_issues',jsonb_build_array(jsonb_build_object('code',issue,'message',message)));
  END IF;
  tax:=b.tax_amount::numeric;
  digits:=CASE WHEN b.tax_context->>'deduction_rounding'='cent' THEN -2 ELSE 0 END;
  deductible:=CASE b.input_tax_deduction WHEN 'deductible' THEN round(tax*COALESCE(b.input_tax_deduction_percent,100)/100,digits)
    WHEN 'to-apportion' THEN round(tax*b.input_tax_deduction_percent/100,digits) ELSE 0 END;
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
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.booking_acquisition_cost(b bookings)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
  SELECT CASE WHEN b.posting_kind='manual' AND b.tax_source_booking_id IS NULL
    AND b.tax_category IN ('domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service')
    AND booking_tax_components_valid(b)
    THEN b.amount::numeric+b.tax_amount::numeric-CASE b.input_tax_deduction
      WHEN 'deductible' THEN round(b.tax_amount::numeric*COALESCE(b.input_tax_deduction_percent,100)/100,CASE WHEN b.tax_context->>'deduction_rounding'='cent' THEN -2 ELSE 0 END)
      WHEN 'to-apportion' THEN round(b.tax_amount::numeric*b.input_tax_deduction_percent/100,CASE WHEN b.tax_context->>'deduction_rounding'='cent' THEN -2 ELSE 0 END)
      ELSE 0 END ELSE NULL END
$function$;
