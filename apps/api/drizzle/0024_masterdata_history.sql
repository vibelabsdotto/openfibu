-- Preserve the semantic identity read by current journal reports. An already
-- referenced identity is not an effective-dated mapping: use a new prospective
-- ID instead. Display changes remain possible and are recorded below.
CREATE FUNCTION masterdata_referenced(target regclass, target_id uuid) RETURNS boolean LANGUAGE plpgsql VOLATILE AS $$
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
$$;

CREATE FUNCTION masterdata_bank_number_used(t uuid, account_number text) RETURNS boolean LANGUAGE sql VOLATILE AS $$
  SELECT COALESCE($2,'')<>'' AND EXISTS (
    SELECT 1 FROM bookings b JOIN chart_of_accounts c
      ON c.tenant_id=b.tenant_id AND c.id IN (b.coa_id,b.counter_coa_id)
    WHERE b.tenant_id=$1 AND c.number=$2)
$$;

CREATE FUNCTION masterdata_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t uuid; referenced boolean; semantic_change boolean;
BEGIN
  t := CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
  PERFORM journal_lock_tenant(t);
  IF TG_OP='UPDATE' AND (NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id) THEN
    RAISE EXCEPTION 'masterdata_identity_immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN
    IF masterdata_referenced(TG_RELID,OLD.id) THEN
      RAISE EXCEPTION 'masterdata_referenced' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_TABLE_NAME='chart_of_accounts' THEN
    IF TG_OP='UPDATE' AND ROW(NEW.framework,NEW.number) IS DISTINCT FROM ROW(OLD.framework,OLD.number) THEN
      IF masterdata_referenced(TG_RELID,OLD.id) OR EXISTS(
        SELECT 1 FROM bank_accounts WHERE tenant_id=t AND skr_account IN (OLD.number,NEW.number)) THEN
        RAISE EXCEPTION 'masterdata_semantics_referenced' USING ERRCODE='23514';
      END IF;
    END IF;
    IF TG_OP='DELETE' AND EXISTS(SELECT 1 FROM bank_accounts WHERE tenant_id=t AND skr_account=OLD.number) THEN
      RAISE EXCEPTION 'masterdata_referenced' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='categories' THEN
    IF TG_OP<>'DELETE' THEN
      IF NEW.kind IS NULL OR NEW.kind NOT IN ('business','private') THEN
        RAISE EXCEPTION 'masterdata_category_kind_invalid' USING ERRCODE='23514';
      END IF;
      IF EXISTS(WITH RECURSIVE ancestors AS (
          SELECT id,parent_id FROM categories WHERE tenant_id=t AND id=NEW.parent_id
          UNION SELECT c.id,c.parent_id FROM categories c JOIN ancestors a ON a.parent_id=c.id WHERE c.tenant_id=t
        ) SELECT 1 FROM ancestors WHERE id=NEW.id) OR NEW.parent_id=NEW.id THEN
        RAISE EXCEPTION 'masterdata_category_cycle' USING ERRCODE='23514';
      END IF;
    END IF;
    IF TG_OP='UPDATE' AND ROW(NEW.kind,NEW.parent_id) IS DISTINCT FROM ROW(OLD.kind,OLD.parent_id) THEN
      IF EXISTS(WITH RECURSIVE descendants AS (
          SELECT id FROM categories WHERE tenant_id=t AND id=OLD.id
          UNION SELECT c.id FROM categories c JOIN descendants d ON c.parent_id=d.id WHERE c.tenant_id=t
        ) SELECT 1 FROM bookings b JOIN descendants d ON d.id=b.category_id WHERE b.tenant_id=t) THEN
        RAISE EXCEPTION 'masterdata_semantics_referenced' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME='bank_accounts' THEN
    IF TG_OP='DELETE' AND OLD.is_cash THEN
      RAISE EXCEPTION 'masterdata_cash_delete_forbidden' USING ERRCODE='23514';
    END IF;
    semantic_change := CASE WHEN TG_OP='UPDATE' THEN
      ROW(NEW.skr_account,NEW.is_cash,NEW.iban) IS DISTINCT FROM ROW(OLD.skr_account,OLD.is_cash,OLD.iban)
      ELSE true END;
    IF semantic_change THEN
      -- INSERT and the new mapping matter too: adding a bank alias for an
      -- already posted inventory/receivable account would rewrite old EÜR.
      referenced := CASE WHEN TG_OP='INSERT' THEN false ELSE
        masterdata_referenced(TG_RELID,OLD.id) OR masterdata_bank_number_used(t,OLD.skr_account)
        OR (COALESCE(OLD.iban,'')<>'' AND EXISTS(SELECT 1 FROM bookings WHERE tenant_id=t AND foreign_iban=OLD.iban)) END;
      IF TG_OP<>'DELETE' THEN
        referenced := referenced OR masterdata_bank_number_used(t,NEW.skr_account);
      END IF;
      IF referenced THEN RAISE EXCEPTION 'masterdata_semantics_referenced' USING ERRCODE='23514'; END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- Contacts have child rows without an id column. Their audit entity_id is the
-- owning contact; full snapshots retain address IDs and type/role identities.
CREATE FUNCTION masterdata_contact_child_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(CASE WHEN TG_OP='DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END);
  IF TG_OP='UPDATE' AND (NEW.tenant_id<>OLD.tenant_id OR NEW.contact_id<>OLD.contact_id
    OR (to_jsonb(NEW)->>'id') IS DISTINCT FROM (to_jsonb(OLD)->>'id')) THEN
    RAISE EXCEPTION 'masterdata_identity_immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION masterdata_contact_child_audit() RETURNS trigger LANGUAGE plpgsql AS $$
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

ALTER TABLE categories ADD CONSTRAINT categories_tenant_parent_fk
  FOREIGN KEY(tenant_id,parent_id) REFERENCES categories(tenant_id,id);
DO $$
DECLARE tab text; routine record;
BEGIN
  IF EXISTS(WITH RECURSIVE walk AS (
      SELECT tenant_id,id,parent_id,ARRAY[id] AS path,false AS cycle FROM categories
      UNION ALL SELECT w.tenant_id,c.id,c.parent_id,w.path||c.id,c.id=ANY(w.path)
        FROM walk w JOIN categories c ON c.id=w.parent_id AND c.tenant_id=w.tenant_id WHERE NOT w.cycle
    ) SELECT 1 FROM walk WHERE cycle) THEN
    RAISE EXCEPTION 'masterdata_existing_category_cycle_requires_review' USING ERRCODE='23514';
  END IF;
  FOREACH tab IN ARRAY ARRAY['chart_of_accounts','categories','bank_accounts','contacts'] LOOP
    EXECUTE format('CREATE TRIGGER aaa_masterdata_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION masterdata_write_guard()',tab);
    EXECUTE format('CREATE TRIGGER masterdata_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION journal_row_audit(%L)',tab,tab);
  END LOOP;
  FOREACH tab IN ARRAY ARRAY['contact_addresses','company_details','person_details','contact_type_links','person_roles'] LOOP
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY(tenant_id,contact_id) REFERENCES contacts(tenant_id,id) ON DELETE CASCADE',tab,tab||'_masterdata_tenant_contact_fk');
    EXECUTE format('CREATE TRIGGER aaa_masterdata_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION masterdata_contact_child_guard()',tab);
    EXECUTE format('CREATE TRIGGER masterdata_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION masterdata_contact_child_audit()',tab);
  END LOOP;
  FOREACH tab IN ARRAY ARRAY['chart_of_accounts','categories','bank_accounts','contacts','contact_addresses','company_details','person_details','contact_type_links','person_roles'] LOOP
    EXECUTE format('CREATE TRIGGER masterdata_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation()',tab);
    -- Baseline is an observation now, never a fabricated historical creation.
    EXECUTE format('INSERT INTO audit_events(id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after)
      SELECT gen_random_uuid(),tenant_id,clock_timestamp(),current_user,%L,%L,
        COALESCE(to_jsonb(r)->>''contact_id'',to_jsonb(r)->>''id'')::uuid,
        ''Masterdata baseline at migration 0024; earlier changes unavailable'',NULL,to_jsonb(r) FROM %I r',tab||'.db.baseline',tab,tab);
  END LOOP;
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND p.proname LIKE 'masterdata\_%' ESCAPE '\' LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema());
  END LOOP;
END;
$$;
CREATE INDEX audit_masterdata_history_idx ON audit_events(tenant_id,entity_id,occurred_at,id)
  WHERE entity IN ('chart_of_accounts','categories','bank_accounts','contacts','contact_addresses','company_details','person_details','contact_type_links','person_roles');
