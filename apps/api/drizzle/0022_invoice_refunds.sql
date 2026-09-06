-- Additive paid-credit and actual-refund workflow. Never rewrite receipts.
ALTER TABLE invoice_corrections ADD COLUMN legal_ground text;
ALTER TABLE invoice_corrections ADD COLUMN document_id uuid;
ALTER TABLE invoice_corrections ADD COLUMN document_sha256 text;
ALTER TABLE invoice_corrections ADD COLUMN vat_pending_account_id uuid;
ALTER TABLE invoice_corrections ADD CONSTRAINT invoice_corrections_evidence_fk FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id);
ALTER TABLE invoice_corrections ADD CONSTRAINT invoice_corrections_pending_fk FOREIGN KEY (tenant_id,vat_pending_account_id) REFERENCES chart_of_accounts(tenant_id,id);
ALTER TABLE invoice_corrections ADD CONSTRAINT invoice_corrections_ground_check CHECK (
  (legal_ground IS NULL AND document_id IS NULL AND document_sha256 IS NULL AND vat_pending_account_id IS NULL) OR
  (legal_ground = 'agreed_repayment' AND document_id IS NOT NULL AND document_sha256 ~ '^[0-9a-f]{64}$' AND vat_pending_account_id IS NOT NULL));
ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_refund_tenant_id_unique UNIQUE(tenant_id,id);

CREATE TABLE invoice_refunds (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  source_payment_id uuid NOT NULL,
  correction_id uuid,
  kind text NOT NULL CHECK (kind IN ('consideration','overpayment')),
  amount bigint NOT NULL CHECK (amount > 0 AND amount <= 9007199254740991),
  refunded_at date NOT NULL,
  bank_account_id uuid NOT NULL,
  bank_coa_id uuid NOT NULL,
  document_id uuid NOT NULL,
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  reference text NOT NULL CHECK (btrim(reference) <> '' AND length(reference) <= 256),
  reason text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 2000),
  idempotency_key uuid NOT NULL,
  source_booking_id uuid,
  allocations jsonb NOT NULL CHECK (jsonb_typeof(allocations) = 'array' AND jsonb_array_length(allocations) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoice_refunds_tenant_id_unique UNIQUE(tenant_id,id),
  CONSTRAINT invoice_refunds_replay_unique UNIQUE(tenant_id,idempotency_key),
  CONSTRAINT invoice_refunds_reference_unique UNIQUE(tenant_id,bank_account_id,reference),
  CONSTRAINT invoice_refunds_source_booking_unique UNIQUE(tenant_id,source_booking_id),
  CONSTRAINT invoice_refunds_kind_correction CHECK ((kind = 'consideration' AND correction_id IS NOT NULL) OR (kind = 'overpayment' AND correction_id IS NULL)),
  CONSTRAINT invoice_refunds_invoice_fk FOREIGN KEY(tenant_id,invoice_id) REFERENCES invoices(tenant_id,id),
  CONSTRAINT invoice_refunds_payment_fk FOREIGN KEY(tenant_id,source_payment_id) REFERENCES invoice_payments(tenant_id,id),
  CONSTRAINT invoice_refunds_correction_fk FOREIGN KEY(tenant_id,correction_id) REFERENCES invoice_corrections(tenant_id,id),
  CONSTRAINT invoice_refunds_bank_fk FOREIGN KEY(tenant_id,bank_account_id) REFERENCES bank_accounts(tenant_id,id),
  CONSTRAINT invoice_refunds_coa_fk FOREIGN KEY(tenant_id,bank_coa_id) REFERENCES chart_of_accounts(tenant_id,id),
  CONSTRAINT invoice_refunds_document_fk FOREIGN KEY(tenant_id,document_id) REFERENCES documents(tenant_id,id),
  CONSTRAINT invoice_refunds_source_booking_fk FOREIGN KEY(tenant_id,source_booking_id) REFERENCES bookings(tenant_id,id)
);
ALTER TABLE bookings ADD COLUMN invoice_refund_id uuid;
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_invoice_refund_fk FOREIGN KEY(tenant_id,invoice_refund_id) REFERENCES invoice_refunds(tenant_id,id) DEFERRABLE INITIALLY DEFERRED;
CREATE TRIGGER invoice_refunds_immutable BEFORE UPDATE OR DELETE ON invoice_refunds FOR EACH ROW EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoice_refunds_no_truncate BEFORE TRUNCATE ON invoice_refunds FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER invoice_refunds_audit AFTER INSERT ON invoice_refunds FOR EACH ROW EXECUTE FUNCTION journal_row_audit('invoice_refund');

CREATE FUNCTION invoice_refund_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p invoice_payments%ROWTYPE; c invoice_corrections%ROWTYPE; a jsonb; b bookings%ROWTYPE; previous_gross numeric; previous_tax numeric; total numeric := 0; i invoices%ROWTYPE;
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
  IF NOT EXISTS (SELECT 1 FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id AND content_sha256=NEW.document_sha256 AND NOT quarantined AND bytes>0 AND path<>'') THEN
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
    IF NOT FOUND OR b.invoice_id IS DISTINCT FROM NEW.invoice_id OR b.invoice_payment_id IS DISTINCT FROM NEW.source_payment_id OR b.status<>'posted' OR b.reversal_of IS NOT NULL OR b.amount<=0 OR b.posting_kind<>(CASE WHEN NEW.kind='consideration' THEN 'invoice-payment' ELSE 'invoice-overpayment' END) OR b.tax_rate<>(a->>'rate')::numeric OR (a->>'gross')::numeric<=0 OR (a->>'net')::numeric+(a->>'tax')::numeric<>(a->>'gross')::numeric THEN
      RAISE EXCEPTION 'invalid_refund_allocation' USING ERRCODE='23514';
    END IF;
    SELECT coalesce(sum((x->>'gross')::numeric),0),coalesce(sum((x->>'tax')::numeric),0) INTO previous_gross,previous_tax
      FROM invoice_refunds r CROSS JOIN LATERAL jsonb_array_elements(r.allocations) x WHERE r.tenant_id=NEW.tenant_id AND x->>'source_booking_id'=b.id::text;
    IF previous_gross+(a->>'gross')::numeric>b.amount OR (a->>'tax')::numeric <> floor((b.tax_amount::numeric*(previous_gross+(a->>'gross')::numeric)*2+b.amount)/(2*b.amount))-previous_tax THEN
      RAISE EXCEPTION 'refund_exceeds_source_or_tax' USING ERRCODE='23514';
    END IF;
    total := total+(a->>'gross')::numeric;
  END LOOP;
  IF total<>NEW.amount THEN RAISE EXCEPTION 'refund_allocation_total' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_refunds_guard BEFORE INSERT ON invoice_refunds FOR EACH ROW EXECUTE FUNCTION invoice_refund_guard();

-- The original immutable-content gate is retained. Only an evidenced linked
-- agreement permits cancellation after receipt, never a fictitious refund.
CREATE OR REPLACE FUNCTION invoice_original_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.status<>'draft' THEN RAISE EXCEPTION 'invoice_immutable' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.id<>OLD.id OR NEW.tenant_id<>OLD.tenant_id THEN RAISE EXCEPTION 'invoice_identity_immutable' USING ERRCODE='23514'; END IF;
    IF OLD.status<>'draft' THEN
      IF NEW.status='cancelled' AND OLD.status<>'cancelled' THEN
        IF EXISTS(SELECT 1 FROM invoice_payments WHERE tenant_id=OLD.tenant_id AND invoice_id=OLD.id) AND NOT EXISTS(SELECT 1 FROM invoice_corrections WHERE tenant_id=OLD.tenant_id AND original_invoice_id=OLD.id AND legal_ground='agreed_repayment') THEN
          RAISE EXCEPTION 'paid_cancellation_requires_refund' USING ERRCODE='23514';
        END IF;
        IF NOT EXISTS(SELECT 1 FROM invoice_corrections WHERE tenant_id=OLD.tenant_id AND original_invoice_id=OLD.id) THEN RAISE EXCEPTION 'invoice_correction_required' USING ERRCODE='23514'; END IF;
      END IF;
      IF (to_jsonb(OLD)-ARRAY['status','updated_at']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['status','updated_at']) THEN RAISE EXCEPTION 'invoice_immutable' USING ERRCODE='23514'; END IF;
      IF NEW.status='draft' OR (OLD.status='cancelled' AND NEW.status<>OLD.status) THEN RAISE EXCEPTION 'invoice_invalid_transition' USING ERRCODE='23514'; END IF;
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.status NOT IN ('draft','cancelled') THEN
    IF NEW.finalized_pdf_b64 IS NULL OR NEW.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(NEW.finalized_pdf_b64,'base64')),'hex') THEN RAISE EXCEPTION 'invoice_original_missing_or_corrupt' USING ERRCODE='23514'; END IF;
    IF NEW.document_type='invoice' AND (NEW.finalized_xml IS NULL OR NEW.xml_sha256 IS DISTINCT FROM encode(sha256(convert_to(NEW.finalized_xml,'UTF8')),'hex')) THEN RAISE EXCEPTION 'invoice_original_missing_or_corrupt' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION invoice_credit_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.legal_ground IS NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.original_invoice_id FOR UPDATE;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF NEW.issue_date>current_date OR EXISTS(SELECT 1 FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.original_invoice_id AND issue_date>NEW.issue_date) OR EXISTS(SELECT 1 FROM invoice_payments WHERE tenant_id=NEW.tenant_id AND invoice_id=NEW.original_invoice_id AND paid_at>NEW.issue_date) THEN RAISE EXCEPTION 'invalid_correction_date' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM accounting_periods WHERE tenant_id=NEW.tenant_id AND period=to_char(NEW.issue_date,'YYYY-MM') AND locked) THEN RAISE EXCEPTION 'period_locked' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id AND content_sha256=NEW.document_sha256 AND NOT quarantined AND bytes>0 AND path<>'') OR NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.vat_pending_account_id AND framework='04' AND number='1300') THEN RAISE EXCEPTION 'invalid_correction_evidence_or_account' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_corrections_evidence_guard BEFORE INSERT ON invoice_corrections FOR EACH ROW EXECUTE FUNCTION invoice_credit_evidence_guard();

CREATE FUNCTION invoice_evidence_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM invoice_corrections WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) OR EXISTS(SELECT 1 FROM invoice_refunds WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) THEN
    RAISE EXCEPTION 'invoice_evidence_immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER documents_invoice_evidence_guard BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION invoice_evidence_immutable();

CREATE FUNCTION invoice_cash_receipt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reversal_of IS NOT NULL AND EXISTS(SELECT 1 FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.reversal_of AND posting_kind IN ('invoice-payment','invoice-overpayment','invoice-refund','invoice-overpayment-refund')) THEN
    RAISE EXCEPTION 'invoice_cash_reversal_requires_review' USING ERRCODE='23514';
  END IF;
  IF NEW.posting_kind IN ('invoice-refund','invoice-refund-vat','invoice-overpayment-refund') AND NEW.invoice_refund_id IS NULL THEN RAISE EXCEPTION 'refund_source_required' USING ERRCODE='23514'; END IF;
  IF NEW.posting_kind LIKE 'invoice-credit-%' AND NEW.invoice_correction_id IS NULL THEN RAISE EXCEPTION 'credit_source_required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_invoice_cash_guard BEFORE INSERT ON bookings FOR EACH ROW EXECUTE FUNCTION invoice_cash_receipt_guard();

-- A refund subledger record is not a cash movement by itself. At COMMIT its
-- exact signed cash/VAT pairs and evidence links must already exist.
CREATE FUNCTION invoice_refund_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r invoice_refunds%ROWTYPE; refund_id uuid; a jsonb; expected integer; matched integer; pending uuid;
BEGIN
  IF TG_TABLE_NAME='invoice_refunds' THEN refund_id:=NEW.id; ELSE refund_id:=NEW.invoice_refund_id; END IF;
  IF refund_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO r FROM invoice_refunds WHERE tenant_id=NEW.tenant_id AND id=refund_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514'; END IF;
  SELECT vat_pending_account_id INTO pending FROM invoice_corrections WHERE tenant_id=r.tenant_id AND id=r.correction_id;
  expected:=jsonb_array_length(r.allocations)+(SELECT count(*) FROM jsonb_array_elements(r.allocations) x WHERE (x->>'tax')::numeric<>0);
  IF (SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=r.tenant_id AND invoice_refund_id=r.id AND posting_kind IN ('invoice-refund','invoice-overpayment-refund'))<>-r.amount OR expected<>(SELECT count(*) FROM bookings WHERE tenant_id=r.tenant_id AND invoice_refund_id=r.id) OR EXISTS(
    SELECT 1 FROM bookings b WHERE b.tenant_id=r.tenant_id AND b.invoice_refund_id=r.id AND (
      b.invoice_id IS DISTINCT FROM r.invoice_id OR b.invoice_payment_id IS DISTINCT FROM r.source_payment_id OR b.invoice_correction_id IS DISTINCT FROM r.correction_id OR b.type<>'entry' OR b.status<>'posted' OR b.currency<>'EUR' OR b.reversal_of IS NOT NULL OR b.booking_date<>r.refunded_at OR b.tax_date IS DISTINCT FROM r.refunded_at OR NOT EXISTS(SELECT 1 FROM booking_documents d WHERE d.tenant_id=b.tenant_id AND d.booking_id=b.id AND d.document_id=r.document_id))) THEN
    RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514';
  END IF;
  FOR a IN SELECT value FROM jsonb_array_elements(r.allocations) LOOP
    SELECT count(*) INTO matched FROM bookings b JOIN chart_of_accounts c ON c.tenant_id=b.tenant_id AND c.id=b.counter_coa_id
      WHERE b.tenant_id=r.tenant_id AND b.invoice_refund_id=r.id AND b.posting_kind=(CASE WHEN r.kind='consideration' THEN 'invoice-refund' ELSE 'invoice-overpayment-refund' END)
      AND b.coa_id=r.bank_coa_id AND c.framework='04' AND c.number='3500' AND b.amount=-(a->>'gross')::bigint AND b.tax_amount=-(a->>'tax')::bigint AND b.tax_rate=(a->>'rate')::numeric AND b.parent_booking_id IS NOT DISTINCT FROM r.source_booking_id
      AND b.tax_category=(CASE WHEN r.kind='overpayment' THEN 'payment' WHEN (a->>'rate')::numeric=7 THEN 'domestic-reduced' ELSE 'domestic-standard' END);
    IF matched<>1 THEN RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514'; END IF;
    IF (a->>'tax')::numeric<>0 THEN
      SELECT count(*) INTO matched FROM bookings b JOIN chart_of_accounts c ON c.tenant_id=b.tenant_id AND c.id=b.coa_id
        WHERE b.tenant_id=r.tenant_id AND b.invoice_refund_id=r.id AND b.posting_kind='invoice-refund-vat' AND c.framework='04' AND c.number=(CASE WHEN (a->>'rate')::numeric=7 THEN '3801' ELSE '3806' END)
        AND b.counter_coa_id=pending AND b.amount=(a->>'tax')::bigint AND b.tax_amount=0 AND b.tax_rate=0 AND b.tax_category='payment' AND b.parent_booking_id IS NULL;
      IF matched<>1 THEN RAISE EXCEPTION 'refund_ledger_required' USING ERRCODE='23514'; END IF;
    END IF;
  END LOOP;
  IF NOT EXISTS(SELECT 1 FROM audit_events WHERE tenant_id=r.tenant_id AND action IN ('invoice.refund','restore.invoice.refund') AND "after"->>'refund_id'=r.id::text) THEN RAISE EXCEPTION 'refund_audit_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER invoice_refunds_ledger_guard AFTER INSERT ON invoice_refunds DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_refund_ledger_guard();
CREATE CONSTRAINT TRIGGER bookings_refund_ledger_guard AFTER INSERT ON bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_refund_ledger_guard();

CREATE FUNCTION invoice_credit_ledger_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c invoice_corrections%ROWTYPE; i invoices%ROWTYPE; correction_id uuid; g record; leg record; paid_gross bigint; paid_tax bigint; expected integer:=0; matches integer; debtor uuid; liability uuid; vat uuid; expected_legs jsonb:='[]'::jsonb;
BEGIN
  IF TG_TABLE_NAME='invoice_corrections' THEN correction_id:=NEW.id;
  ELSE
    IF NEW.posting_kind NOT LIKE 'invoice-credit-%' THEN RETURN NULL; END IF;
    correction_id:=NEW.invoice_correction_id;
  END IF;
  SELECT * INTO c FROM invoice_corrections WHERE tenant_id=NEW.tenant_id AND id=correction_id;
  IF c.legal_ground IS NULL THEN
    IF TG_TABLE_NAME='bookings' THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  SELECT * INTO i FROM invoices WHERE tenant_id=c.tenant_id AND id=c.original_invoice_id;
  IF NOT FOUND OR i.status<>'cancelled' OR i.document_type<>'invoice' OR ROW(i.net_total,i.tax_total,i.gross_total) IS DISTINCT FROM ROW(c.net_total,c.tax_total,c.gross_total) OR i.seller_snapshot->>'country' IS DISTINCT FROM 'DE' OR i.buyer_snapshot->>'country' IS DISTINCT FROM 'DE' OR coalesce(i.seller_snapshot->>'tax_method','soll') NOT IN ('soll','ist') THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  SELECT id INTO debtor FROM chart_of_accounts WHERE tenant_id=c.tenant_id AND framework='04' AND number='10000';
  SELECT id INTO liability FROM chart_of_accounts WHERE tenant_id=c.tenant_id AND framework='04' AND number='3500';
  IF c.net_total IS DISTINCT FROM (SELECT sum(amount) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_id=i.id AND posting_kind='invoice-revenue' AND status='posted' AND reversal_of IS NULL) THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  FOR g IN SELECT b.amount AS net,b.tax_amount AS tax,b.tax_rate,b.counter_coa_id AS revenue FROM bookings b JOIN chart_of_accounts a ON a.tenant_id=b.tenant_id AND a.id=b.counter_coa_id WHERE b.tenant_id=c.tenant_id AND b.invoice_id=i.id AND b.posting_kind='invoice-revenue' AND b.status='posted' AND b.reversal_of IS NULL AND a.framework='04' LOOP
    IF g.tax_rate NOT IN (7,19) THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
    SELECT coalesce(sum(amount),0),coalesce(sum(tax_amount),0) INTO paid_gross,paid_tax FROM bookings WHERE tenant_id=c.tenant_id AND invoice_id=i.id AND posting_kind='invoice-payment' AND tax_rate=g.tax_rate AND status='posted' AND reversal_of IS NULL;
    SELECT id INTO vat FROM chart_of_accounts WHERE tenant_id=c.tenant_id AND framework='04' AND number=(CASE WHEN coalesce(i.seller_snapshot->>'tax_method','soll')='ist' THEN CASE WHEN g.tax_rate=7 THEN '3811' ELSE '3816' END ELSE CASE WHEN g.tax_rate=7 THEN '3801' ELSE '3806' END END);
    FOR leg IN SELECT * FROM (VALUES
      ('invoice-credit-unpaid',debtor,g.revenue,-(g.net-paid_gross+paid_tax),-(g.tax-paid_tax),g.tax_rate,CASE WHEN g.tax_rate=7 THEN 'domestic-reduced' ELSE 'domestic-standard' END),
      ('invoice-credit-paid',debtor,g.revenue,-(paid_gross-paid_tax),0,0,'payment'),
      ('invoice-credit-vat',debtor,vat,-(g.tax-paid_tax),0,0,'payment'),
      ('invoice-credit-vat-pending',c.vat_pending_account_id,debtor,paid_tax,0,0,'payment'),
      ('invoice-credit-liability',debtor,liability,paid_gross,0,0,'payment')
    ) AS v(kind,debit,credit,amount,tax,rate,category) WHERE v.amount<>0 LOOP
      expected:=expected+1;
      expected_legs:=expected_legs||jsonb_build_array(jsonb_build_object('kind',leg.kind,'debit',leg.debit,'credit',leg.credit,'amount',leg.amount,'tax',leg.tax,'rate',leg.rate,'category',leg.category));
      SELECT count(*) INTO matches FROM bookings b WHERE b.tenant_id=c.tenant_id AND b.invoice_correction_id=c.id AND b.posting_kind=leg.kind AND b.coa_id=leg.debit AND b.counter_coa_id=leg.credit AND b.amount=leg.amount AND b.tax_amount=leg.tax AND b.tax_rate=leg.rate AND b.tax_category=leg.category;
      -- Equal paid gross in separate rates can yield identical liability pairs.
      -- Accountwise exact totals and overall count below still bind those pairs.
      IF matches<1 THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT value FROM jsonb_array_elements(expected_legs) EXCEPT ALL SELECT jsonb_build_object('kind',b.posting_kind,'debit',b.coa_id,'credit',b.counter_coa_id,'amount',b.amount,'tax',b.tax_amount,'rate',b.tax_rate,'category',b.tax_category) FROM bookings b WHERE b.tenant_id=c.tenant_id AND b.invoice_correction_id=c.id AND b.posting_kind LIKE 'invoice-credit-%') THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  IF expected=0 OR expected<>(SELECT count(*) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_correction_id=c.id AND posting_kind LIKE 'invoice-credit-%') OR EXISTS(
    SELECT 1 FROM bookings b WHERE b.tenant_id=c.tenant_id AND b.invoice_correction_id=c.id AND b.posting_kind LIKE 'invoice-credit-%' AND (b.invoice_id IS DISTINCT FROM i.id OR b.invoice_payment_id IS NOT NULL OR b.invoice_refund_id IS NOT NULL OR b.parent_booking_id IS NOT NULL OR b.status<>'posted' OR b.type<>'entry' OR b.currency<>'EUR' OR b.reversal_of IS NOT NULL OR b.booking_date<>c.issue_date OR b.tax_date IS DISTINCT FROM c.issue_date OR NOT EXISTS(SELECT 1 FROM booking_documents d WHERE d.tenant_id=b.tenant_id AND d.booking_id=b.id AND d.document_id=c.document_id))) THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  IF (SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_correction_id=c.id AND posting_kind IN ('invoice-credit-paid','invoice-credit-unpaid'))<>-c.net_total OR
    (SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_correction_id=c.id AND posting_kind='invoice-credit-liability')<>(SELECT coalesce(sum(amount),0) FROM bookings WHERE tenant_id=c.tenant_id AND invoice_id=i.id AND posting_kind='invoice-payment') THEN RAISE EXCEPTION 'credit_ledger_required' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM audit_events WHERE tenant_id=c.tenant_id AND action IN ('invoice.credit','restore.invoice.credit') AND "after"->>'correction_id'=c.id::text) THEN RAISE EXCEPTION 'credit_audit_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER invoice_corrections_ledger_guard AFTER INSERT ON invoice_corrections DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_credit_ledger_guard();
CREATE CONSTRAINT TRIGGER bookings_credit_ledger_guard AFTER INSERT ON bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_credit_ledger_guard();
