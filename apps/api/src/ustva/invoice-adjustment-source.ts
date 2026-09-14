import { createHash } from 'node:crypto';
import { readDocumentOriginal } from '../documents/document-storage';
import { sql } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import { isIncomingServiceCase, type UstvaInput } from '../common/tax';

type RecordRow = Record<string, unknown>;
type Source = {
  booking: RecordRow;
  invoice: RecordRow | null;
  correction: RecordRow | null;
  refund: RecordRow | null;
  documents: RecordRow[];
  origins: RecordRow[];
  siblings: RecordRow[];
  debit: RecordRow | null;
  credit: RecordRow | null;
  linked_documents: string[];
  originals_valid: boolean;
};
const adjustment = (kind: string) =>
  kind === 'invoice-refund' || kind === 'invoice-credit-unpaid';
const integer = (v: unknown) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError('unsafe_money_amount');
  return BigInt(n);
};
const sum = (rows: RecordRow[], field: string) =>
  rows.reduce((n, r) => n + integer(r[field]), 0n);

/** All joins bind immutable producer IDs and tenant, never a document-number guess.
 * The transaction-bound executor passed by filings is retained for every read.
 */
export async function attachInvoiceAdjustmentSources<T extends UstvaInput>(
  db: DatabaseService['db'],
  rows: T[],
  tenant: string,
): Promise<T[]> {
  const ids = rows.filter((r) => adjustment(r.posting_kind)).map((r) => r.id);
  if (!ids.length) return rows;
  const result = await db.execute<{ id: string; source: Source }>(sql`
    select b.id, jsonb_build_object(
      'booking', to_jsonb(b),
      'invoice', to_jsonb(i)-array['finalized_pdf_b64','finalized_xml','status','updated_at'],
      'correction', to_jsonb(c)-array['finalized_pdf_b64','finalized_xml'],
      'refund', to_jsonb(f), 'debit', to_jsonb(ca), 'credit', to_jsonb(cc),
      'originals_valid', coalesce(
        i.pdf_sha256=encode(sha256(decode(i.finalized_pdf_b64,'base64')),'hex') and
        i.xml_sha256=encode(sha256(convert_to(i.finalized_xml,'UTF8')),'hex') and
        c.pdf_sha256=encode(sha256(decode(c.finalized_pdf_b64,'base64')),'hex') and
        c.xml_sha256=encode(sha256(convert_to(c.finalized_xml,'UTF8')),'hex'), false),
      'documents', coalesce((select jsonb_agg(to_jsonb(d) order by d.id) from documents d
        where d.tenant_id=b.tenant_id and d.id in (c.document_id,f.document_id)), '[]'::jsonb),
      'linked_documents', coalesce((select jsonb_agg(bd.document_id order by bd.document_id) from booking_documents bd
        where bd.tenant_id=b.tenant_id and bd.booking_id=b.id), '[]'::jsonb),
      'origins', coalesce((select jsonb_agg(to_jsonb(o) order by o.id) from bookings o
        where o.tenant_id=b.tenant_id and o.invoice_id=b.invoice_id
          and o.posting_kind in ('invoice-revenue','invoice-payment')), '[]'::jsonb),
      'siblings', coalesce((select jsonb_agg(to_jsonb(s) order by s.id) from bookings s
        where s.tenant_id=b.tenant_id and s.posting_kind=b.posting_kind and
        ((b.invoice_refund_id is not null and s.invoice_refund_id=b.invoice_refund_id) or
         (b.invoice_refund_id is null and s.invoice_correction_id=b.invoice_correction_id))), '[]'::jsonb)
    ) as source
    from bookings b
    left join invoices i on i.tenant_id=b.tenant_id and i.id=b.invoice_id
    left join invoice_corrections c on c.tenant_id=b.tenant_id and c.id=b.invoice_correction_id
    left join invoice_refunds f on f.tenant_id=b.tenant_id and f.id=b.invoice_refund_id
    left join chart_of_accounts ca on ca.tenant_id=b.tenant_id and ca.id=b.coa_id
    left join chart_of_accounts cc on cc.tenant_id=b.tenant_id and cc.id=b.counter_coa_id
    where b.tenant_id=${tenant} and b.id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  const evidence = new Map<string, UstvaInput['invoice_adjustment_evidence']>();
  for (const row of result.rows) {
    for (const doc of row.source.documents) {
      const bytes =
        typeof doc.path === 'string'
          ? await readDocumentOriginal(
              doc.path,
              tenant,
              Number(doc.bytes),
            ).catch(() => null)
          : null;
      doc.integrity_valid =
        !!bytes &&
        bytes.length === Number(doc.bytes) &&
        createHash('sha256').update(bytes).digest('hex') === doc.content_sha256;
      // Report provenance needs the immutable digest, not an internal storage path.
      delete doc.path;
    }
    evidence.set(row.id, {
      valid: validSource(row.source, tenant),
      source: row.source,
    });
  }
  return rows.map((r) =>
    adjustment(r.posting_kind)
      ? {
          ...r,
          invoice_adjustment_evidence: evidence.get(r.id) ?? {
            valid: false,
            source: null,
          },
        }
      : r,
  );
}

function validSource(s: Source, tenant: string): boolean {
  const b = s.booking,
    i = s.invoice,
    c = s.correction,
    f = s.refund;
  if (!i || !c || !s.originals_valid || !s.debit || !s.credit) return false;
  const objects = [
    b,
    i,
    c,
    s.debit,
    s.credit,
    ...s.origins,
    ...s.siblings,
    ...s.documents,
    ...(f ? [f] : []),
  ];
  if (objects.some((r) => r.tenant_id !== tenant)) return false;
  if (
    b.invoice_id !== i.id ||
    c.original_invoice_id !== i.id ||
    c.legal_ground !== 'agreed_repayment' ||
    b.invoice_correction_id !== c.id ||
    b.document_number !== i.number ||
    b.status !== 'posted' ||
    b.reversal_of ||
    b.currency !== 'EUR' ||
    s.debit.framework !== '04' ||
    s.credit.framework !== '04'
  )
    return false;
  const seller = i.seller_snapshot as RecordRow,
    buyer = i.buyer_snapshot as RecordRow;
  if (
    seller?.country !== 'DE' ||
    buyer?.country !== 'DE' ||
    !['soll', 'ist'].includes(String(seller?.tax_method))
  )
    return false;
  const rate = b.tax_rate == null ? null : Number(b.tax_rate);
  if (
    rate === null ||
    ![7, 19].includes(rate) ||
    b.tax_rate_status !== 'known' ||
    b.tax_category !== 'domestic-sale' ||
    integer(b.amount) >= 0n ||
    integer(b.tax_amount) > 0n
  )
    return false;
  const evidence = (record: RecordRow) =>
    s.documents.some(
      (d) =>
        d.id === record.document_id &&
        d.content_sha256 === record.document_sha256 &&
        /^[0-9a-f]{64}$/.test(String(d.content_sha256)) &&
        d.integrity_valid === true &&
        Number(d.bytes) > 0,
    );
  if (!evidence(c)) return false;
  const effectiveDate = f ? f.refunded_at : c.issue_date;
  if (
    b.booking_date !== effectiveDate ||
    (b.tax_date ?? b.booking_date) !== effectiveDate
  )
    return false;
  const sources = s.origins.filter(
    (o) => o.tax_rate != null && Number(o.tax_rate) === rate,
  );
  if (
    sources.some(
      (o) => o.status !== 'posted' || o.reversal_of || o.invoice_id !== i.id,
    )
  )
    return false;
  const revenue = sources.filter((o) => o.posting_kind === 'invoice-revenue');
  if (revenue.length !== 1) return false;
  if (b.posting_kind === 'invoice-credit-unpaid') {
    const paid = sources.filter(
      (o) =>
        o.posting_kind === 'invoice-payment' &&
        String(o.booking_date) <= String(c.issue_date),
    );
    return (
      !f &&
      !b.invoice_payment_id &&
      s.linked_documents.includes(String(c.document_id)) &&
      s.debit.number === '10000' &&
      b.counter_coa_id === revenue[0].counter_coa_id &&
      s.siblings.filter(
        (o) => o.tax_rate != null && Number(o.tax_rate) === rate,
      ).length === 1 &&
      integer(b.amount) ===
        -(
          integer(revenue[0].amount) -
          sum(paid, 'amount') +
          sum(paid, 'tax_amount')
        ) &&
      integer(b.tax_amount) ===
        -(integer(revenue[0].tax_amount) - sum(paid, 'tax_amount'))
    );
  }
  if (
    !f ||
    f.kind !== 'consideration' ||
    f.invoice_id !== i.id ||
    f.correction_id !== c.id ||
    f.source_payment_id !== b.invoice_payment_id ||
    b.coa_id !== f.bank_coa_id ||
    s.credit.number !== '3500' ||
    !evidence(f) ||
    !s.linked_documents.includes(String(f.document_id)) ||
    String(f.refunded_at) < String(c.issue_date)
  )
    return false;
  const allocations = f.allocations as RecordRow[];
  if (
    !Array.isArray(allocations) ||
    allocations.length !== s.siblings.length ||
    sum(allocations, 'gross') !== integer(f.amount) ||
    sum(s.siblings, 'amount') !== -integer(f.amount)
  )
    return false;
  return allocations.every((a) => {
    const origin = s.origins.find(
      (o) =>
        o.id === a.source_booking_id &&
        o.posting_kind === 'invoice-payment' &&
        o.invoice_payment_id === f.source_payment_id &&
        o.status === 'posted' &&
        !o.reversal_of,
    );
    const legs = s.siblings.filter(
      (o) =>
        o.tax_rate != null &&
        a.rate != null &&
        Number(o.tax_rate) === Number(a.rate),
    );
    return (
      !!origin &&
      origin.invoice_id === i.id &&
      origin.tax_rate != null &&
      a.rate != null &&
      Number(origin.tax_rate) === Number(a.rate) &&
      String(f.refunded_at) >= String(origin.booking_date) &&
      integer(a.gross) > 0n &&
      integer(a.gross) <= integer(origin.amount) &&
      integer(a.net) + integer(a.tax) === integer(a.gross) &&
      legs.length === 1 &&
      integer(legs[0].amount) === -integer(a.gross) &&
      integer(legs[0].tax_amount) === -integer(a.tax)
    );
  });
}

/** A category is an explicit user's legal declaration, not a platform-name heuristic.
 * No document contents are interpreted as proof of supplier/recipient facts.
 */
export async function attachTaxCaseEvidence(
  db: DatabaseService['db'],
  rows: UstvaInput[],
  tenant: string,
): Promise<UstvaInput[]> {
  const ids = rows
    .filter((r) => isIncomingServiceCase(r.tax_category))
    .map((r) => r.id);
  if (!ids.length) return rows;
  const result = await db.execute<{
    booking_id: string;
    document: RecordRow;
  }>(sql`
    select bd.booking_id, to_jsonb(d) as document from booking_documents bd
    join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
    join bookings b on b.tenant_id=bd.tenant_id and b.id=bd.booking_id
    where bd.tenant_id=${tenant} and b.status in ('posted','reversed')
      and bd.booking_id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
    order by bd.booking_id,d.id`);
  const evidence = new Map<string, RecordRow[]>();
  for (const { booking_id, document: doc } of result.rows) {
    const bytes =
      typeof doc.path === 'string'
        ? await readDocumentOriginal(doc.path, tenant, Number(doc.bytes)).catch(
            () => null,
          )
        : null;
    doc.integrity_valid =
      !!bytes &&
      bytes.length === Number(doc.bytes) &&
      createHash('sha256').update(bytes).digest('hex') === doc.content_sha256;
    delete doc.path;
    evidence.set(booking_id, [...(evidence.get(booking_id) ?? []), doc]);
  }
  return rows.map((r) => {
    if (!isIncomingServiceCase(r.tax_category)) return r;
    const documents = evidence.get(r.id) ?? [];
    return {
      ...r,
      tax_case_evidence: {
        valid:
          documents.length > 0 && documents.every((d) => d.integrity_valid),
        documents,
      },
    };
  });
}
