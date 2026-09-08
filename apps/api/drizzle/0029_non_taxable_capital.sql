-- Explicit capital semantics only. No historical rows are relabelled, and
-- existing journal, tenant, period, evidence and reversal guards stay intact.
CREATE FUNCTION booking_non_taxable_capital_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tax_category = 'non-taxable-capital' AND (
    NEW.type <> 'entry' OR NEW.currency <> 'EUR' OR NEW.tax_rate <> 0 OR NEW.tax_amount <> 0
    OR NOT EXISTS (
      SELECT 1 FROM chart_of_accounts debit JOIN chart_of_accounts credit
        ON credit.tenant_id = debit.tenant_id
      WHERE debit.tenant_id = NEW.tenant_id
        AND debit.id = NEW.coa_id AND debit.framework = '04' AND debit.number = '1298'
        AND credit.id = NEW.counter_coa_id AND credit.framework = '04' AND credit.number = '2900'
    )
  ) THEN
    RAISE EXCEPTION 'invalid_non_taxable_capital' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
-- bookings_guard takes the tenant journal lock first. Masterdata guards use
-- that same lock and already prohibit changing referenced account semantics.
CREATE TRIGGER bookings_non_taxable_capital_guard BEFORE INSERT OR UPDATE ON bookings
  FOR EACH ROW EXECUTE FUNCTION booking_non_taxable_capital_guard();
DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION booking_non_taxable_capital_guard() SET search_path TO %I, pg_catalog, pg_temp',current_schema());
END $$;
