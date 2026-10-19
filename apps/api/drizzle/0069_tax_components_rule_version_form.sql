-- Dumme DB: Regelversions-Pin aus booking_tax_components_valid entfernen.
-- Die API (apps/api/src/common/tax-cases.ts) legt die Regelversion nach dem
-- Steuerdatum fest (2026 -> datev-v1-2026.x, 2027 -> datev-v1-2027.1) und
-- prueft sie. In SQL bleibt fuer Steuerkomponenten nur die Formpruefung,
-- gleichlautend mit bookings_tax_version_check aus 0068.
-- Konvergent: CREATE OR REPLACE mit dem vollstaendigen Zielkoerper (Stand 0063
-- ohne Pin), kein Hash-Pin, unabhaengig vom vorgefundenen Funktionskoerper.
-- Der Closing-Guard aus 0055 (closing_monthly_guard) ist seit 0064 entfernt.
CREATE OR REPLACE FUNCTION public.booking_tax_components_valid(s bookings)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public', 'pg_catalog', 'pg_temp'
AS $function$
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
      OR c.tax_context<>'{}'::jsonb OR c.tax_model_version<>'datev-v1' OR c.tax_rule_version !~ '^datev-v1-[0-9]{4}[.][0-9]+$' THEN RETURN false; END IF;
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
$function$;
