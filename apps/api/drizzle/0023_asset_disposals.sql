-- Dated, evidenced disposals. Existing plans and annual AfA rows are never
-- rewritten. Disposal-year AfA is its own immutable source, not a replacement
-- for a previously posted annual row. Legacy year-only fields stay untouched.
CREATE TABLE asset_disposals (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  asset_id uuid NOT NULL,
  disposed_at date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('scrapping','invoiced-sale')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  document_id uuid NOT NULL,
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[a-f0-9]{64}$'),
  document_bytes bigint NOT NULL CHECK (document_bytes BETWEEN 1 AND 26214400),
  residual_coa_id uuid NOT NULL,
  sale_invoice_id uuid,
  sale_revenue_booking_id uuid,
  book_value_start bigint NOT NULL CHECK (book_value_start BETWEEN 0 AND 9007199254740991),
  depreciation_amount bigint NOT NULL CHECK (depreciation_amount >= 0),
  residual_book_value bigint NOT NULL CHECK (residual_book_value >= 0),
  depreciation_booking_id uuid,
  residual_booking_id uuid,
  snapshot jsonb NOT NULL,
  created_by text NOT NULL CHECK (btrim(created_by) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT asset_disposals_tenant_id_unique UNIQUE (tenant_id,id),
  CONSTRAINT asset_disposals_one_asset UNIQUE (tenant_id,asset_id),
  CONSTRAINT asset_disposals_one_invoice UNIQUE (tenant_id,sale_invoice_id),
  CONSTRAINT asset_disposals_one_revenue UNIQUE (tenant_id,sale_revenue_booking_id),
  CONSTRAINT asset_disposals_one_depreciation UNIQUE (tenant_id,depreciation_booking_id),
  CONSTRAINT asset_disposals_one_residual UNIQUE (tenant_id,residual_booking_id),
  CONSTRAINT asset_disposals_values CHECK (book_value_start = depreciation_amount + residual_book_value),
  CONSTRAINT asset_disposals_links CHECK (
    (depreciation_amount > 0) = (depreciation_booking_id IS NOT NULL)
    AND (residual_book_value > 0) = (residual_booking_id IS NOT NULL)
    AND depreciation_booking_id IS DISTINCT FROM residual_booking_id OR
    (depreciation_amount = 0 AND residual_book_value = 0 AND depreciation_booking_id IS NULL AND residual_booking_id IS NULL)),
  CONSTRAINT asset_disposals_sale CHECK (
    (kind = 'scrapping' AND sale_invoice_id IS NULL AND sale_revenue_booking_id IS NULL)
    OR (kind = 'invoiced-sale' AND sale_invoice_id IS NOT NULL AND sale_revenue_booking_id IS NOT NULL)),
  CONSTRAINT asset_disposals_tenant_asset_fk FOREIGN KEY (tenant_id,asset_id) REFERENCES assets(tenant_id,id),
  CONSTRAINT asset_disposals_tenant_document_fk FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id),
  CONSTRAINT asset_disposals_tenant_account_fk FOREIGN KEY (tenant_id,residual_coa_id) REFERENCES chart_of_accounts(tenant_id,id),
  CONSTRAINT asset_disposals_tenant_invoice_fk FOREIGN KEY (tenant_id,sale_invoice_id) REFERENCES invoices(tenant_id,id),
  CONSTRAINT asset_disposals_tenant_revenue_fk FOREIGN KEY (tenant_id,sale_revenue_booking_id) REFERENCES bookings(tenant_id,id),
  CONSTRAINT asset_disposals_tenant_depreciation_fk FOREIGN KEY (tenant_id,depreciation_booking_id) REFERENCES bookings(tenant_id,id) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT asset_disposals_tenant_residual_fk FOREIGN KEY (tenant_id,residual_booking_id) REFERENCES bookings(tenant_id,id) DEFERRABLE INITIALLY DEFERRED
);

-- Exact numeric arithmetic, ROUND_HALF_UP to cents, final sub-cent residual
-- conserved. Monthly convention includes the disposal month. GWG is immediate,
-- not prorated. Declining-to-linear transition matches the frozen annual plan.
CREATE FUNCTION asset_disposal_values(a assets, day date) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE yr integer; last_year integer; remaining numeric; remaining_months integer;
  months integer; used_months integer; linear_basis numeric; linear_months integer;
  is_linear boolean; rate numeric; annual numeric; partial numeric; planned jsonb;
BEGIN
  IF a.plan_snapshot IS NULL THEN RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE='23514'; END IF;
  PERFORM asset_validate_plan(a);
  IF day < a.acquired_at THEN RAISE EXCEPTION 'asset_disposal_date_invalid' USING ERRCODE='23514'; END IF;
  yr := extract(year FROM a.acquired_at)::integer;
  last_year := extract(year FROM day)::integer;
  IF a.method = 'gwg' THEN
    RETURN jsonb_build_object('year',last_year,'book_value_start',CASE WHEN yr=last_year THEN a.cost ELSE 0 END,
      'depreciation_amount',CASE WHEN yr=last_year THEN a.cost ELSE 0 END,'residual_book_value',0);
  END IF;
  remaining := a.cost; remaining_months := a.useful_life_years * 12;
  linear_basis := a.cost; linear_months := remaining_months;
  is_linear := a.method='linear'; rate := a.declining_rate_pct;
  IF remaining_months IS NULL OR remaining_months < 1 OR remaining_months > 1200
    OR a.useful_life_years * 12 <> remaining_months
    OR (NOT is_linear AND (rate IS NULL OR rate<=0 OR rate>LEAST(30,300/a.useful_life_years)
      OR a.acquired_at < '2025-07-01' OR a.acquired_at >= '2028-01-01')) THEN
    RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE='23514';
  END IF;
  WHILE remaining_months > 0 AND remaining > 0 LOOP
    months := LEAST(remaining_months,CASE WHEN yr=extract(year FROM a.acquired_at)::integer THEN 13-extract(month FROM a.acquired_at)::integer ELSE 12 END);
    IF NOT is_linear AND 1200 >= rate * remaining_months THEN
      is_linear := true; linear_basis := remaining; linear_months := remaining_months;
    END IF;
    annual := CASE WHEN is_linear THEN round(linear_basis*months/linear_months/100)*100
      ELSE round(remaining*rate*months/12/100/100)*100 END;
    annual := CASE WHEN months=remaining_months THEN remaining ELSE LEAST(remaining,annual) END;
    SELECT value INTO planned FROM jsonb_array_elements(a.plan_snapshot) WHERE (value->>'year')::integer=yr;
    IF planned IS NULL OR (planned->>'amount')::numeric<>annual OR (planned->>'bookValueStart')::numeric<>remaining THEN
      RAISE EXCEPTION 'asset_plan_review_required' USING ERRCODE='23514';
    END IF;
    IF yr=last_year THEN
      used_months := LEAST(months,extract(month FROM day)::integer - CASE WHEN yr=extract(year FROM a.acquired_at)::integer THEN extract(month FROM a.acquired_at)::integer-1 ELSE 0 END);
      partial := CASE WHEN is_linear THEN round(linear_basis*used_months/linear_months/100)*100
        ELSE round(remaining*rate*used_months/12/100/100)*100 END;
      partial := CASE WHEN used_months=remaining_months THEN remaining ELSE LEAST(remaining,partial) END;
      RETURN jsonb_build_object('year',yr,'book_value_start',remaining,'depreciation_amount',partial,'residual_book_value',remaining-partial);
    END IF;
    remaining := remaining-annual; remaining_months := remaining_months-months; yr := yr+1;
  END LOOP;
  RETURN jsonb_build_object('year',last_year,'book_value_start',0,'depreciation_amount',0,'residual_book_value',0);
END;
$$;

CREATE FUNCTION asset_disposal_snapshot(tid uuid, aid uuid, did uuid, iid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('version',1,'convention','monthly-including-disposal-month-v1',
    'asset_id',a.id,'inventory_number',a.inventory_number,'acquired_at',a.acquired_at,'cost',a.cost,'method',a.method,
    'useful_life_years',a.useful_life_years,'declining_rate_pct',a.declining_rate_pct,
    'plan_version',a.plan_version,'plan_snapshot',a.plan_snapshot,'acquisition_booking_id',a.booking_id,
    'fixed_asset_coa_id',a.fixed_asset_coa_id,'depreciation_coa_id',a.depreciation_coa_id,
    'prior_depreciations',COALESCE((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.year) FROM asset_depreciations p WHERE p.tenant_id=tid AND p.asset_id=aid),'[]'::jsonb),
    'document',jsonb_build_object('id',d.id,'number',d.number,'date',d.date,'sha256',d.content_sha256,'bytes',d.bytes),
    'sale_invoice',(SELECT jsonb_build_object('id',i.id,'number',i.number,'issue_date',i.issue_date,'delivery_date',i.delivery_date,
      'net_total',i.net_total,'tax_total',i.tax_total,'gross_total',i.gross_total,'pdf_sha256',i.pdf_sha256,'xml_sha256',i.xml_sha256)
      FROM invoices i WHERE i.tenant_id=tid AND i.id=iid),
    'sale_journal',COALESCE((SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM bookings b
      WHERE b.tenant_id=tid AND b.invoice_id=iid AND b.posting_kind IN ('invoice-revenue','invoice-vat')),'[]'::jsonb))
  FROM assets a JOIN documents d ON d.tenant_id=a.tenant_id AND d.id=did WHERE a.tenant_id=tid AND a.id=aid
$$;

CREATE FUNCTION asset_disposal_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'asset_disposal_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF NEW.disposed_at > CURRENT_DATE THEN RAISE EXCEPTION 'asset_disposal_date_invalid' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM accounting_periods WHERE tenant_id=NEW.tenant_id AND locked AND period=to_char(NEW.disposed_at,'YYYY-MM')) THEN
    RAISE EXCEPTION 'period_locked' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER asset_disposals_guard BEFORE INSERT OR UPDATE OR DELETE ON asset_disposals FOR EACH ROW EXECUTE FUNCTION asset_disposal_write_guard();
CREATE TRIGGER asset_disposals_no_truncate BEFORE TRUNCATE ON asset_disposals FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();
CREATE TRIGGER asset_disposals_audit AFTER INSERT ON asset_disposals FOR EACH ROW EXECUTE FUNCTION journal_row_audit('asset_disposal');

CREATE FUNCTION asset_disposal_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a assets%ROWTYPE; doc documents%ROWTYPE; inv invoices%ROWTYPE; rev bookings%ROWTYPE;
  amounts jsonb; residual_number text; b bookings%ROWTYPE; leg integer;
BEGIN
  SELECT * INTO STRICT a FROM assets WHERE tenant_id=NEW.tenant_id AND id=NEW.asset_id;
  amounts := asset_disposal_values(a,NEW.disposed_at);
  IF a.parent_id IS NOT NULL OR EXISTS(SELECT 1 FROM assets WHERE tenant_id=a.tenant_id AND parent_id=a.id) THEN
    RAISE EXCEPTION 'asset_disposal_special_case_unsupported' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM asset_depreciations WHERE tenant_id=a.tenant_id AND asset_id=a.id AND year>=extract(year FROM NEW.disposed_at)::integer) THEN
    RAISE EXCEPTION 'asset_disposal_depreciation_conflict' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(a.plan_snapshot) p WHERE (p->>'year')::integer<extract(year FROM NEW.disposed_at)::integer
    AND (p->>'amount')::numeric>0 AND NOT EXISTS(SELECT 1 FROM asset_depreciations d WHERE d.tenant_id=a.tenant_id AND d.asset_id=a.id AND d.year=(p->>'year')::integer AND d.booking_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'asset_prior_depreciation_missing' USING ERRCODE='23514';
  END IF;
  IF NEW.book_value_start<>(amounts->>'book_value_start')::bigint OR NEW.depreciation_amount<>(amounts->>'depreciation_amount')::bigint
    OR NEW.residual_book_value<>(amounts->>'residual_book_value')::bigint THEN
    RAISE EXCEPTION 'asset_disposal_reconciliation_required' USING ERRCODE='23514';
  END IF;
  SELECT * INTO doc FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id;
  IF doc.id IS NULL OR doc.quarantined OR COALESCE(doc.path,'')='' OR doc.content_sha256 IS DISTINCT FROM NEW.document_sha256
    OR doc.bytes IS DISTINCT FROM NEW.document_bytes THEN
    RAISE EXCEPTION 'asset_disposal_evidence_invalid' USING ERRCODE='23514';
  END IF;
  residual_number := '6895';
  IF NEW.kind='invoiced-sale' THEN
    SELECT * INTO inv FROM invoices WHERE tenant_id=NEW.tenant_id AND id=NEW.sale_invoice_id;
    SELECT * INTO rev FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.sale_revenue_booking_id;
    IF inv.id IS NULL OR inv.document_type<>'invoice' OR inv.status NOT IN ('final','sent','partial','paid','overdue')
      OR inv.delivery_date IS DISTINCT FROM NEW.disposed_at OR inv.issue_date IS DISTINCT FROM NEW.disposed_at
      OR inv.net_total<=0 OR inv.net_total>9007199254740991 OR inv.gross_total<>inv.net_total+inv.tax_total
      OR inv.pdf_sha256 IS NULL OR inv.xml_sha256 IS NULL
      OR inv.pdf_sha256 IS DISTINCT FROM encode(sha256(decode(inv.finalized_pdf_b64,'base64')),'hex')
      OR inv.xml_sha256 IS DISTINCT FROM encode(sha256(convert_to(inv.finalized_xml,'UTF8')),'hex')
      OR EXISTS(SELECT 1 FROM invoice_corrections WHERE tenant_id=NEW.tenant_id AND original_invoice_id=inv.id)
      OR (SELECT count(*) FROM invoice_items WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id)<>1
      OR NOT EXISTS(SELECT 1 FROM invoice_items WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id AND quantity=1
        AND net_price=inv.net_total AND regexp_split_to_array(description,'[^[:alnum:]-]+') @> ARRAY[a.inventory_number]
        AND tax_rate=rev.tax_rate AND tax_rate IN (7,19))
      OR rev.id IS NULL OR rev.invoice_id IS DISTINCT FROM inv.id OR rev.posting_kind<>'invoice-revenue'
      OR rev.status<>'posted' OR rev.reversal_of IS NOT NULL OR rev.reversed_by IS NOT NULL OR rev.currency<>'EUR'
      OR rev.amount<>inv.net_total OR rev.tax_amount<>inv.tax_total OR rev.booking_date<>NEW.disposed_at
      OR COALESCE(rev.tax_date,rev.booking_date)<>NEW.disposed_at
      OR rev.document_number<>inv.number OR rev.parent_booking_id IS NOT NULL
      OR rev.tax_rate NOT IN (7,19)
      OR rev.tax_category<>(CASE WHEN rev.tax_rate=7 THEN 'domestic-reduced' ELSE 'domestic-standard' END)
      OR inv.tax_total<>round(inv.net_total::numeric*rev.tax_rate/100/100)*100
      OR COALESCE(inv.seller_snapshot->>'tax_method','soll') NOT IN ('soll','ist')
      OR NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=rev.coa_id AND framework='04' AND number='1200')
      OR NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=rev.counter_coa_id AND framework='04'
        AND ((rev.tax_rate=19 AND number IN ('4400','4845','6885')) OR (rev.tax_rate=7 AND number='4300')))
      OR rev.type<>'entry' OR rev.invoice_payment_id IS NOT NULL OR rev.invoice_correction_id IS NOT NULL
      OR (SELECT count(*) FROM bookings WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id AND posting_kind='invoice-revenue')<>1
      OR (SELECT count(*) FROM bookings WHERE tenant_id=NEW.tenant_id AND invoice_id=inv.id AND posting_kind='invoice-vat')<>1
      OR NOT EXISTS(SELECT 1 FROM bookings v JOIN chart_of_accounts c ON c.tenant_id=v.tenant_id AND c.id=v.counter_coa_id
        WHERE v.tenant_id=NEW.tenant_id AND v.invoice_id=inv.id AND v.posting_kind='invoice-vat'
        AND v.status='posted' AND v.reversal_of IS NULL AND v.reversed_by IS NULL AND v.amount=inv.tax_total AND v.coa_id=rev.coa_id AND v.currency='EUR'
        AND v.type='entry' AND v.booking_date=NEW.disposed_at AND COALESCE(v.tax_date,v.booking_date)=NEW.disposed_at
        AND v.tax_rate=0 AND v.tax_amount=0 AND v.tax_category='payment' AND v.parent_booking_id IS NULL
        AND v.invoice_payment_id IS NULL AND v.invoice_correction_id IS NULL
        AND c.framework='04' AND c.number=CASE WHEN COALESCE(inv.seller_snapshot->>'tax_method','soll')='ist'
          THEN CASE WHEN rev.tax_rate=7 THEN '3811' ELSE '3816' END ELSE CASE WHEN rev.tax_rate=7 THEN '3801' ELSE '3806' END END) THEN
      RAISE EXCEPTION 'asset_disposal_sale_evidence_invalid' USING ERRCODE='23514';
    END IF;
    IF inv.net_total>=NEW.residual_book_value THEN residual_number := '4855'; END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.residual_coa_id AND framework='04' AND number=residual_number) THEN
    RAISE EXCEPTION 'asset_disposal_accounts_invalid' USING ERRCODE='23514';
  END IF;
  IF NEW.snapshot IS DISTINCT FROM asset_disposal_snapshot(NEW.tenant_id,NEW.asset_id,NEW.document_id,NEW.sale_invoice_id) THEN
    RAISE EXCEPTION 'asset_disposal_snapshot_invalid' USING ERRCODE='23514';
  END IF;
  FOR leg IN 1..2 LOOP
    SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=CASE WHEN leg=1 THEN NEW.depreciation_booking_id ELSE NEW.residual_booking_id END;
    IF (CASE WHEN leg=1 THEN NEW.depreciation_amount ELSE NEW.residual_book_value END)>0 THEN
      IF b.id IS NULL OR b.status<>'posted' OR b.type<>'entry' OR b.currency<>'EUR' OR b.tax_amount<>0 OR b.tax_rate<>0
        OR b.tax_category<>'exempt-review' OR b.booking_date<>NEW.disposed_at OR COALESCE(b.tax_date,b.booking_date)<>NEW.disposed_at
        OR b.amount<>(CASE WHEN leg=1 THEN NEW.depreciation_amount ELSE NEW.residual_book_value END)
        OR b.coa_id IS DISTINCT FROM (CASE WHEN leg=1 THEN a.depreciation_coa_id ELSE NEW.residual_coa_id END)
        OR b.counter_coa_id IS DISTINCT FROM a.fixed_asset_coa_id
        OR b.posting_kind<>(CASE WHEN leg=1 THEN 'asset-disposal-depreciation' ELSE 'asset-disposal-residual' END)
        OR b.reversal_of IS NOT NULL OR b.reversed_by IS NOT NULL OR b.parent_booking_id IS NOT NULL
        OR b.invoice_id IS NOT NULL OR b.invoice_payment_id IS NOT NULL OR b.invoice_correction_id IS NOT NULL
        OR NOT EXISTS(SELECT 1 FROM booking_documents WHERE tenant_id=NEW.tenant_id AND booking_id=b.id AND document_id=NEW.document_id) THEN
        RAISE EXCEPTION 'asset_disposal_reconciliation_required' USING ERRCODE='23514';
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER asset_disposals_link_guard AFTER INSERT ON asset_disposals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION asset_disposal_link_guard();

-- Separate guard avoids rewriting any applied 0018 function. Also runs after
-- annual AfA insertion, so a same-transaction or restore ordering cannot bypass
-- the closed asset's dated boundary.
CREATE FUNCTION asset_disposal_journal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.posting_kind IN ('asset-disposal-depreciation','asset-disposal-residual') AND NOT EXISTS(
    SELECT 1 FROM asset_disposals WHERE tenant_id=NEW.tenant_id AND CASE WHEN NEW.posting_kind='asset-disposal-depreciation' THEN depreciation_booking_id ELSE residual_booking_id END=NEW.id
  ) THEN RAISE EXCEPTION 'asset_disposal_link_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER bookings_asset_disposal_link_guard AFTER INSERT OR UPDATE ON bookings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION asset_disposal_journal_guard();
CREATE FUNCTION asset_disposed_depreciation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=NEW.tenant_id AND asset_id=NEW.asset_id AND extract(year FROM disposed_at)::integer<=NEW.year) THEN
    RAISE EXCEPTION 'asset_already_disposed' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER asset_depreciations_disposal_guard AFTER INSERT ON asset_depreciations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION asset_disposed_depreciation_guard();

CREATE FUNCTION asset_disposed_parent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=NEW.tenant_id AND asset_id=NEW.parent_id) THEN
    RAISE EXCEPTION 'asset_already_disposed' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER assets_disposed_parent_guard AFTER INSERT ON assets DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION asset_disposed_parent_guard();

CREATE FUNCTION asset_disposal_correction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=NEW.tenant_id AND sale_invoice_id=NEW.original_invoice_id) THEN
    RAISE EXCEPTION 'asset_coordinated_reversal_required' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_corrections_asset_disposal_guard BEFORE INSERT ON invoice_corrections FOR EACH ROW EXECUTE FUNCTION asset_disposal_correction_guard();

CREATE FUNCTION asset_disposal_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  PERFORM journal_lock_tenant(COALESCE(OLD.tenant_id,NEW.tenant_id));
  IF TG_TABLE_NAME='bookings' THEN
    IF TG_OP='INSERT' AND NEW.posting_kind IN ('invoice-revenue','invoice-vat') AND NEW.reversal_of IS NULL
      AND EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=NEW.tenant_id AND sale_invoice_id=NEW.invoice_id) THEN
      RAISE EXCEPTION 'asset_disposal_sale_source_immutable' USING ERRCODE='23514';
    END IF;
    target := CASE WHEN TG_OP='INSERT' THEN NEW.reversal_of ELSE OLD.id END;
    IF target IS NOT NULL AND EXISTS(SELECT 1 FROM asset_disposals d WHERE d.tenant_id=NEW.tenant_id
      AND (d.depreciation_booking_id=target OR d.residual_booking_id=target
        OR EXISTS(SELECT 1 FROM bookings b WHERE b.tenant_id=d.tenant_id AND b.id=target AND b.invoice_id=d.sale_invoice_id AND b.posting_kind IN ('invoice-revenue','invoice-vat')))) THEN
      IF TG_OP='INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.reversed_by IS DISTINCT FROM OLD.reversed_by THEN
        RAISE EXCEPTION 'asset_coordinated_reversal_required' USING ERRCODE='23514';
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME='documents' THEN
    IF EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) THEN
      RAISE EXCEPTION 'asset_disposal_evidence_immutable' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='chart_of_accounts' THEN
    IF ROW(NEW.id,NEW.tenant_id,NEW.number,NEW.framework) IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.number,OLD.framework)
      AND EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=OLD.tenant_id AND residual_coa_id=OLD.id) THEN
      RAISE EXCEPTION 'asset_account_identity_immutable' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='invoices' THEN
    IF NEW.status='cancelled' AND EXISTS(SELECT 1 FROM asset_disposals WHERE tenant_id=OLD.tenant_id AND sale_invoice_id=OLD.id) THEN
      RAISE EXCEPTION 'asset_coordinated_reversal_required' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bookings_asset_disposal_source_guard BEFORE INSERT OR UPDATE ON bookings FOR EACH ROW EXECUTE FUNCTION asset_disposal_source_guard();
CREATE TRIGGER documents_asset_disposal_source_guard BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION asset_disposal_source_guard();
CREATE TRIGGER accounts_asset_disposal_source_guard BEFORE UPDATE ON chart_of_accounts FOR EACH ROW EXECUTE FUNCTION asset_disposal_source_guard();
CREATE TRIGGER invoices_asset_disposal_source_guard BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION asset_disposal_source_guard();
