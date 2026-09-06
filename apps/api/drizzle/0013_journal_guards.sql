-- Journal hardening without rewriting historical rows or applied migrations.
-- The pair model remains: this is NOT a replacement multi-line journal.
-- Legacy INSERT remains available for faithful migration/restore. Legacy rows
-- are immutable afterwards; application writers only create draft/posted.
-- Restore audit_events BEFORE audited tables and accounting_periods LAST.
-- INSERT audit IDs are stable so replay retains the original audit bytes.

ALTER TABLE chart_of_accounts DROP CONSTRAINT chart_of_accounts_framework_number_unique;
ALTER TABLE chart_of_accounts ADD CONSTRAINT chart_of_accounts_tenant_framework_number_unique UNIQUE (tenant_id, framework, number);
ALTER TABLE number_ranges DROP CONSTRAINT number_ranges_kind_year_letter_prefix_unique;
CREATE UNIQUE INDEX number_ranges_tenant_kind_year_letter_prefix_unique
  ON number_ranges (tenant_id, kind, COALESCE(year, 0), letter, prefix);
ALTER TABLE number_ranges ADD CONSTRAINT number_ranges_values_check
  CHECK (kind IN ('invoice', 'quote', 'receipt') AND current >= 0 AND (year IS NULL OR year BETWEEN 1900 AND 9999));

-- Real composite FKs reject foreign-tenant IDs and missing subledger refs.
-- Validate existing rows; inconsistent historical references abort migration
-- for investigation rather than rewriting or dropping the original data.
ALTER TABLE chart_of_accounts ADD CONSTRAINT chart_of_accounts_tenant_id_unique UNIQUE (tenant_id, id);
ALTER TABLE contacts ADD CONSTRAINT contacts_tenant_id_unique UNIQUE (tenant_id, id);
ALTER TABLE categories ADD CONSTRAINT categories_tenant_id_unique UNIQUE (tenant_id, id);
ALTER TABLE documents ADD CONSTRAINT documents_tenant_id_unique UNIQUE (tenant_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_id_unique UNIQUE (tenant_id, id);
ALTER TABLE invoices ADD CONSTRAINT invoices_tenant_id_unique UNIQUE (tenant_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_coa_fk FOREIGN KEY (tenant_id, coa_id) REFERENCES chart_of_accounts (tenant_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_counter_coa_fk FOREIGN KEY (tenant_id, counter_coa_id) REFERENCES chart_of_accounts (tenant_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_contact_fk FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts (tenant_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_category_fk FOREIGN KEY (tenant_id, category_id) REFERENCES categories (tenant_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_parent_fk FOREIGN KEY (tenant_id, parent_booking_id) REFERENCES bookings (tenant_id, id);
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_reversal_of_fk FOREIGN KEY (tenant_id, reversal_of) REFERENCES bookings (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_reversed_by_fk FOREIGN KEY (tenant_id, reversed_by) REFERENCES bookings (tenant_id, id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE booking_documents ADD CONSTRAINT booking_documents_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES bookings (tenant_id, id);
ALTER TABLE booking_documents ADD CONSTRAINT booking_documents_tenant_document_fk FOREIGN KEY (tenant_id, document_id) REFERENCES documents (tenant_id, id);
ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES bookings (tenant_id, id);
ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_tenant_invoice_fk FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoices (tenant_id, id);
ALTER TABLE assets ADD CONSTRAINT assets_tenant_booking_fk FOREIGN KEY (tenant_id, booking_id) REFERENCES bookings (tenant_id, id);
CREATE UNIQUE INDEX bookings_one_reversal_unique ON bookings (tenant_id, reversal_of) WHERE reversal_of IS NOT NULL;

-- One transaction lock per tenant prevents absent-period-row races as well as
-- tax-date/booking-date lock-order inversions. This also serializes reversals.
CREATE FUNCTION journal_lock_tenant(t uuid) RETURNS void LANGUAGE plpgsql VOLATILE AS $$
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

CREATE FUNCTION journal_reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'immutable_%', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER audit_events_immutable BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER bookings_no_truncate BEFORE TRUNCATE ON bookings
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER booking_documents_no_truncate BEFORE TRUNCATE ON booking_documents
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER accounting_periods_no_truncate BEFORE TRUNCATE ON accounting_periods
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER number_ranges_no_truncate BEFORE TRUNCATE ON number_ranges
  FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();

CREATE FUNCTION journal_booking_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'booking_immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id THEN
      RAISE EXCEPTION 'booking_identity_immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'draft' THEN
      -- A posted original can only acquire a verified reversal pointer.
      IF NOT (OLD.status = 'posted' AND NEW.status = 'reversed'
        AND OLD.reversed_by IS NULL AND NEW.reversed_by IS NOT NULL
        AND (to_jsonb(OLD) - ARRAY['status','reversed_by','updated_at']) =
            (to_jsonb(NEW) - ARRAY['status','reversed_by','updated_at'])) THEN
        RAISE EXCEPTION 'booking_immutable' USING ERRCODE = '23514';
      END IF;
      RETURN NEW; -- original period remains closed; correction has its own date
    END IF;
    IF NEW.status NOT IN ('draft', 'posted') THEN
      RAISE EXCEPTION 'booking_invalid_transition' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.status IN ('posted', 'reversed') AND EXISTS (
    SELECT 1 FROM accounting_periods
    WHERE tenant_id = NEW.tenant_id AND locked
      AND period IN (to_char(NEW.booking_date, 'YYYY-MM'),
                     to_char(COALESCE(NEW.tax_date, NEW.booking_date), 'YYYY-MM'))
  ) THEN
    RAISE EXCEPTION 'period_locked' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_guard BEFORE INSERT OR UPDATE OR DELETE ON bookings
  FOR EACH ROW EXECUTE FUNCTION journal_booking_guard();

-- Evaluate both pointers at COMMIT. This permits the atomic service sequence
-- and a multi-row INSERT of original + reversal during a fresh restore.
CREATE FUNCTION journal_reversal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_row bookings%ROWTYPE; origin bookings%ROWTYPE; reversal bookings%ROWTYPE;
BEGIN
  SELECT * INTO current_row FROM bookings WHERE id = NEW.id AND tenant_id = NEW.tenant_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF current_row.reversal_of IS NOT NULL THEN
    SELECT * INTO origin FROM bookings WHERE id = current_row.reversal_of AND tenant_id = current_row.tenant_id;
    IF NOT FOUND OR origin.status <> 'reversed' OR origin.reversed_by IS DISTINCT FROM current_row.id
      OR current_row.status NOT IN ('posted', 'reversed') OR origin.id = current_row.id
      OR current_row.amount::numeric <> -origin.amount::numeric
      OR current_row.tax_amount::numeric <> -origin.tax_amount::numeric
      OR ROW(current_row.type, current_row.coa_id, current_row.counter_coa_id,
             current_row.currency, current_row.tax_rate, current_row.tax_category, current_row.posting_kind,
             current_row.contact_id, current_row.category_id, current_row.document_number)
        IS DISTINCT FROM ROW(origin.type, origin.coa_id, origin.counter_coa_id,
             origin.currency, origin.tax_rate, origin.tax_category, origin.posting_kind,
             origin.contact_id, origin.category_id, origin.document_number)
    THEN RAISE EXCEPTION 'invalid_reversal' USING ERRCODE = '23514'; END IF;
  END IF;
  IF current_row.status = 'reversed' OR current_row.reversed_by IS NOT NULL THEN
    SELECT * INTO reversal FROM bookings WHERE id = current_row.reversed_by AND tenant_id = current_row.tenant_id;
    IF NOT FOUND OR current_row.status <> 'reversed' OR reversal.reversal_of IS DISTINCT FROM current_row.id
      OR reversal.amount::numeric <> -current_row.amount::numeric
      OR reversal.tax_amount::numeric <> -current_row.tax_amount::numeric
    THEN RAISE EXCEPTION 'invalid_reversal' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bookings_reversal_guard AFTER INSERT OR UPDATE ON bookings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_reversal_guard();

CREATE FUNCTION journal_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'period_delete_forbidden' USING ERRCODE = '23514';
  END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF NEW.period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'bad_period' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.period <> OLD.period THEN
      RAISE EXCEPTION 'period_identity_immutable' USING ERRCODE = '23514';
    END IF;
    IF OLD.locked AND NOT NEW.locked AND btrim(NEW.note) = '' THEN
      RAISE EXCEPTION 'period_reason_required' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER accounting_periods_guard BEFORE INSERT OR UPDATE OR DELETE ON accounting_periods
  FOR EACH ROW EXECUTE FUNCTION journal_period_guard();

CREATE FUNCTION journal_number_range_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.current > 0 THEN RAISE EXCEPTION 'range_in_use' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.current < OLD.current THEN
    RAISE EXCEPTION 'range_rewind' USING ERRCODE = '23514';
  END IF;
  IF OLD.current > 0 AND ROW(NEW.kind, NEW.year, NEW.prefix, NEW.letter)
      IS DISTINCT FROM ROW(OLD.kind, OLD.year, OLD.prefix, OLD.letter) THEN
    RAISE EXCEPTION 'range_format_in_use' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER number_ranges_guard BEFORE UPDATE OR DELETE ON number_ranges
  FOR EACH ROW EXECUTE FUNCTION journal_number_range_guard();

-- Always retain the document path of a non-draft original. Additional links
-- are additive and audited; removing/replacing one needs a correction record.
CREATE FUNCTION journal_document_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Serialize against draft posting before reading its status. Otherwise a
  -- concurrent UPDATE can still be invisible and the original link deleted.
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF EXISTS (SELECT 1 FROM bookings WHERE tenant_id = OLD.tenant_id AND id = OLD.booking_id AND status <> 'draft') THEN
    RAISE EXCEPTION 'booking_document_immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER booking_documents_guard BEFORE UPDATE OR DELETE ON booking_documents
  FOR EACH ROW EXECUTE FUNCTION journal_document_link_guard();

CREATE FUNCTION journal_row_audit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE previous jsonb; following jsonb; value jsonb; entity_name text; row_key text; event_id uuid;
BEGIN
  previous := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  following := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  value := COALESCE(following, previous);
  entity_name := TG_ARGV[0];
  row_key := COALESCE(value->>'id', value->>'period', (value->>'booking_id') || ':' || (value->>'document_id'));
  event_id := CASE WHEN TG_OP = 'INSERT'
    THEN md5(TG_TABLE_NAME || ':insert:' || (value->>'tenant_id') || ':' || row_key)::uuid
    ELSE gen_random_uuid() END;
  INSERT INTO audit_events (id, tenant_id, occurred_at, actor, action, entity, entity_id, reason, before, after)
  VALUES (event_id, (value->>'tenant_id')::uuid, clock_timestamp(),
    COALESCE(NULLIF(current_setting('vibe.actor', true), ''), session_user),
    entity_name || '.db.' || lower(TG_OP), entity_name,
    COALESCE(value->>'id', value->>'booking_id')::uuid,
    COALESCE(NULLIF(current_setting('vibe.reason', true), ''), value->>'note', 'database write'),
    previous, following)
  ON CONFLICT (id) DO NOTHING;
  RETURN NULL;
END;
$$;

-- Baseline snapshots disclose that history before this migration is unknown.
-- Do not pretend these are the original creation events.
DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('bookings', 'booking', 'id'), ('number_ranges', 'number_range', 'id'),
    ('accounting_periods', 'period', 'period'),
    ('booking_documents', 'booking_document', 'booking_id')
  ) AS tables(table_name, entity_name, key_name) LOOP
    EXECUTE format(
      'INSERT INTO audit_events (id, tenant_id, actor, action, entity, entity_id, reason, after)
       SELECT md5(%L || '':insert:'' || tenant_id::text || '':'' || %s)::uuid,
         tenant_id, session_user, %L, %L, %s,
         ''Migration baseline; earlier history unavailable'', to_jsonb(t)
       FROM %I t ON CONFLICT (id) DO NOTHING',
      item.table_name,
      CASE WHEN item.table_name = 'booking_documents' THEN 'booking_id::text || '':'' || document_id::text' ELSE quote_ident(item.key_name) || '::text' END,
      item.entity_name || '.db.baseline', item.entity_name,
      CASE WHEN item.table_name = 'accounting_periods' THEN 'NULL::uuid' ELSE quote_ident(item.key_name) END,
      item.table_name);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION journal_row_audit(%L)', item.table_name || '_audit', item.table_name, item.entity_name);
  END LOOP;
END;
$$;
