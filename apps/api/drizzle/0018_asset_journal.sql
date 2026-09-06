-- Integrate the existing asset writer with the journal. Do not rewrite 0012
-- or 0013, or infer historical account mappings, plans or booking links.
-- NULL plan_snapshot / booking_id means unreviewed history, not zero AfA.
ALTER TABLE assets ADD COLUMN declining_rate_pct numeric;
ALTER TABLE assets ADD COLUMN fixed_asset_coa_id uuid;
ALTER TABLE assets ADD COLUMN depreciation_coa_id uuid;
ALTER TABLE assets ADD COLUMN plan_snapshot jsonb;
ALTER TABLE asset_depreciations ADD COLUMN booking_id uuid;

-- Validate retained references. Inconsistent historical data aborts upgrade
-- for investigation; no deletion, tenant reassignment or guessed backfill.
ALTER TABLE assets DROP CONSTRAINT assets_inventory_number_unique;
ALTER TABLE assets ADD CONSTRAINT assets_tenant_inventory_unique UNIQUE (tenant_id, inventory_number);
ALTER TABLE assets ADD CONSTRAINT assets_tenant_id_unique UNIQUE (tenant_id, id);
ALTER TABLE assets ADD CONSTRAINT assets_tenant_acquisition_unique UNIQUE (tenant_id, booking_id);
-- assets_tenant_booking_fk already exists in 0013.
ALTER TABLE assets ADD CONSTRAINT assets_category_fk FOREIGN KEY (category_id) REFERENCES asset_categories (id);
ALTER TABLE assets DROP CONSTRAINT assets_parent_id_assets_id_fk;
ALTER TABLE assets ADD CONSTRAINT assets_tenant_parent_fk FOREIGN KEY (tenant_id, parent_id) REFERENCES assets (tenant_id, id);
ALTER TABLE assets ADD CONSTRAINT assets_tenant_fixed_coa_fk FOREIGN KEY (tenant_id, fixed_asset_coa_id) REFERENCES chart_of_accounts (tenant_id, id);
ALTER TABLE assets ADD CONSTRAINT assets_tenant_depreciation_coa_fk FOREIGN KEY (tenant_id, depreciation_coa_id) REFERENCES chart_of_accounts (tenant_id, id);
ALTER TABLE asset_depreciations DROP CONSTRAINT asset_depreciations_asset_id_assets_id_fk;
ALTER TABLE asset_depreciations ADD CONSTRAINT asset_depreciations_tenant_asset_fk FOREIGN KEY (tenant_id, asset_id) REFERENCES assets (tenant_id, id);
ALTER TABLE asset_depreciations ADD CONSTRAINT asset_depreciations_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES bookings (tenant_id, id);
ALTER TABLE asset_depreciations ADD CONSTRAINT asset_depreciations_tenant_booking_unique UNIQUE (tenant_id, booking_id);
COMMENT ON COLUMN assets.plan_snapshot IS 'Immutable reviewed schedule. NULL preserves unreviewed historical state; never recompute or post it implicitly.';
COMMENT ON COLUMN asset_depreciations.booking_id IS 'Same-tenant immutable AfA journal link. NULL is historical evidence without verified journal reconciliation.';

CREATE FUNCTION asset_validate_plan(a assets) RETURNS void LANGUAGE plpgsql AS $$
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
      AND b.type = 'entry' AND b.status = 'posted' AND b.currency = 'EUR'
      AND b.coa_id = a.fixed_asset_coa_id AND b.counter_coa_id IS NOT NULL AND b.counter_coa_id <> b.coa_id
      AND b.amount = a.cost AND b.tax_amount = 0 AND b.booking_date = a.acquired_at
      AND b.reversal_of IS NULL AND b.posting_kind NOT IN ('import', 'asset-depreciation')
  ) THEN RAISE EXCEPTION 'asset_acquisition_mismatch' USING ERRCODE = '23514'; END IF;
END;
$$;

CREATE FUNCTION asset_history_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'asset_history_retained' USING ERRCODE = '23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(OLD) - ARRAY['name','notes']) IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['name','notes']) THEN
      RAISE EXCEPTION 'asset_financial_history_immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_periods WHERE tenant_id = NEW.tenant_id AND locked
    AND period = to_char(NEW.acquired_at, 'YYYY-MM')) THEN
    RAISE EXCEPTION 'period_locked' USING ERRCODE = '23514';
  END IF;
  PERFORM asset_validate_plan(NEW);
  RETURN NEW;
END;
$$;
CREATE TRIGGER assets_guard BEFORE INSERT OR UPDATE OR DELETE ON assets
  FOR EACH ROW EXECUTE FUNCTION asset_history_guard();
CREATE TRIGGER assets_no_truncate BEFORE TRUNCATE ON assets
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();

CREATE FUNCTION asset_depreciation_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'asset_depreciation_immutable' USING ERRCODE = '23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF EXISTS (SELECT 1 FROM accounting_periods WHERE tenant_id = NEW.tenant_id AND locked
    AND period = NEW.year::text || '-12') THEN
    RAISE EXCEPTION 'period_locked' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_depreciations_guard BEFORE INSERT OR UPDATE OR DELETE ON asset_depreciations
  FOR EACH ROW EXECUTE FUNCTION asset_depreciation_write_guard();
CREATE TRIGGER asset_depreciations_no_truncate BEFORE TRUNCATE ON asset_depreciations
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();

-- Defer reconciliation until COMMIT so a faithful restore can insert the
-- complete existing schedule without depending on unordered SELECT row order.
CREATE FUNCTION asset_depreciation_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a assets%ROWTYPE; b bookings%ROWTYPE; planned jsonb;
BEGIN
  SELECT * INTO STRICT a FROM assets WHERE tenant_id = NEW.tenant_id AND id = NEW.asset_id;
  IF a.plan_snapshot IS NULL THEN
    IF NEW.booking_id IS NOT NULL THEN RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE = '23514'; END IF;
    RETURN NULL;
  END IF;
  PERFORM asset_validate_plan(a);
  SELECT value INTO planned FROM jsonb_array_elements(a.plan_snapshot) WHERE (value->>'year')::integer = NEW.year;
  SELECT * INTO b FROM bookings WHERE tenant_id = NEW.tenant_id AND id = NEW.booking_id;
  IF planned IS NULL OR NEW.booking_id IS NULL OR b.id IS NULL
    OR NEW.amount <= 0 OR NEW.amount::numeric IS DISTINCT FROM (planned->>'amount')::numeric
    OR NEW.book_value_start::numeric IS DISTINCT FROM (planned->>'bookValueStart')::numeric
    OR NEW.book_value_end::numeric IS DISTINCT FROM (planned->>'bookValueEnd')::numeric
    OR b.type <> 'entry' OR b.status <> 'posted' OR b.posting_kind <> 'asset-depreciation'
    OR b.currency <> 'EUR' OR b.amount <> NEW.amount OR b.tax_amount <> 0 OR b.tax_rate <> 0
    OR b.tax_category <> 'exempt-review'
    OR b.coa_id IS DISTINCT FROM a.depreciation_coa_id OR b.counter_coa_id IS DISTINCT FROM a.fixed_asset_coa_id
    OR b.booking_date <> make_date(NEW.year, 12, 31)
    OR COALESCE(b.tax_date, b.booking_date) <> make_date(NEW.year, 12, 31)
    OR b.reversal_of IS NOT NULL OR b.reversed_by IS NOT NULL THEN
    RAISE EXCEPTION 'asset_journal_reconciliation_required' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(a.plan_snapshot) p
    WHERE (p->>'year')::integer < NEW.year AND (p->>'amount')::numeric > 0
      AND NOT EXISTS (SELECT 1 FROM asset_depreciations d WHERE d.tenant_id = a.tenant_id
        AND d.asset_id = a.id AND d.year = (p->>'year')::integer AND d.booking_id IS NOT NULL)
  ) THEN RAISE EXCEPTION 'asset_prior_depreciation_missing' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER asset_depreciations_link_guard AFTER INSERT ON asset_depreciations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION asset_depreciation_link_guard();

CREATE FUNCTION asset_journal_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.posting_kind = 'asset-depreciation' AND NOT EXISTS (
    SELECT 1 FROM asset_depreciations WHERE tenant_id = NEW.tenant_id AND booking_id = NEW.id
  ) THEN RAISE EXCEPTION 'asset_depreciation_link_required' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bookings_asset_link_guard AFTER INSERT OR UPDATE ON bookings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION asset_journal_link_guard();

-- An acquisition can be a split leg. Protect the entire parent/child family,
-- including standalone child reversals, not merely a directly linked header.
CREATE FUNCTION asset_journal_reversal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.reversal_of IS NULL THEN RETURN NEW; END IF;
    target := NEW.reversal_of;
  ELSE
    IF NEW.status IS NOT DISTINCT FROM OLD.status AND NEW.reversed_by IS NOT DISTINCT FROM OLD.reversed_by
      AND NEW.reversal_of IS NOT DISTINCT FROM OLD.reversal_of THEN RETURN NEW; END IF;
    target := OLD.id;
  END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF EXISTS (
    WITH RECURSIVE family(id, parent_booking_id) AS (
      SELECT id, parent_booking_id FROM bookings WHERE tenant_id = NEW.tenant_id AND id = target
      UNION
      SELECT b.id, b.parent_booking_id FROM bookings b JOIN family f ON b.id = f.parent_booking_id OR b.parent_booking_id = f.id
      WHERE b.tenant_id = NEW.tenant_id
    )
    SELECT 1 FROM family f WHERE EXISTS (
      SELECT 1 FROM assets a WHERE a.tenant_id = NEW.tenant_id AND a.booking_id = f.id
    ) OR EXISTS (
      SELECT 1 FROM asset_depreciations d WHERE d.tenant_id = NEW.tenant_id AND d.booking_id = f.id
    )
  ) THEN RAISE EXCEPTION 'asset_coordinated_reversal_required' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_asset_reversal_guard BEFORE INSERT OR UPDATE ON bookings
  FOR EACH ROW EXECUTE FUNCTION asset_journal_reversal_guard();

CREATE FUNCTION asset_account_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.id, NEW.tenant_id, NEW.number, NEW.framework) IS DISTINCT FROM ROW(OLD.id, OLD.tenant_id, OLD.number, OLD.framework) THEN
    PERFORM journal_lock_tenant(OLD.tenant_id);
    IF EXISTS (SELECT 1 FROM assets WHERE tenant_id = OLD.tenant_id
      AND (fixed_asset_coa_id = OLD.id OR depreciation_coa_id = OLD.id)) THEN
      RAISE EXCEPTION 'asset_account_identity_immutable' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER chart_of_accounts_asset_guard BEFORE UPDATE ON chart_of_accounts
  FOR EACH ROW EXECUTE FUNCTION asset_account_identity_guard();

-- Stable INSERT audit IDs retain original audit bytes on a faithful restore.
-- Restore audit_events before assets/depreciations and periods last, as 0013.
CREATE FUNCTION asset_row_audit() RETURNS trigger LANGUAGE plpgsql AS $$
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
INSERT INTO audit_events(id,tenant_id,actor,action,entity,entity_id,reason,after)
SELECT md5('assets:insert:' || tenant_id::text || ':' || id::text)::uuid,tenant_id,session_user,
  'asset.db.baseline','asset',id,'Migration baseline; earlier history unavailable',to_jsonb(a)
FROM assets a ON CONFLICT(id) DO NOTHING;
INSERT INTO audit_events(id,tenant_id,actor,action,entity,entity_id,reason,after)
SELECT md5('asset_depreciations:insert:' || tenant_id::text || ':' || asset_id::text || ':' || year::text)::uuid,tenant_id,session_user,
  'asset_depreciation.db.baseline','asset_depreciation',asset_id,'Migration baseline; earlier history unavailable',to_jsonb(d)
FROM asset_depreciations d ON CONFLICT(id) DO NOTHING;
CREATE TRIGGER assets_audit AFTER INSERT OR UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION asset_row_audit();
CREATE TRIGGER asset_depreciations_audit AFTER INSERT ON asset_depreciations FOR EACH ROW EXECUTE FUNCTION asset_row_audit();
