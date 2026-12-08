-- Additive: tax_context.reason (free text, like legal_basis) for the
-- non-taxable-outside-exchange subcase other-non-exchange. Every previously
-- valid context stays valid; CREATE OR REPLACE keeps the migration idempotent.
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
