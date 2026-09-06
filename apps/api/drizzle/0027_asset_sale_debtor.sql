-- Reconcile the disposal guard with the real invoice writer's debtor 10000.
-- Retain the supported 1200 control account and every other source invariant.
-- Applied 0023 remains unchanged. No journal or historical source is rewritten.

CREATE OR REPLACE FUNCTION asset_disposal_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
      OR NOT EXISTS(SELECT 1 FROM chart_of_accounts WHERE tenant_id=NEW.tenant_id AND id=rev.coa_id AND framework='04' AND number IN ('1200','10000'))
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

DO $search_path$
BEGIN
  EXECUTE format('ALTER FUNCTION asset_disposal_link_guard() SET search_path TO %I, pg_catalog, pg_temp', current_schema());
END;
$search_path$;
