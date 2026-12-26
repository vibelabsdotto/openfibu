-- Die Steuer in einer Teilrueckzahlung rechnet die API in ganzen Cent. Die
-- Kontrolle der Datenbank rechnet gleich, die letzte Rueckzahlung nimmt den Rest.
-- Konvergent: voller Zielkoerper, unabhaengig vom vorgefundenen Stand.
CREATE OR REPLACE FUNCTION public.invoice_refund_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE p invoice_payments%ROWTYPE; c invoice_corrections%ROWTYPE; a jsonb; b bookings%ROWTYPE; previous_gross numeric; previous_tax numeric; settled numeric; total numeric := 0; i invoices%ROWTYPE;
BEGIN
  SELECT * INTO i FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.invoice_id FOR UPDATE;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT * INTO p FROM invoice_payments WHERE tenant_id=NEW.tenant_id AND id=NEW.source_payment_id;
  IF NOT FOUND OR p.invoice_id <> NEW.invoice_id OR NEW.refunded_at < p.paid_at OR NEW.refunded_at > current_date THEN
    RAISE EXCEPTION 'invalid_refund_source_or_date' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM accounting_periods WHERE tenant_id=NEW.tenant_id AND locked AND period=to_char(NEW.refunded_at,'YYYY-MM')) THEN
    RAISE EXCEPTION 'period_locked' USING ERRCODE='23514';
  END IF;
  IF NEW.kind='consideration' THEN
    SELECT * INTO c FROM invoice_corrections WHERE tenant_id=NEW.tenant_id AND id=NEW.correction_id;
    IF NOT FOUND OR c.original_invoice_id<>NEW.invoice_id OR c.legal_ground IS DISTINCT FROM 'agreed_repayment' OR i.status<>'cancelled' OR NEW.refunded_at<c.issue_date THEN
      RAISE EXCEPTION 'invalid_refund_correction' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id AND content_sha256=NEW.document_sha256 AND bytes>0 AND path<>'') THEN
    RAISE EXCEPTION 'refund_evidence_required' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM bank_accounts ba JOIN chart_of_accounts ca ON ca.tenant_id=ba.tenant_id AND ca.number=ba.skr_account WHERE ba.tenant_id=NEW.tenant_id AND ba.id=NEW.bank_account_id AND ca.id=NEW.bank_coa_id AND ca.framework='04' AND ((ca.number::text ~ '^16[0-2][0-9]$') OR ca.number::text ~ '^18[0-5][0-9]$')) THEN
    RAISE EXCEPTION 'invalid_refund_bank' USING ERRCODE='23514';
  END IF;
  IF NEW.source_booking_id IS NOT NULL THEN
    SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.source_booking_id FOR UPDATE;
    IF NOT FOUND OR b.type<>'bank' OR b.status<>'draft' OR b.currency<>'EUR' OR b.amount<>-NEW.amount OR b.booking_date<>NEW.refunded_at OR b.coa_id IS DISTINCT FROM NEW.bank_coa_id OR EXISTS(SELECT 1 FROM bookings WHERE tenant_id=NEW.tenant_id AND parent_booking_id=b.id) THEN
      RAISE EXCEPTION 'invalid_refund_bank_source' USING ERRCODE='23514';
    END IF;
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(NEW.allocations)) <> (SELECT count(DISTINCT value->>'source_booking_id') FROM jsonb_array_elements(NEW.allocations)) THEN
    RAISE EXCEPTION 'duplicate_refund_allocation' USING ERRCODE='23514';
  END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(NEW.allocations) LOOP
    IF jsonb_typeof(a) IS DISTINCT FROM 'object' OR NOT (a ?& ARRAY['source_booking_id','rate','gross','net','tax']) OR EXISTS(
      SELECT 1 FROM jsonb_each(a) e WHERE e.key IN ('rate','gross','net','tax') AND (jsonb_typeof(e.value)<>'number' OR (e.value::text)::numeric<>trunc((e.value::text)::numeric) OR (e.value::text)::numeric<0 OR (e.value::text)::numeric>9007199254740991)) THEN
      RAISE EXCEPTION 'invalid_refund_allocation' USING ERRCODE='23514';
    END IF;
    SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=(a->>'source_booking_id')::uuid;
    IF NOT FOUND OR b.invoice_id IS DISTINCT FROM NEW.invoice_id OR b.invoice_payment_id IS DISTINCT FROM NEW.source_payment_id OR NOT journal_source_ready(b) OR b.reversal_of IS NOT NULL OR b.amount<=0 OR b.posting_kind<>(CASE WHEN NEW.kind='consideration' THEN 'invoice-payment' ELSE 'invoice-overpayment' END) OR (CASE WHEN NEW.kind='overpayment' THEN b.tax_rate IS NOT NULL OR (a->>'rate')::numeric IS DISTINCT FROM 0 ELSE b.tax_rate IS DISTINCT FROM (a->>'rate')::numeric END) OR (a->>'gross')::numeric<=0 OR (a->>'net')::numeric+(a->>'tax')::numeric<>(a->>'gross')::numeric THEN
      RAISE EXCEPTION 'invalid_refund_allocation' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(sum((x->>'gross')::numeric),0),coalesce(sum((x->>'tax')::numeric),0) INTO previous_gross,previous_tax
      FROM invoice_refunds r CROSS JOIN LATERAL jsonb_array_elements(r.allocations) x WHERE r.tenant_id=NEW.tenant_id AND x->>'source_booking_id'=b.id::text;
    settled := previous_gross+(a->>'gross')::numeric;
    IF settled>b.amount OR (a->>'tax')::numeric <> (CASE WHEN settled=b.amount THEN b.tax_amount::numeric
      ELSE floor((b.tax_amount::numeric*settled*2+b.amount::numeric*100)/(200*b.amount::numeric))*100 END)-previous_tax THEN
      RAISE EXCEPTION 'refund_exceeds_source_or_tax' USING ERRCODE='23514';
    END IF;
    total := total+(a->>'gross')::numeric;
  END LOOP;
  IF total<>NEW.amount THEN RAISE EXCEPTION 'refund_allocation_total' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$function$;
