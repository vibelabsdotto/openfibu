import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { DbExecutor } from '../common/audit';
import { textArray } from '../common/sql-arrays';
import { currentTenant, tenantId } from '../common/tenant';
import type { AuthContext } from '../auth/auth.types';
import { readDocumentOriginal } from '../documents/document-storage';
import { assertTaxSupplementWrite } from './invoice-write-policy';
import {
  berlinDate,
  sellerNumbers,
  SMALL_INVOICE_GROSS,
  verifiedInvoicePdf,
  type PdfInvoiceSource,
} from './pdf-invoice-policy';
import {
  createContract,
  MonthlyServiceError,
  type ServiceItemInput,
  type MonthlyState,
} from './monthly-services/domain';
import type { EvidenceInput } from './monthly-services/persistence';
import type { InvoiceShape } from './invoices.service';
import type {
  MonthlyServicesDto,
  ServiceEvidenceDto,
  ServiceCommandDto,
} from './dto';
import { isDate } from './required-fields/errors';

/** Existing posting contract: validated explicit method, otherwise the configured product default Soll. */
export function invoiceTaxMethod(
  seller: Record<string, unknown>,
): 'soll' | 'ist' {
  const method = seller.tax_method ?? 'soll';
  if (method !== 'soll' && method !== 'ist')
    throw new BadRequestException({ error: 'invalid_tax_method' });
  return method;
}
export function monthlyContext(auth?: AuthContext) {
  const ctx = currentTenant();
  if (ctx.role !== 'owner')
    throw new ForbiddenException({ error: 'owner_only' });
  if (auth) {
    assertTaxSupplementWrite(auth);
    if (auth.tenantId !== ctx.tenantId || auth.email !== ctx.email)
      throw new ForbiddenException({ error: 'invalid_tenant_context' });
  }
  return { tenant_id: ctx.tenantId, actor: ctx.email };
}
export async function monthlyBoundary<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof HttpException) throw error;
    let cause: unknown = error;
    for (let i = 0; i < 4 && cause && typeof cause === 'object'; i++) {
      if (cause instanceof MonthlyServiceError) {
        const body = {
          error: cause.code,
          ...(cause.field ? { field: cause.field } : {}),
        };
        if (cause.code === 'monthly_contract_not_found')
          throw new NotFoundException(body);
        if (
          [
            'idempotency_conflict',
            'bank_already_allocated',
            'period_locked',
            'monthly_event_integrity_failure',
            'invoice_cancelled',
          ].includes(cause.code)
        )
          throw new ConflictException(body);
        throw new BadRequestException(body);
      }
      const db = cause as { code?: string; cause?: unknown };
      if (db.code && /^(?:23|40|P0)/.test(db.code))
        throw new ConflictException({ error: 'monthly_service_conflict' });
      cause = db.cause;
    }
    throw error;
  }
}
/** `isMonthlyInvoice` for several invoices in one query (lowercase ids). */
export async function monthlyInvoiceIds(
  tx: DbExecutor,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const result = await tx.execute(
    sql`select invoice_id::text as invoice_id from invoice_service_contracts where tenant_id=${tenantId()} and invoice_id = any(${textArray(ids)}::uuid[])`,
  );
  return new Set(
    (result.rows as Array<{ invoice_id: string }>).map((r) => r.invoice_id),
  );
}
export async function isMonthlyInvoice(
  tx: DbExecutor,
  id: string,
): Promise<boolean> {
  return (
    (
      await tx.execute(
        sql`select invoice_id from invoice_service_contracts where tenant_id=${tenantId()} and invoice_id=${id}`,
      )
    ).rows.length > 0
  );
}
export async function loadServiceEvidence(
  tx: DbExecutor,
  input: ServiceEvidenceDto,
): Promise<EvidenceInput> {
  if (
    !input ||
    typeof input.document_id !== 'string' ||
    typeof input.reason !== 'string'
  )
    throw new BadRequestException({ error: 'evidence_invalid' });
  const rows = await tx.execute(
    sql`select path,bytes,content_sha256 from documents where tenant_id=${tenantId()} and id=${input.document_id} and kind<>'invoice_attachment' and path<>'' for share`,
  );
  const row = rows.rows[0] as
    | { path: string; bytes: string | number; content_sha256: string }
    | undefined;
  if (!row) throw new BadRequestException({ error: 'evidence_invalid' });
  let bytes: Buffer;
  try {
    bytes = await readDocumentOriginal(row.path);
  } catch {
    throw new BadRequestException({ error: 'evidence_invalid' });
  }
  if (
    !bytes.length ||
    bytes.length !== Number(row.bytes) ||
    createHash('sha256').update(bytes).digest('hex') !== row.content_sha256
  )
    throw new BadRequestException({ error: 'evidence_invalid' });
  return {
    document_id: input.document_id,
    reason: input.reason,
    content_base64: bytes.toString('base64'),
  };
}
/** No synthetic delivery date: structured item periods are the monthly business-case gate. */
export function assertMonthlyPdfScope(
  source: PdfInvoiceSource & {
    id: string;
    pending_tax?: { service_scope?: unknown } | null;
  },
  items: ServiceItemInput[],
  request?: MonthlyServicesDto,
  deadline = true,
  pendingTaxApproved = false,
): void {
  if (
    source.pending_tax &&
    (!pendingTaxApproved ||
      source.pending_tax.service_scope !== 'monthly_services')
  )
    throw new BadRequestException({
      error: 'pending_tax_service_scope_mismatch',
    });
  const today = berlinDate();
  if (
    source.document_type !== 'invoice' ||
    source.invoice_format !== 'pdf' ||
    source.pdf_business_case !== 'domestic-standard' ||
    source.pdf_recipient_consent !== true ||
    source.seller_snapshot.country !== 'DE' ||
    source.buyer_snapshot.country !== 'DE' ||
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
    source.delivery_date !== null &&
    (!isDate(source.delivery_date) || source.delivery_date > today)
  )
    throw new BadRequestException({ error: 'unsupported_pdf_business_case' });
  const numbers = sellerNumbers(source.seller_snapshot);
  if (Number(source.gross_total) > SMALL_INVOICE_GROSS) {
    if (
      !numbers.tax_number &&
      !numbers.vat_id &&
      !(
        pendingTaxApproved &&
        source.pending_tax?.service_scope === 'monthly_services'
      )
    )
      throw new BadRequestException({ error: 'missing_seller_tax_id' });
    if (
      source.issue_date < '2025-01-01' ||
      source.issue_date > '2026-12-31' ||
      items.some(
        (i) =>
          i.service_period_start < '2025-01-01' ||
          i.service_period_end > '2026-12-31',
      ) ||
      (deadline && today > '2026-12-31')
    )
      throw new BadRequestException({ error: 'pdf_transition_expired' });
  }
  createContract({
    invoice_id: source.id,
    issue_date: source.issue_date,
    currency: 'EUR',
    tax_method:
      typeof source.seller_snapshot.tax_method === 'string'
        ? source.seller_snapshot.tax_method
        : '',
    domestic_monthly_service_confirmed: request
      ? request.domestic_monthly_service_confirmed
      : true,
    separately_agreed_periods_confirmed: request
      ? request.separately_agreed_periods_confirmed
      : true,
    items,
  });
}
export function assertMonthlyOriginal(
  source: PdfInvoiceSource & { id: string },
  items: ServiceItemInput[],
  pendingTaxApproved = false,
): void {
  verifiedInvoicePdf(source);
  assertMonthlyPdfScope(source, items, undefined, false, pendingTaxApproved);
  if (source.finalized_xml !== null || source.xml_sha256 !== null)
    throw new ConflictException({ error: 'invoice_original_corrupt' });
}
/** Persisted registration, not a JSON flag, authorizes historical monthly mutations. */
export async function assertRegisteredMonthlyOriginal(
  tx: DbExecutor,
  source: PdfInvoiceSource & {
    id: string;
    pending_tax?: { service_scope?: unknown } | null;
  },
  items?: ServiceItemInput[],
  checkDeadline = false,
): Promise<void> {
  if (!items) {
    const rows = await tx.execute(
      sql`select * from invoice_items where tenant_id=${tenantId()} and invoice_id=${source.id} order by position,id`,
    );
    items = serviceItems(rows.rows as Parameters<typeof serviceItems>[0]);
  }
  const expected = createContract({
    invoice_id: source.id,
    issue_date: source.issue_date!,
    currency: 'EUR',
    tax_method: source.seller_snapshot.tax_method as string,
    domestic_monthly_service_confirmed: true,
    separately_agreed_periods_confirmed: true,
    items,
  });
  const registration =
    await tx.execute(sql`select id from invoice_service_contracts
    where tenant_id=${tenantId()} and invoice_id=${source.id} and initial_state=${JSON.stringify(expected)}::jsonb`);
  if (registration.rows.length !== 1)
    throw new ConflictException({
      error: 'monthly_original_registration_mismatch',
    });
  assertMonthlyOriginal(source, items, true);
  if (checkDeadline)
    assertMonthlyPdfScope(source, items, undefined, true, true);
}
export function serviceItems(
  items: Array<{
    id: string;
    position: number;
    description: string;
    quantity: string | number | null;
    net_price: string | number | null;
    tax_rate: string | number | null;
    service_period_start?: string | null;
    service_period_end?: string | null;
  }>,
): ServiceItemInput[] {
  if (
    items.some(
      (i) => i.quantity === null || i.net_price === null || i.tax_rate === null,
    )
  )
    throw new BadRequestException({ error: 'incomplete_monthly_items' });
  return items.map((i) => ({
    id: i.id,
    position: i.position,
    description: i.description,
    quantity: String(i.quantity),
    net_price: Number(i.net_price),
    tax_rate: String(i.tax_rate),
    service_period_start: i.service_period_start ?? '',
    service_period_end: i.service_period_end ?? '',
  }));
}
export function invoicePeriodView(
  invoice: InvoiceShape,
  completed?: Set<string>,
): InvoiceShape {
  const english = invoice.document_settings?.language === 'en';
  const date = (value: string) =>
    english ? value : value.split('-').reverse().join('.');
  const month = invoice.document_settings?.service_timing?.month;
  const inheritedTiming =
    invoice.document_settings?.service_timing?.mode === 'month' &&
    month &&
    /^\d{4}-(0[1-9]|1[0-2])$/.test(month)
      ? `${english ? 'Service month' : 'Leistungsmonat'}: ${new Intl.DateTimeFormat(
          english ? 'en-GB' : 'de-DE',
          {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
          },
        ).format(new Date(`${month}-01T00:00:00Z`))}`
      : invoice.document_settings?.service_timing?.mode === 'issue_date' &&
          invoice.issue_date
        ? `${english ? 'Service date equals invoice date' : 'Leistungsdatum entspricht Rechnungsdatum'}: ${date(invoice.issue_date)}`
        : '';
  return {
    ...invoice,
    items: invoice.items.map((item) => ({
      ...item,
      description:
        item.service_period_start && item.service_period_end
          ? `${item.description}\n${completed ? (completed.has(item.id) ? 'Abgeschlossene Monatsleistung' : 'Vorausabrechnung, voraussichtlicher Leistungszeitraum') : english ? 'Service period' : 'Leistungszeitraum'}: ${date(item.service_period_start)} ${english ? 'to' : 'bis'} ${date(item.service_period_end)}`
          : inheritedTiming &&
              item.service_period_start == null &&
              item.service_period_end == null &&
              !item.description.endsWith(`\n${inheritedTiming}`)
            ? `${item.description}\n${inheritedTiming}`
            : item.description,
    })),
  };
}
export function assertServiceCommand(command: ServiceCommandDto) {
  const fields: Record<string, string[]> = {
    receipt: ['allocations'],
    complete: ['item_id', 'completed_confirmed'],
    cancel: ['item_id', 'nonperformance_confirmed'],
    refund: ['item_id', 'source_event_id', 'gross'],
  };
  if (
    !command ||
    !fields[command.type] ||
    Object.entries(command).some(
      ([k, value]) =>
        value !== undefined &&
        !['type', 'date', ...fields[command.type]].includes(k),
    )
  )
    throw new BadRequestException({ error: 'unsupported_monthly_command' });
}
export function monthlyBalances(state: MonthlyState) {
  const sum = (values: number[]) => {
    const n = values.reduce((s, v) => s + BigInt(v), 0n);
    const result = Number(n);
    if (!Number.isSafeInteger(result))
      throw new ConflictException({ error: 'monthly_amount_overflow' });
    return result;
  };
  return {
    remaining: sum(
      state.items.filter((i) => !i.cancelled).map((i) => i.gross - i.received),
    ),
    requested: sum(
      state.items
        .filter((i) => !i.cancelled && !i.completed)
        .map((i) => i.gross - i.received),
    ),
    recognized: sum(
      state.items
        .filter((i) => !i.cancelled && i.completed)
        .map((i) => i.gross - i.received),
    ),
    refund_due:
      sum(state.items.filter((i) => i.cancelled).map((i) => i.received)) -
      sum(
        state.receipts
          .filter((r) =>
            state.items.some((i) => i.id === r.item_id && i.cancelled),
          )
          .map((r) => r.refunded),
      ),
  };
}
