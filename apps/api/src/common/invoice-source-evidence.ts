import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { BookingEvidenceDb } from './booking-evidence';
import { textArray } from './sql-arrays';
import {
  EU_REVERSE_CHARGE,
  isEuReverseCharge,
} from '../invoices/pdf-invoice-policy';

/** Validate archived bytes using the same-tenant original's explicit format.
 * A correction has no independent format fields; null XML alone is not consent. */
export function validInvoiceOriginal(
  row: Record<string, unknown>,
  original: Record<string, unknown> = row,
): boolean {
  if (row.tenant_id !== original.tenant_id) return false;
  if (row !== original && row.original_invoice_id !== original.id) return false;
  const pdf =
    typeof row.finalized_pdf_b64 === 'string'
      ? Buffer.from(row.finalized_pdf_b64, 'base64')
      : Buffer.alloc(0);
  if (
    !pdf.length ||
    createHash('sha256').update(pdf).digest('hex') !== row.pdf_sha256
  )
    return false;
  if (original.invoice_format === 'pdf')
    return (
      original.document_type === 'invoice' &&
      ((original.pdf_business_case === 'domestic-standard' &&
        original.pdf_recipient_consent === true) ||
        (original.pdf_business_case === EU_REVERSE_CHARGE &&
          original.pdf_recipient_consent === false &&
          isEuReverseCharge(original))) &&
      row.finalized_xml === null &&
      row.xml_sha256 === null
    );
  const xml =
    typeof row.finalized_xml === 'string'
      ? Buffer.from(row.finalized_xml, 'utf8')
      : Buffer.alloc(0);
  return (
    !!xml.length &&
    createHash('sha256').update(xml).digest('hex') === row.xml_sha256
  );
}

export interface OrdinaryAdvanceEvidence {
  booking_id: string;
  invoice_id: string;
  invoice_payment_id: string;
}

/** Technical advance legs inherit the issued original and an actual payment's
 * provenance. They do not turn that invoice into evidence of the bank receipt.
 * Use this reader for posting, controls and closing-source collection alike. */
export async function ordinaryAdvanceEvidence(
  tx: BookingEvidenceDb,
  tenant: string,
  bookingIds: readonly string[] | null = null,
): Promise<Map<string, OrdinaryAdvanceEvidence>> {
  const result =
    await tx.execute(sql`select b.id as booking_id,b.invoice_id,b.invoice_payment_id,to_jsonb(i) as original
    from bookings b
    join invoices i on i.tenant_id=b.tenant_id and i.id=b.invoice_id and i.status<>'draft'
    join invoice_payments p on p.tenant_id=b.tenant_id and p.id=b.invoice_payment_id and p.invoice_id=b.invoice_id
    join invoice_items item on item.tenant_id=b.tenant_id and item.invoice_id=b.invoice_id and item.id::text=b.tax_context->'invoice_service'->>'item_id'
    where b.tenant_id=${tenant} ${bookingIds ? sql`and b.id=any(${textArray(bookingIds)}::uuid[])` : sql``}
      and b.posting_kind in ('invoice-advance','invoice-advance-settlement','invoice-advance-vat')
      and b.tax_context->'invoice_service'->>'version'='ordinary-service-v1'
      and b.journal_draft_version='period-lock-v1' and b.reversal_of is null
      and exists(select 1 from audit_events a where a.tenant_id=b.tenant_id and a.entity='booking' and a.entity_id=b.id and a.action=b.posting_kind
        and a.after->'tax_context'=b.tax_context and a.after->>'invoice'=b.invoice_id::text
        and a.after->>'payment'=b.invoice_payment_id::text and a.after->>'date'=b.booking_date::text
        and a.after->>'debit'=b.coa_id::text and a.after->>'credit'=b.counter_coa_id::text
        and (a.after->>'amount')::numeric=b.amount and (a.after->>'tax')::numeric=b.tax_amount)`);
  return new Map(
    (
      result.rows as Array<
        OrdinaryAdvanceEvidence & { original: Record<string, unknown> }
      >
    )
      .filter((row) => validInvoiceOriginal(row.original))
      .map((row) => [
        row.booking_id,
        {
          booking_id: row.booking_id,
          invoice_id: row.invoice_id,
          invoice_payment_id: row.invoice_payment_id,
        },
      ]),
  );
}
