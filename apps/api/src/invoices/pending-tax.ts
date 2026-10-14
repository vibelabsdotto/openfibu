import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { textArray } from '../common/sql-arrays';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertPdfScope,
  berlinDate,
  sellerNumbers,
  SMALL_INVOICE_GROSS,
  type PdfInvoiceSource,
} from './pdf-invoice-policy';
import type { FinalizeInvoiceDto, PendingTaxDto } from './dto';
import {
  assertCompletedPdfScope,
  type ConcretePeriod,
} from './invoice-lifecycle-policy';
import { effectivePeriod } from './service-period';
import { assertMonthlyPdfScope } from './monthly-lifecycle';
import type { readMonthlyLedger } from './monthly-services/persistence';
import type { ServiceItemInput } from './monthly-services/domain';
import type { MonthlyServicesDto } from './dto';

/** Legacy application assertions are retained verbatim; forced rows omit them. */
export interface PendingTax extends Partial<PendingTaxDto> {
  mode?: 'owner_force';
  override_reason_code?: 'missing_seller_tax_id';
  accepted_at: string;
  accepted_by: string;
  completion_due_date: string;
}
export type TaxCompletionStatus =
  | 'not_required'
  | 'needs_supplement'
  | 'needs_transmission'
  | 'transmission_unknown'
  | 'provider_accepted';
export function assertPendingOwner(): void {
  if (currentTenant().role !== 'owner')
    throw new ForbiddenException({ error: 'owner_only' });
}
function validDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= '0001-01-01' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function completionDueDate(end: string): string {
  const date = new Date(end + 'T12:00:00Z');
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 6);
  const last = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
  ).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date.toISOString().slice(0, 10);
}
const fields = [
  'application_date',
  'tax_office',
  'application_reference',
  'application_confirmed',
  'incomplete_invoice_confirmed',
  'service_period_start',
  'service_period_end',
  'completed_single_period_confirmed',
  'idempotency_key',
];
export function pendingTaxFingerprint(dto: FinalizeInvoiceDto): string {
  const canonical = {
    ...(dto.force === true ? { force: true } : {}),
    format: dto.format,
    business_case: dto.business_case,
    recipient_consent: dto.recipient_consent,
    pending_tax: Object.fromEntries(
      Object.entries(dto.pending_tax ?? {}).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    ),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
export function acceptPendingTax(
  source: PdfInvoiceSource & { id?: string },
  dto: PendingTaxDto,
  monthly?: { items: ServiceItemInput[]; request: MonthlyServicesDto },
): PendingTax {
  assertPendingOwner();
  const combined = dto?.service_scope === 'monthly_services';
  if (combined !== Boolean(monthly))
    throw new BadRequestException({
      error: 'pending_tax_service_scope_mismatch',
    });
  const allowed = combined
    ? fields
        .filter(
          (k) =>
            ![
              'service_period_start',
              'service_period_end',
              'completed_single_period_confirmed',
            ].includes(k),
        )
        .concat('service_scope')
    : fields;
  // class-transformer may emit declared but absent undefined fields. They are not JSON input.
  const supplied = Object.keys(dto ?? {}).filter(
    (key) => dto[key as keyof PendingTaxDto] !== undefined,
  );
  if (
    !dto ||
    typeof dto !== 'object' ||
    Array.isArray(dto) ||
    supplied.length !== allowed.length ||
    supplied.some((k) => !allowed.includes(k)) ||
    dto.application_confirmed !== true ||
    dto.incomplete_invoice_confirmed !== true ||
    (!combined && dto.completed_single_period_confirmed !== true) ||
    typeof dto.tax_office !== 'string' ||
    dto.tax_office.trim().length < 3 ||
    dto.tax_office.length > 200 ||
    typeof dto.application_reference !== 'string' ||
    dto.application_reference.trim().length < 3 ||
    dto.application_reference.length > 500 ||
    !isUUID(dto.idempotency_key) ||
    !validDate(dto.application_date) ||
    (!combined &&
      (!validDate(dto.service_period_start) ||
        !validDate(dto.service_period_end)))
  ) {
    throw new BadRequestException({ error: 'invalid_pending_tax' });
  }
  const today = berlinDate();
  if (
    source.issue_date !== today ||
    today < '2026-01-01' ||
    today > '2026-12-31'
  )
    throw new BadRequestException({
      error: 'pending_tax_actual_issue_date_required',
    });
  const start = dto.service_period_start!,
    end = dto.service_period_end!;
  if (
    dto.application_date > today ||
    (!combined &&
      (start < '2025-01-01' ||
        start > end ||
        end > today ||
        start.slice(0, 7) !== end.slice(0, 7) ||
        source.delivery_date !== end))
  )
    throw new BadRequestException({
      error: 'pending_tax_completed_single_period_required',
    });
  if (monthly) {
    assertMonthlyPdfScope(
      { ...source, id: source.id!, pending_tax: dto },
      monthly.items,
      monthly.request,
      true,
      true,
    );
  }
  const due = monthly
    ? monthly.items
        .map((item) => completionDueDate(item.service_period_end))
        .sort()[0]
    : completionDueDate(end);
  if (today > due)
    throw new BadRequestException({
      error: 'pending_tax_completion_deadline_expired',
    });
  const numbers = sellerNumbers(source.seller_snapshot);
  if (
    Object.keys(source.seller_snapshot).some(
      (key) =>
        !['tax_number', 'tax_id'].includes(key) &&
        [
          'taxnumber',
          'taxid',
          'vatid',
          'vatnumber',
          'ustid',
          'ustidnr',
          'umsatzsteuerid',
          'steuernummer',
        ].includes(key.replace(/[^a-z0-9]/gi, '').toLowerCase()),
    )
  )
    throw new BadRequestException({ error: 'unsupported_seller_tax_id_alias' });
  if (numbers.tax_number || numbers.vat_id)
    throw new BadRequestException({ error: 'pending_tax_not_required' });
  if (Number(source.gross_total) <= SMALL_INVOICE_GROSS)
    throw new BadRequestException({ error: 'pending_tax_not_required' });
  if (!monthly) assertPdfScope(source);
  return {
    ...dto,
    accepted_at: new Date().toISOString(),
    accepted_by: currentTenant().email,
    completion_due_date: due,
  };
}
/** No application, consent or completed-service assertion is inferred here. */
export function needsSellerTaxOverride(source: PdfInvoiceSource): boolean {
  const numbers = sellerNumbers(source.seller_snapshot);
  return (
    !numbers.tax_number &&
    !numbers.vat_id &&
    !(
      source.invoice_format === 'pdf' &&
      Number(source.gross_total) <= SMALL_INVOICE_GROSS
    )
  );
}
export function acceptOwnerTaxOverride(
  source: PdfInvoiceSource,
  items: ConcretePeriod[],
): PendingTax | null {
  assertPendingOwner();
  if (!needsSellerTaxOverride(source)) return null;
  if (source.invoice_format !== 'pdf')
    throw new BadRequestException({ error: 'force_requires_pdf' });
  assertCompletedPdfScope(source, items);
  const due = items
    .map((item) =>
      completionDueDate(effectivePeriod(source, item).service_period_end!),
    )
    .sort()[0];
  return {
    mode: 'owner_force',
    override_reason_code: 'missing_seller_tax_id',
    accepted_at: new Date().toISOString(),
    accepted_by: currentTenant().email,
    completion_due_date: due,
  };
}
export interface TaxCompletionDeadline {
  item_id: string;
  kind: 'service' | 'advance';
  basis_date: string;
  control_date: string;
  confirmed: boolean;
}
export function monthlyTaxDeadlines(
  ledger: Awaited<ReturnType<typeof readMonthlyLedger>>,
) {
  const deadlines: TaxCompletionDeadline[] =
    ledger.contract.initial_state.source.items.map((item) => ({
      item_id: item.id,
      kind: 'service',
      basis_date: item.service_period_end,
      control_date: completionDueDate(item.service_period_end),
      confirmed: ledger.events.some(
        (event) =>
          event.command.type === 'complete' &&
          event.command.item_id === item.id,
      ),
    }));
  for (const event of ledger.events) {
    for (const fact of event.tax_facts) {
      if (
        fact.reason === 'advance' &&
        fact.basis > 0 &&
        !deadlines.some(
          (d) =>
            d.kind === 'advance' &&
            d.item_id === fact.item_id &&
            d.basis_date === fact.date,
        )
      )
        deadlines.push({
          item_id: fact.item_id,
          kind: 'advance',
          basis_date: fact.date,
          control_date: completionDueDate(fact.date),
          confirmed: true,
        });
    }
  }
  deadlines.sort(
    (a, b) =>
      a.control_date.localeCompare(b.control_date) ||
      a.item_id.localeCompare(b.item_id) ||
      a.kind.localeCompare(b.kind),
  );
  return {
    tax_completion_deadlines: deadlines,
    tax_completion_due_date: deadlines[0].control_date,
  };
}
export async function pendingTaxRead(
  tx: DbExecutor,
  id: string,
): Promise<{
  tax_completion_status: TaxCompletionStatus;
}> {
  return (await pendingTaxReads(tx, [id])).get(id.toLowerCase())!;
}

/** `pendingTaxRead` for several invoices in one query, keyed by invoice id. */
export async function pendingTaxReads(
  tx: DbExecutor,
  ids: readonly string[],
): Promise<Map<string, { tax_completion_status: TaxCompletionStatus }>> {
  const found = new Map<string, { id: string; status: string | null }>();
  if (ids.length > 0) {
    // At most one supplement per invoice (unique tenant_id, invoice_id).
    const supplements =
      await tx.execute(sql`select s.invoice_id::text as invoice_id, s.id,
    (select coalesce(o.status,case when a.started_at < clock_timestamp()-interval '60 seconds' then 'unknown' else 'sending' end)
      from invoice_tax_supplement_attempts a left join invoice_tax_supplement_outcomes o on o.tenant_id=a.tenant_id and o.attempt_id=a.id
      where a.tenant_id=s.tenant_id and a.supplement_id=s.id order by a.started_at desc,a.id desc limit 1) status
    from invoice_tax_supplements s where s.tenant_id=${tenantId()} and s.invoice_id = any(${textArray(ids)}::uuid[])`);
    for (const row of supplements.rows as Array<{
      invoice_id: string;
      id: string;
      status: string | null;
    }>)
      if (!found.has(row.invoice_id)) found.set(row.invoice_id, row);
  }
  return new Map(
    ids.map((id) => [
      id.toLowerCase(),
      pendingTaxStatus(found.get(id.toLowerCase())),
    ]),
  );
}

function pendingTaxStatus(
  supplement: { id: string; status: string | null } | undefined,
): { tax_completion_status: TaxCompletionStatus } {
  return {
    tax_completion_status: !supplement
      ? 'needs_supplement'
      : supplement.status === 'smtp_accepted'
        ? 'provider_accepted'
        : ['unknown', 'sending'].includes(supplement.status ?? '')
          ? 'transmission_unknown'
          : 'needs_transmission',
  };
}
