import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  assertInvoiceOriginal,
  assertPdfScope,
  berlinDate,
  SMALL_INVOICE_GROSS,
  allowsMissingBuyer,
  verifiedInvoicePdf,
  type PdfInvoiceSource,
} from './pdf-invoice-policy';
import { isDate } from './required-fields/errors';
import { effectivePeriod } from './service-period';

export interface ConcretePeriod {
  service_period_start?: string | null;
  service_period_end?: string | null;
}

/** Validate persisted SCALE=4 without turning a missing value into zero. */
export function storedMinor(value: unknown): unknown {
  return typeof value === 'string' && /^-?\d+$/.test(value)
    ? Number(value)
    : value;
}

/** Planned periods cannot realize an ordinary receivable; dates never create a completion event. */
export function assertOrdinaryTiming(
  source: import('./service-period').ServicePeriodInput,
  items: ConcretePeriod[],
): void {
  const periods = items.map((item) => effectivePeriod(source, item));
  const today = berlinDate();
  if (
    !periods.length ||
    periods.some(
      (item) =>
        !isDate(item.service_period_start) ||
        !isDate(item.service_period_end) ||
        item.service_period_start > item.service_period_end,
    )
  )
    throw new BadRequestException({ error: 'missing_service_timing' });
  if (periods.some((item) => item.service_period_end! > today))
    throw new BadRequestException({
      error: 'future_service_requires_monthly_workflow',
    });
}
/** PDF form/tax/consent gates do not impose an identical period on every item. */
export function assertCompletedPdfScope(
  source: PdfInvoiceSource,
  items: ConcretePeriod[],
  checkDeadline = true,
): void {
  items = items.map((item) => ({ ...item, ...effectivePeriod(source, item) }));
  const today = berlinDate();
  assertOrdinaryTiming(source, items);
  const first = items[0];
  if (
    !first ||
    items.some(
      (item) =>
        !isDate(item.service_period_start) ||
        !isDate(item.service_period_end) ||
        item.service_period_start > item.service_period_end ||
        item.service_period_end > today,
    )
  )
    throw new BadRequestException({ error: 'unsupported_pdf_business_case' });
  if (source.delivery_date !== null)
    assertPdfScope(source, today, checkDeadline);
  // Structured periods replace only the global date requirement, not the other format gates.
  if (
    source.document_type !== 'invoice' ||
    source.pdf_business_case !== 'domestic-standard' ||
    source.pdf_recipient_consent !== true ||
    source.seller_snapshot.country !== 'DE' ||
    (source.buyer_snapshot.country !== 'DE' && !allowsMissingBuyer(source)) ||
    [source.seller_snapshot.currency, source.buyer_snapshot.currency].some(
      (c) => c !== undefined && c !== 'EUR',
    ) ||
    !isDate(source.issue_date) ||
    source.issue_date > today ||
    !Number.isSafeInteger(Number(source.gross_total)) ||
    Number(source.gross_total) <= 0
  )
    throw new BadRequestException({ error: 'unsupported_pdf_business_case' });
  if (
    Number(source.gross_total) > SMALL_INVOICE_GROSS &&
    (source.issue_date < '2025-01-01' ||
      source.issue_date > '2026-12-31' ||
      items.some(
        (item) =>
          item.service_period_start! < '2025-01-01' ||
          item.service_period_end! > '2026-12-31',
      ) ||
      (checkDeadline && today > '2026-12-31'))
  )
    throw new BadRequestException({ error: 'pdf_transition_expired' });
}

export function assertCompletedOriginal(
  source: PdfInvoiceSource,
  items: ConcretePeriod[],
): void {
  if (source.invoice_format !== 'pdf' || source.delivery_date !== null) {
    assertInvoiceOriginal(source);
    return;
  }
  verifiedInvoicePdf(source);
  assertCompletedPdfScope(source, items, false);
  if (source.finalized_xml !== null || source.xml_sha256 !== null)
    throw new ConflictException({ error: 'invoice_original_corrupt' });
}
