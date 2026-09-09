import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export const TAX_NUMBER_RE = /^(?:\d{2,3}\/\d{3}\/\d{4,5}|\d{13})$/;
export const VAT_ID_RE = /^DE\d{9}$/;
export const SMALL_INVOICE_GROSS = 2500000;
export function berlinDate(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
export interface PdfInvoiceSource {
  document_type: string | null;
  invoice_format?: string;
  pdf_business_case?: string | null;
  pdf_recipient_consent?: boolean;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  gross_total: number | string;
  issue_date: string | null;
  delivery_date: string | null;
  finalized_pdf_b64: string | null;
  finalized_xml: string | null;
  pdf_sha256: string | null;
  xml_sha256: string | null;
}
/** Values are never normalized: presence is distinct from validity. */
export function sellerNumbers(seller: Record<string, unknown>) {
  const tax = seller.tax_number;
  const vat = seller.tax_id;
  for (const [value, re] of [
    [tax, TAX_NUMBER_RE],
    [vat, VAT_ID_RE],
  ] as const) {
    if (
      value !== undefined &&
      value !== null &&
      value !== '' &&
      (typeof value !== 'string' || !re.test(value))
    ) {
      throw new BadRequestException({ error: 'invalid_seller_tax_id' });
    }
  }
  // Alternate legacy spellings cannot silently disappear in the PDF path.
  for (const key of ['vat_id', 'ust_id', 'ustid', 'steuernummer']) {
    if (
      seller[key] !== undefined &&
      seller[key] !== null &&
      seller[key] !== '' &&
      seller[key] !== seller[key === 'steuernummer' ? 'tax_number' : 'tax_id']
    ) {
      throw new BadRequestException({
        error: 'unsupported_seller_tax_id_alias',
      });
    }
  }
  return {
    tax_number: typeof tax === 'string' ? tax : '',
    vat_id: typeof vat === 'string' ? vat : '',
  };
}
export function assertPdfScope(
  source: PdfInvoiceSource,
  today = berlinDate(),
  checkDeadline = true,
): void {
  if (
    source.document_type !== 'invoice' ||
    source.pdf_business_case !== 'domestic-standard' ||
    source.pdf_recipient_consent !== true ||
    source.seller_snapshot.country !== 'DE' ||
    source.buyer_snapshot.country !== 'DE' ||
    [source.seller_snapshot.currency, source.buyer_snapshot.currency].some(
      (c) => c !== undefined && c !== 'EUR',
    ) ||
    !Number.isSafeInteger(Number(source.gross_total)) ||
    Number(source.gross_total) <= 0 ||
    !source.issue_date ||
    !source.delivery_date ||
    source.issue_date > today ||
    source.delivery_date > today
  ) {
    throw new BadRequestException({ error: 'unsupported_pdf_business_case' });
  }
  if (
    Number(source.gross_total) > SMALL_INVOICE_GROSS &&
    (source.issue_date < '2025-01-01' ||
      source.issue_date > '2026-12-31' ||
      source.delivery_date < '2025-01-01' ||
      source.delivery_date > '2026-12-31' ||
      (checkDeadline && today > '2026-12-31'))
  ) {
    throw new BadRequestException({ error: 'pdf_transition_expired' });
  }
}
export function verifiedInvoicePdf(
  source: Pick<PdfInvoiceSource, 'finalized_pdf_b64' | 'pdf_sha256'>,
): Buffer {
  if (!source.finalized_pdf_b64 || !source.pdf_sha256)
    throw new ConflictException({ error: 'invoice_original_missing' });
  const bytes = Buffer.from(source.finalized_pdf_b64, 'base64');
  if (
    !bytes.length ||
    createHash('sha256').update(bytes).digest('hex') !== source.pdf_sha256
  )
    throw new ConflictException({ error: 'invoice_original_corrupt' });
  return bytes;
}
export function assertInvoiceOriginal(source: PdfInvoiceSource): void {
  verifiedInvoicePdf(source);
  if (source.invoice_format === 'pdf') {
    assertPdfScope(source, berlinDate(), false);
    if (source.finalized_xml !== null || source.xml_sha256 !== null)
      throw new ConflictException({ error: 'invoice_original_corrupt' });
  } else {
    if (!source.finalized_xml || !source.xml_sha256)
      throw new ConflictException({ error: 'invoice_original_missing' });
    if (
      createHash('sha256').update(source.finalized_xml).digest('hex') !==
      source.xml_sha256
    )
      throw new ConflictException({ error: 'invoice_original_corrupt' });
  }
}
