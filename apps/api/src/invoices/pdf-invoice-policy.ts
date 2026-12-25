import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';

/** As printed on the notices: 123/456/78901, 123/4567/8901 (Nordrhein-Westfalen),
 * 12345/67890 (Baden-Württemberg) or with spaces; otherwise the 13 digits of ELSTER. */
export const TAX_NUMBER_RE =
  /^(?:\d{2,3}[/ ]\d{3,4}[/ ]\d{4,5}|\d{5}[/ ]\d{5}|\d{13})$/;
export const VAT_ID_RE = /^DE\d{9}$/;
export const SMALL_INVOICE_GROSS = 2500000;
/** Explicit issuance choice for an outgoing EU B2B service whose recipient
 * owes the tax (§ 3a Abs. 2, § 13b Abs. 1 und 5 UStG), PDF or ZUGFeRD. It is
 * frozen as `document_settings.tax_regime = 'reverse_charge_eu'`; the facts
 * are checked in eu-reverse-charge.ts. */
export const EU_REVERSE_CHARGE = 'eu-reverse-charge';
export function isEuReverseCharge(source: {
  document_settings?: { tax_regime?: string | null } | null;
}): boolean {
  return source.document_settings?.tax_regime === 'reverse_charge_eu';
}
/** Issued under § 19 UStG; the facts are checked in small-business.ts. */
export function isSmallBusiness(source: {
  document_settings?: unknown;
}): boolean {
  return (
    (source.document_settings as { tax_regime?: unknown } | null | undefined)
      ?.tax_regime === 'small_business'
  );
}
/** § 19 Abs. 1 UStG frees supplies made in Germany, whoever the customer is.
 * Where the supply is made stays the issuer's explicit statement. */
export function isDomesticSmallBusinessSupply(source: {
  document_settings?: unknown;
}): boolean {
  return (
    isSmallBusiness(source) &&
    (source.document_settings as { place_of_supply?: unknown })
      .place_of_supply === 'domestic'
  );
}
/** § 34a UStDV: a small business may always issue a non-electronic invoice,
 * so the transition period of § 27 Abs. 38 UStG does not limit it. */
export function pdfTransitionApplies(source: {
  gross_total: unknown;
  document_settings?: unknown;
}): boolean {
  return (
    Number(source.gross_total) > SMALL_INVOICE_GROSS && !isSmallBusiness(source)
  );
}
/** The PDF business-case opt-in is still required; absence is not foreign-country permission. */
export function allowsMissingBuyer(source: {
  invoice_format?: unknown;
  pdf_business_case?: unknown;
  pdf_recipient_consent?: unknown;
  gross_total?: unknown;
  seller_snapshot?: unknown;
  buyer_snapshot?: unknown;
  document_settings?: unknown;
}): boolean {
  const seller = source.seller_snapshot as Record<string, unknown> | undefined;
  const buyer = source.buyer_snapshot as Record<string, unknown> | undefined;
  const settings = source.document_settings as
    Record<string, unknown> | undefined;
  return (
    source.invoice_format === 'pdf' &&
    source.pdf_business_case === 'domestic-standard' &&
    source.pdf_recipient_consent === true &&
    Number(source.gross_total) > 0 &&
    Number(source.gross_total) <= SMALL_INVOICE_GROSS &&
    seller?.country === 'DE' &&
    (buyer?.country == null ||
      buyer.country === '' ||
      buyer.country === 'DE') &&
    (settings?.currency == null || settings.currency === 'EUR') &&
    (settings?.tax_regime == null ||
      settings.tax_regime === 'domestic' ||
      isSmallBusiness(source)) &&
    [seller?.currency, buyer?.currency].every(
      (c) => c === undefined || c === 'EUR',
    )
  );
}
export function berlinDate(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
export interface PdfInvoiceSource {
  document_settings?: import('./document-settings').DocumentSettings | null;
  document_type: string | null;
  invoice_format?: string;
  pdf_business_case?: string | null;
  pdf_recipient_consent?: boolean;
  seller_snapshot: Record<string, unknown>;
  buyer_snapshot: Record<string, unknown>;
  gross_total: number | string | null;
  issue_date: string | null;
  delivery_date: string | null;
  service_period_start?: string | null;
  service_period_end?: string | null;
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
    (source.buyer_snapshot.country !== 'DE' &&
      !allowsMissingBuyer(source) &&
      !isDomesticSmallBusinessSupply(source)) ||
    [source.seller_snapshot.currency, source.buyer_snapshot.currency].some(
      (c) => c !== undefined && c !== 'EUR',
    ) ||
    !Number.isSafeInteger(Number(source.gross_total)) ||
    Number(source.gross_total) <= 0 ||
    !source.issue_date ||
    !source.delivery_date ||
    source.issue_date > today
  ) {
    throw new BadRequestException({ error: 'unsupported_pdf_business_case' });
  }
  if (
    pdfTransitionApplies(source) &&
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
    if (source.pdf_business_case === EU_REVERSE_CHARGE) {
      // No e-invoice obligation for a recipient abroad (§ 14 Abs. 2 UStG);
      // the reverse-charge facts were checked when the original was issued.
      if (!isEuReverseCharge(source) || source.pdf_recipient_consent !== false)
        throw new ConflictException({ error: 'invoice_original_corrupt' });
    } else assertPdfScope(source, berlinDate(), false);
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
