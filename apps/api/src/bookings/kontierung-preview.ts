import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { DbExecutor } from '../common/audit';
import { assertWorkflowRecordActive } from '../common/workflow-removal';
import { readBookingOriginal } from '../common/booking-evidence';
import { taxCaseIssues, type TaxFields } from '../common/tax-cases';
import { taxFromNet, toEur, toMinor } from '../money';
import { taxInput } from './tax-input';
import {
  projectedBankEffect,
  readBankAllocation,
  type BankAllocation,
  type ProjectedBankEffect,
} from './bank-allocation';

export interface KontierungAccount {
  id: string;
  number: string;
  name: string;
  framework: string;
}
export interface KontierungIssue {
  code: string;
  message: string;
}
export interface KontierungAccountPair {
  coa_id: string;
  counter_coa_id: string;
  amount: number;
  amount_eur: string;
}
export interface KontierungDraft extends TaxFields {
  amount: number;
  tax_amount: number;
  currency: string;
  booking_date: string;
  tax_date: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  notes: string;
  posting_kind: 'manual' | 'payment';
  document_id: string | null;
}
export interface KontierungPreview {
  bank_id: string;
  fingerprint: string;
  draft: KontierungDraft;
  effect: {
    amount: number;
    amount_eur: string;
    tax_amount: number;
    tax_amount_eur: string;
    currency: string;
    bank_effect: number;
    tax_components_expected: boolean;
  };
  accounts: {
    debit: KontierungAccount | null;
    credit: KontierungAccount | null;
    bank: KontierungAccount | null;
  };
  positions: KontierungAccountPair[];
  can_save: boolean;
  blocking_issues: KontierungIssue[];
  warning_issues: KontierungIssue[];
  tax: TaxFields;
}
export interface KontierungPositionInput {
  coa_id: string;
  counter_coa_id: string;
  amount_eur?: string | number;
  amount?: number;
  tax_category?: string | null;
  tax_subcase?: string | null;
  tax_rate_status?: TaxFields['tax_rate_status'];
  tax_rate?: string | number | null;
  input_tax_deduction?: TaxFields['input_tax_deduction'];
  input_tax_deduction_percent?: number | null;
  input_tax_deduction_basis?: string | null;
  input_tax_deduction_reason?: string | null;
  tax_context?: Record<string, unknown>;
  notes?: string;
}
export interface KontierungPreviewInput extends Omit<
  KontierungPositionInput,
  'coa_id' | 'counter_coa_id'
> {
  bank_id: string;
  coa_id?: string | null;
  counter_coa_id?: string | null;
  booking_date?: string;
  tax_date?: string | null;
  document_id?: string | null;
  posting_kind?: 'manual' | 'payment';
  positions?: KontierungPositionInput[];
}
export const KONTIERUNG_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORE = [
  'domestic-sale',
  'domestic-purchase',
  'rc-incoming-eu-service',
  'rc-incoming-foreign-service',
];
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export function kontierungDigest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}
function date(value: unknown, field: string): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException({ error: 'bad_request', field });
  return value;
}
function amount(input: KontierungPreviewInput, fallback: number): number {
  if (input.amount_eur !== undefined) {
    try {
      return toMinor(input.amount_eur);
    } catch {
      throw new BadRequestException({
        error: 'bad_request',
        field: 'amount_eur',
      });
    }
  }
  const result = input.amount === undefined ? fallback : input.amount;
  if (!Number.isSafeInteger(result))
    throw new BadRequestException({ error: 'bad_request', field: 'amount' });
  return result;
}
/** Shared admission for previews and generic bank-child writes. */
export function bankAllocationIssues(
  bank: BankAllocation,
  effect: ProjectedBankEffect,
  currency: string,
): KontierungIssue[] {
  const issues: KontierungIssue[] = [
    ...bank.blocking_issues,
    ...effect.blocking_issues,
  ];
  if (bank.status !== 'draft' || !bank.valid || !bank.bank_coa_id)
    issues.push({
      code: 'bank_source_invalid',
      message:
        'Die Bankquelle oder ihre Zuordnung ist nicht mehr verwendbar. Bitte erneut prüfen.',
    });
  if (bank.consumed_invoice_payment)
    issues.push({
      code: 'bank_source_consumed',
      message: 'Die Bankquelle ist bereits einer Rechnungszahlung zugeordnet.',
    });
  if (currency !== bank.currency)
    issues.push({
      code: 'bank_currency_mismatch',
      message: 'Buchung und Bankquelle müssen dieselbe Währung verwenden.',
    });
  if (!effect.valid)
    issues.push({
      code: 'bank_effect_invalid',
      message:
        'Die Bankwirkung lässt sich aus den Konten und Steuerangaben nicht sicher bestimmen.',
    });
  if (
    effect.effect === 0 ||
    Math.sign(effect.effect) !== Math.sign(bank.amount)
  )
    issues.push({
      code: 'bank_direction_mismatch',
      message:
        'Die signierte Bankwirkung passt nicht zur Richtung der Kontobewegung.',
    });
  if (
    ![bank.amount, bank.allocated, bank.remainder, effect.effect].every(
      Number.isSafeInteger,
    ) ||
    bank.remainder === 0 ||
    Math.sign(bank.remainder) !== Math.sign(bank.amount) ||
    Math.abs(effect.effect) > Math.abs(bank.remainder)
  )
    issues.push({
      code: 'bank_allocation_exceeded',
      message:
        'Die geplante Bankwirkung übersteigt den verfügbaren Rest der Bankquelle.',
    });
  return issues;
}

/** Read-only intent normalization and current-source inspection. No draft is inserted. */
export async function kontierungPreview(
  tx: DbExecutor,
  tenant: string,
  input: KontierungPreviewInput,
): Promise<KontierungPreview> {
  if (
    !input ||
    typeof input !== 'object' ||
    typeof input.bank_id !== 'string' ||
    !KONTIERUNG_UUID.test(input.bank_id)
  )
    throw new BadRequestException({ error: 'bad_request', field: 'bank_id' });
  for (const field of ['coa_id', 'counter_coa_id', 'document_id'] as const) {
    const value = input[field];
    if (
      value != null &&
      (typeof value !== 'string' || !KONTIERUNG_UUID.test(value))
    )
      throw new BadRequestException({ error: 'bad_request', field });
  }
  if (
    input.notes != null &&
    (typeof input.notes !== 'string' || input.notes.length > 4000)
  )
    throw new BadRequestException({ error: 'bad_request', field: 'notes' });
  if (
    input.posting_kind != null &&
    !['manual', 'payment'].includes(input.posting_kind)
  )
    throw new BadRequestException({
      error: 'bad_request',
      field: 'posting_kind',
    });
  const bank = await readBankAllocation(tx, tenant, input.bank_id);
  const blocking_issues: KontierungIssue[] = [];
  const warning_issues: KontierungIssue[] = [];
  if (input.positions?.length)
    blocking_issues.push({
      code: 'split_writer_unsupported',
      message:
        'Mehrpositionskontierung hat noch keinen atomaren Schreibweg. Bitte einen einzelnen Vorgang prüfen.',
    });
  let fields: TaxFields;
  try {
    fields = taxInput(input);
  } catch (error) {
    if (!(error instanceof BadRequestException)) throw error;
    fields = taxInput({});
    const response = error.getResponse() as Record<string, unknown>;
    blocking_issues.push({
      code:
        typeof response.code === 'string'
          ? response.code
          : typeof response.error === 'string'
            ? response.error
            : 'invalid_tax_fields',
      message:
        typeof response.message === 'string'
          ? response.message
          : 'Die Steuerangaben sind ungültig.',
    });
  }
  const net = amount(input, bank.amount);
  const taxAmount =
    fields.tax_rate_status === 'known' &&
    fields.tax_rate !== null &&
    CORE.includes(fields.tax_category ?? '')
      ? taxFromNet(net, fields.tax_rate)
      : 0;
  const draft: KontierungDraft = {
    ...fields,
    amount: net,
    tax_amount: taxAmount,
    currency: bank.currency,
    booking_date: date(input.booking_date ?? bank.booking_date, 'booking_date'),
    tax_date: input.tax_date == null ? null : date(input.tax_date, 'tax_date'),
    coa_id: input.coa_id ?? null,
    counter_coa_id: input.counter_coa_id ?? null,
    notes: input.notes ?? '',
    posting_kind: input.posting_kind ?? 'manual',
    document_id: input.document_id ?? null,
  };
  const ids = [
    ...new Set(
      [draft.coa_id, draft.counter_coa_id, bank.bank_coa_id].filter(
        (id): id is string => id !== null,
      ),
    ),
  ];
  const accountRows = ids.length
    ? await tx.execute(
        sql`select id,number,name,framework from chart_of_accounts where tenant_id=${tenant} and id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `,
        )}) order by id`,
      )
    : { rows: [] };
  const accounts = new Map(
    (accountRows.rows as KontierungAccount[]).map((row) => [row.id, row]),
  );
  const debit = draft.coa_id
    ? (accounts.get(draft.coa_id.toLowerCase()) ?? null)
    : null;
  const credit = draft.counter_coa_id
    ? (accounts.get(draft.counter_coa_id.toLowerCase()) ?? null)
    : null;
  if (!debit || !credit)
    blocking_issues.push({
      code: 'accounts_required',
      message: 'Beide Konten müssen im eigenen Mandanten vorhanden sein.',
    });
  if (debit) draft.coa_id = debit.id;
  if (credit) draft.counter_coa_id = credit.id;
  const effect = await projectedBankEffect(tx, tenant, {
    ...draft,
    bank_coa_id: bank.bank_coa_id,
    parent_booking_id: input.bank_id,
  });
  blocking_issues.push(...bankAllocationIssues(bank, effect, draft.currency));
  if (debit && credit)
    blocking_issues.push(
      ...taxCaseIssues(
        {
          ...draft,
          type: 'entry',
          parent_booking_id: input.bank_id,
          coa_number: debit.number,
          coa_framework: debit.framework,
          counter_coa_number: credit.number,
          counter_coa_framework: credit.framework,
        },
        'posting',
      ),
    );
  let original: unknown = null;
  if (draft.document_id) {
    await assertWorkflowRecordActive(tx, 'document', draft.document_id);
    const result = await tx.execute(
      sql`select id,path,content_sha256,bytes,kind from documents where tenant_id=${tenant} and id=${draft.document_id}::uuid`,
    );
    const doc = result.rows[0] as
      | {
          id: string;
          path: string;
          content_sha256: string | null;
          bytes: number | string;
          kind: string;
        }
      | undefined;
    if (!doc)
      throw new NotFoundException({ error: 'not_found', field: 'document_id' });
    original = doc;
    if (doc.kind === 'invoice_attachment')
      blocking_issues.push({
        code: 'document_not_original',
        message: 'Ein Rechnungsanhang ist kein Buchungsoriginal.',
      });
    else {
      try {
        await readBookingOriginal(doc, tenant);
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        blocking_issues.push({
          code: 'document_original_invalid',
          message:
            'Das ausgewählte Original fehlt oder besteht die Integritätsprüfung nicht.',
        });
      }
    }
  } else
    warning_issues.push({
      code: 'booking_evidence_required',
      message:
        'Ohne Originalnachweis bleibt der Vorgang ein Entwurf. Die Festschreibung prüft den Nachweis erneut.',
    });
  if (effect.components.length)
    warning_issues.push({
      code: 'tax_components_expected',
      message:
        'Steuerkomponenten entstehen beim Festschreiben; ihre Bankwirkung ist bereits im verfügbaren Rest berücksichtigt.',
    });
  const positions: KontierungAccountPair[] =
    debit && credit
      ? [
          {
            coa_id: debit.id,
            counter_coa_id: credit.id,
            amount: net,
            amount_eur: toEur(net),
          },
        ]
      : [];
  return {
    bank_id: input.bank_id,
    fingerprint: kontierungDigest({
      version: 'kontierung-v1',
      tenant,
      bank_id: input.bank_id,
      draft,
      positions: input.positions ?? [],
      source: bank.source_fingerprint,
      accounts: [...accounts.values()],
      effect,
      original,
    }),
    draft,
    effect: {
      amount: net,
      amount_eur: toEur(net),
      tax_amount: taxAmount,
      tax_amount_eur: toEur(taxAmount),
      currency: draft.currency,
      bank_effect: effect.effect,
      tax_components_expected: effect.components.length > 0,
    },
    accounts: {
      debit,
      credit,
      bank: bank.bank_coa_id ? (accounts.get(bank.bank_coa_id) ?? null) : null,
    },
    positions,
    can_save: blocking_issues.length === 0,
    blocking_issues,
    warning_issues,
    tax: fields,
  };
}
