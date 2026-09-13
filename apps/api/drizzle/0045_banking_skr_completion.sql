-- Complete an initially unassigned FinTS bank account without replacing its
-- identity. 0024 remains unchanged: only its bank-account UPDATE branch gains
-- an exception for identity-only links, active OR disconnected, before use.
-- No row rewrite, trigger suppression, restore bypass or new runtime grant.
CREATE OR REPLACE FUNCTION masterdata_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t uuid; referenced boolean; semantic_change boolean; ref record; present boolean;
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

      -- Only the SKR value may change. Do not normalize whitespace, change
      -- IBAN/cash/display fields at the same time, or reset/remap a used SKR.
      -- Match FinTS mapping validation: an exact 4..8 digit own SKR04 number.
      IF referenced AND TG_OP='UPDATE' THEN
        IF COALESCE(OLD.skr_account,'')='' AND NEW.skr_account ~ '^[0-9]{4,8}$'
          AND OLD.is_cash IS FALSE
          AND (to_jsonb(NEW)-'skr_account') IS NOT DISTINCT FROM (to_jsonb(OLD)-'skr_account')
          AND EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=t AND framework='04' AND number=NEW.skr_account)
          AND EXISTS(SELECT 1 FROM bank_account_links WHERE tenant_id=t AND bank_account_id=OLD.id)
          AND NOT masterdata_bank_number_used(t,NEW.skr_account)
          AND NOT (COALESCE(OLD.iban,'')<>'' AND EXISTS(SELECT 1 FROM bookings WHERE tenant_id=t AND foreign_iban=OLD.iban))
        THEN
          -- Source-only previews are financial history too, even without a
          -- bank_transaction/booking yet. Disconnect never clears this test.
          referenced := EXISTS(SELECT 1 FROM bank_sources s JOIN bank_account_links l
            ON l.tenant_id=s.tenant_id AND l.id=s.account_link_id
            WHERE l.tenant_id=t AND l.bank_account_id=OLD.id);

          -- Deleted/retargeted drafts and prior nonblank bank mappings remain
          -- in immutable audit snapshots. They are not an unused identity.
          referenced := referenced OR EXISTS(
            SELECT 1 FROM audit_events e
              CROSS JOIN LATERAL (VALUES(e.before),(e.after)) AS snapshots(value)
            WHERE e.tenant_id=t AND (
              (e.entity='bank_accounts' AND e.entity_id=OLD.id AND COALESCE(value->>'skr_account','')<>'')
              OR (e.entity<>'bank_account_links' AND value->>'bank_account_id'=OLD.id::text)
              OR (e.entity='booking' AND (
                (COALESCE(OLD.iban,'')<>'' AND value->>'foreign_iban'=OLD.iban)
                OR EXISTS(SELECT 1 FROM chart_of_accounts c WHERE c.tenant_id=t AND c.number=NEW.skr_account
                  AND c.id::text IN (value->>'coa_id',value->>'counter_coa_id'))))));

          -- Keep the original catalog-based protection for EVERY other FK,
          -- including legacy single-ID and foreign-schema relations. Exempt
          -- only the real link table's bank_account_id, not its name elsewhere.
          IF NOT referenced THEN
            FOR ref IN
              SELECT n.nspname, c.relname, child.attname
              FROM pg_constraint f JOIN pg_class c ON c.oid=f.conrelid
                JOIN pg_namespace n ON n.oid=c.relnamespace
                CROSS JOIN LATERAL unnest(f.conkey,f.confkey) AS keys(child_num,parent_num)
                JOIN pg_attribute child ON child.attrelid=f.conrelid AND child.attnum=keys.child_num
                JOIN pg_attribute parent ON parent.attrelid=f.confrelid AND parent.attnum=keys.parent_num
              WHERE f.contype='f' AND f.confrelid=TG_RELID AND parent.attname='id'
                AND NOT (f.conrelid='bank_account_links'::regclass AND child.attname='bank_account_id')
            LOOP
              EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I WHERE %I=$1)',ref.nspname,ref.relname,ref.attname)
                INTO present USING OLD.id;
              IF present THEN referenced := true; EXIT; END IF;
            END LOOP;
          END IF;
        END IF;
      END IF;
      IF referenced THEN RAISE EXCEPTION 'masterdata_semantics_referenced' USING ERRCODE='23514'; END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

-- CREATE OR REPLACE retains the function identity/ACL and existing triggers.
-- Restore the fixed schema lookup explicitly, as in 0024. No helper functions
-- were added, so scripts/db-privileges.ts needs no expanded EXECUTE allowlist.
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION masterdata_write_guard() SET search_path TO %I, pg_catalog, pg_temp',current_schema());
END $$;
