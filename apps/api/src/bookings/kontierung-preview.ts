import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import type { DbExecutor } from '../common/audit';
import type { DuplicateIssue } from '../common/duplicates';
import {
  assertWorkflowRecordActive,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { assertDocumentReady } from '../common/booking-evidence';
import { caseIssue } from '../common/capital-cases';
import {
  isPairedReverseCharge,
  taxCaseIssues,
  type TaxFields,
} from '../common/tax-cases';
import {
  formatDe,
  roundMinor,
  taxCentsFromGross,
  taxFromNet,
  toEur,
  toMinor,
} from '../money';
import { assertWholeCents, isWholeCents } from '../common/cents';
import { taxInput } from './tax-input';
import {
  draftTaxPlanSql,
  projectedBankEffect,
  readBankAllocation,
  type BankAllocation,
  type ProjectedBankEffect,
} from './bank-allocation';
import {
  readNoVatPurchasePlans,
  type NoVatPurchasePlans,
} from './no-vat-purchase';

export interface KontierungAccount {
  id: string;
  number: string;
  name: string;
  framework: string;
}
export interface KontierungIssue {
  code: string;
  message: string;
  related?: DuplicateIssue['related'];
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
/**
 * Offene Verbindlichkeit aus genau einem Beleg auf genau einem
 * Verbindlichkeitskonto. Kein eigener Status: der Rest ergibt sich aus den
 * aktiven Buchungen, die mit diesem Beleg verknüpft sind (Haben minus Soll
 * auf dem Konto, einschließlich geplanter bzw. materialisierter
 * Steuerkomponenten). Eine Ausgleichsbuchung mit demselben Beleg senkt den
 * Rest; ein Storno hebt sie wieder auf.
 */
export interface LiabilitySettlement {
  document_id: string;
  document_number: string;
  document_date: string;
  document_info: string;
  account: KontierungAccount;
  currency: string;
  /** Offener Betrag in Minor Units, positiv. */
  open_amount: number;
  open_amount_eur: string;
  /** Offener Betrag entspricht genau dem noch offenen Rest des Umsatzes. */
  matches_remainder: boolean;
  entries: Array<{
    id: string;
    booking_date: string;
    lifecycle: string;
    posting_kind: string;
    amount: number;
    amount_eur: string;
    notes: string;
    debit_account_number: string | null;
    credit_account_number: string | null;
  }>;
}
export interface KontierungPreview {
  bank_id: string;
  /** Nur beim Ausgleich einer offenen Verbindlichkeit gesetzt. */
  settlement: LiabilitySettlement | null;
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
  /** Betrag, der über die Bank läuft. Der Server teilt ihn in Netto und Steuer auf; schließt amount_eur und amount aus. */
  gross_amount_eur?: string | number;
  booking_date?: string;
  tax_date?: string | null;
  document_id?: string | null;
  posting_kind?: 'manual' | 'payment';
  positions?: KontierungPositionInput[];
  /** Beleg der auszugleichenden Verbindlichkeit; Konten, Betrag und Steuer leitet der Server ab. */
  settles_document_id?: string | null;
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
function euro(value: string | number, field: string): number {
  let minor: number;
  try {
    minor = toMinor(value);
  } catch {
    throw new BadRequestException({ error: 'bad_request', field });
  }
  return assertWholeCents(minor, field);
}
function amount(input: KontierungPreviewInput, fallback: number): number {
  if (input.amount_eur !== undefined)
    return euro(input.amount_eur, 'amount_eur');
  // The preview reports a remainder of older fractions; it is no input error.
  if (input.amount === undefined) return fallback;
  if (!Number.isSafeInteger(input.amount))
    throw new BadRequestException({ error: 'bad_request', field: 'amount' });
  return assertWholeCents(input.amount, 'amount');
}
/**
 * Netto und Steuer eines Kontierungsentwurfs. Aus dem Bankbetrag wird die
 * Steuer einmal auf den Cent gerundet herausgerechnet (§ 35 Abs. 1 UStDV,
 * dieselbe Regel wie `taxCaseIssues`), damit Netto plus Steuer den Umsatz
 * genau deckt. Bei Reverse Charge und ohne Steuersatz ist der Bankbetrag die
 * Bemessungsgrundlage.
 */
function kontierungAmounts(
  input: KontierungPreviewInput,
  fields: TaxFields,
  fallback: number,
): { net: number; tax: number } {
  const rate =
    fields.tax_rate_status === 'known' &&
    CORE.includes(fields.tax_category ?? '')
      ? fields.tax_rate
      : null;
  if (input.gross_amount_eur === undefined) {
    const net = amount(input, fallback);
    return {
      net,
      tax: rate === null ? 0 : roundMinor(taxFromNet(net, rate)),
    };
  }
  for (const field of ['amount_eur', 'amount'] as const)
    if (input[field] !== undefined)
      throw new BadRequestException({
        error: 'gross_amount_conflict',
        field,
      });
  const gross = euro(input.gross_amount_eur, 'gross_amount_eur');
  if (rate === null) return { net: gross, tax: 0 };
  if (isPairedReverseCharge(fields.tax_category))
    return { net: gross, tax: roundMinor(taxFromNet(gross, rate)) };
  const tax = taxCentsFromGross(gross, rate);
  return { net: gross - tax, tax };
}
export const FRACTION_OF_CENT =
  'Der Betrag enthält Bruchteile eines Cents. Stelle die alten Entwürfe unter Buchhaltung, Monate in einem Schritt auf ganze Cent (CLI: openfibu booking cents).';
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
        'Die signierte Bankwirkung passt nicht zur Richtung des Umsatzes.',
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

/** Verbindlichkeitskonten laut Zahlungsregel (tax-cases `paymentPair`): SKR04 3300 und Kreditoren-Personenkonten. */
const PAYABLE_ACCOUNT = sql`a.framework='04' and (a.number='3300' or a.number ~ '^[7-9][0-9]{4}$')`;

/** Derselbe Satz Systemtexte wie in den gespeicherten Ausgleichsbuchungen. */
export function settlementNotes(documentNumber: string): string {
  return documentNumber
    ? `Ausgleich Verbindlichkeit ${documentNumber}`
    : 'Ausgleich Verbindlichkeit';
}

interface RawSettlementRow {
  [key: string]: unknown;
  document_id: string;
  number: string | null;
  date: Date | string | null;
  info: string | null;
  account_id: string;
  account_number: string;
  account_name: string;
  framework: string;
  currency: string;
  currencies: number | string;
  open: number | string;
  entries: Array<{
    id: string;
    booking_date: string;
    lifecycle: string;
    posting_kind: string | null;
    amount: number | string;
    notes: string | null;
    debit: string | null;
    credit: string | null;
  }> | null;
}

/**
 * Schreibfreie Liste offener Verbindlichkeiten je Beleg und Konto. Mit
 * `documentId` genau dieser Beleg, sonst alle Belege des Mandanten. Die
 * Bankrichtung, Währung und Restprüfung bleibt beim Aufrufer bzw. in
 * `bankAllocationIssues`.
 */
export async function liabilitySettlements(
  tx: DbExecutor,
  tenant: string,
  bank: Pick<BankAllocation, 'remainder' | 'currency'>,
  documentId?: string,
  plans?: NoVatPurchasePlans,
): Promise<LiabilitySettlement[]> {
  const taxPlans = plans ?? (await readNoVatPurchasePlans(tx, tenant));
  const liveEntry = (e: string) =>
    sql`${sql.raw(e)}.type='entry' and ${sql.raw(e)}.status in ('draft','posted')
      and ${sql.raw(e)}.reversed_by is null and ${sql.raw(e)}.reversal_of is null
      and ${workflowRecordFilter('booking', sql`${sql.raw(e)}.id`)}`;
  const result = await tx.execute(sql`with linked as materialized (
    select bd.document_id,e.id from booking_documents bd
    join bookings e on e.tenant_id=bd.tenant_id and e.id=bd.booking_id
    where bd.tenant_id=${tenant} and ${liveEntry('e')} and e.tax_source_booking_id is null
      ${documentId ? sql`and bd.document_id=${documentId}::uuid` : sql``}
  ), legs as (
    select l.document_id,e.coa_id as debit,e.counter_coa_id as credit,e.amount::numeric as amount,e.currency
      from linked l join bookings e on e.tenant_id=${tenant} and e.id=l.id
    union all
    select l.document_id,p.coa_id,p.counter_coa_id,p.amount,e.currency
      from linked l join bookings e on e.tenant_id=${tenant} and e.id=l.id
      cross join lateral jsonb_to_recordset((${draftTaxPlanSql(sql`e`, taxPlans)})->'components')
        as p(coa_id uuid,counter_coa_id uuid,amount numeric)
    union all
    select l.document_id,t.coa_id,t.counter_coa_id,t.amount::numeric,t.currency
      from linked l join bookings t on t.tenant_id=${tenant} and t.tax_source_booking_id=l.id and ${liveEntry('t')}
  ), payable as (
    select a.id,a.number,a.name,a.framework from chart_of_accounts a where a.tenant_id=${tenant} and ${PAYABLE_ACCOUNT}
  ), balances as (
    select g.document_id,a.id as account_id,min(g.currency) as currency,count(distinct g.currency) as currencies,
      coalesce(sum(g.amount) filter(where g.credit=a.id),0)-coalesce(sum(g.amount) filter(where g.debit=a.id),0) as open,
      bool_or(g.credit=a.id) as has_credit
    from legs g join payable a on a.id=g.debit or a.id=g.credit
    group by g.document_id,a.id
  )
  select s.document_id,d.number,d.date,d.info,s.account_id,a.number as account_number,a.name as account_name,a.framework,
    s.currency,s.currencies,s.open,
    (select jsonb_agg(jsonb_build_object('id',e.id,'booking_date',e.booking_date::text,'lifecycle',e.status,'posting_kind',e.posting_kind,
      'amount',e.amount,'notes',e.notes,'debit',da.number,'credit',ca.number) order by e.booking_date,e.created_at,e.id)
      from linked l join bookings e on e.tenant_id=${tenant} and e.id=l.id
      left join chart_of_accounts da on da.tenant_id=e.tenant_id and da.id=e.coa_id
      left join chart_of_accounts ca on ca.tenant_id=e.tenant_id and ca.id=e.counter_coa_id
      where l.document_id=s.document_id) as entries
  from balances s
  join payable a on a.id=s.account_id
  join documents d on d.tenant_id=${tenant} and d.id=s.document_id and d.kind='document'
    and ${workflowRecordFilter('document', sql`d.id`)}
  where s.has_credit and s.open>=50
  order by d.date desc nulls last,d.number,d.id,a.number`);
  const remainder = Math.abs(bank.remainder);
  return (result.rows as RawSettlementRow[])
    .filter((row) => Number(row.currencies) === 1)
    .map((row) => {
      // A payment is whole cents, whatever an older booking left over.
      const open = roundMinor(Math.trunc(Number(row.open)));
      return {
        document_id: String(row.document_id),
        document_number: row.number ?? '',
        document_date:
          row.date === null
            ? ''
            : row.date instanceof Date
              ? row.date.toISOString().slice(0, 10)
              : String(row.date).slice(0, 10),
        document_info: (row.info ?? '').split('\n')[0].slice(0, 200),
        account: {
          id: String(row.account_id),
          number: row.account_number,
          name: row.account_name,
          framework: row.framework,
        },
        currency: row.currency,
        open_amount: open,
        open_amount_eur: toEur(open),
        matches_remainder: open === remainder && row.currency === bank.currency,
        entries: (row.entries ?? []).map((e) => {
          const value = Math.trunc(Number(e.amount));
          return {
            id: String(e.id),
            booking_date: String(e.booking_date).slice(0, 10),
            lifecycle: e.lifecycle,
            posting_kind: e.posting_kind ?? 'manual',
            amount: value,
            amount_eur: toEur(value),
            notes: e.notes ?? '',
            debit_account_number: e.debit,
            credit_account_number: e.credit,
          };
        }),
      };
    });
}

/**
 * Stand je Beleg und Verbindlichkeitskonto über alle aktiven Buchungen mit
 * diesem Beleg (dieselbe Zählung wie `liabilitySettlements`). `payment_*`
 * zählt nur Soll-Zeilen mit Buchungsrolle `payment`, also Ausgleichsbuchungen.
 */
export interface LiabilityBalance {
  document_id: string;
  document_number: string;
  account_id: string;
  account_number: string;
  currency: string;
  /** Haben auf dem Konto, Minor Units. */
  credit: number;
  /** Soll auf dem Konto, Minor Units. */
  debit: number;
  /** Davon Soll aus Ausgleichsbuchungen (`posting_kind=payment`). */
  payment_debit: number;
  /** Buchungen mit Haben auf dem Konto (die Verbindlichkeit). */
  credit_ids: string[];
  /** Ausgleichsbuchungen mit Soll auf dem Konto. */
  payment_ids: string[];
}

export type LiabilityScope =
  { documentIds: string[] } | { bookingIds: string[] };

/** Schreibfreier Stand für die Belege eines Scopes; nur gewöhnliche Belege. */
export async function liabilityBalances(
  tx: DbExecutor,
  tenant: string,
  scope: LiabilityScope,
  plans?: NoVatPurchasePlans,
): Promise<LiabilityBalance[]> {
  const ids =
    'documentIds' in scope
      ? scope.documentIds.filter((id) => KONTIERUNG_UUID.test(id))
      : scope.bookingIds.filter((id) => KONTIERUNG_UUID.test(id));
  if (!ids.length) return [];
  const list = sql`ARRAY[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
  const filter =
    'documentIds' in scope
      ? sql`and bd.document_id=any(${list})`
      : sql`and bd.document_id in (select x.document_id from booking_documents x where x.tenant_id=${tenant} and x.booking_id=any(${list}))`;
  const taxPlans = plans ?? (await readNoVatPurchasePlans(tx, tenant));
  const liveEntry = (e: string) =>
    sql`${sql.raw(e)}.type='entry' and ${sql.raw(e)}.status in ('draft','posted')
      and ${sql.raw(e)}.reversed_by is null and ${sql.raw(e)}.reversal_of is null
      and ${workflowRecordFilter('booking', sql`${sql.raw(e)}.id`)}`;
  const result = await tx.execute(sql`with linked as materialized (
    select bd.document_id,e.id,e.posting_kind from booking_documents bd
    join bookings e on e.tenant_id=bd.tenant_id and e.id=bd.booking_id
    where bd.tenant_id=${tenant} and ${liveEntry('e')} and e.tax_source_booking_id is null ${filter}
  ), legs as (
    select l.document_id,l.id as booking_id,l.posting_kind,e.coa_id as debit,e.counter_coa_id as credit,e.amount::numeric as amount,e.currency
      from linked l join bookings e on e.tenant_id=${tenant} and e.id=l.id
    union all
    select l.document_id,l.id,l.posting_kind,p.coa_id,p.counter_coa_id,p.amount,e.currency
      from linked l join bookings e on e.tenant_id=${tenant} and e.id=l.id
      cross join lateral jsonb_to_recordset((${draftTaxPlanSql(sql`e`, taxPlans)})->'components')
        as p(coa_id uuid,counter_coa_id uuid,amount numeric)
    union all
    select l.document_id,l.id,l.posting_kind,t.coa_id,t.counter_coa_id,t.amount::numeric,t.currency
      from linked l join bookings t on t.tenant_id=${tenant} and t.tax_source_booking_id=l.id and ${liveEntry('t')}
  ), payable as (
    select a.id,a.number from chart_of_accounts a where a.tenant_id=${tenant} and ${PAYABLE_ACCOUNT}
  )
  select g.document_id,coalesce(d.number,'') as document_number,a.id as account_id,a.number as account_number,
    min(g.currency) as currency,
    coalesce(sum(g.amount) filter(where g.credit=a.id),0) as credit,
    coalesce(sum(g.amount) filter(where g.debit=a.id),0) as debit,
    coalesce(sum(g.amount) filter(where g.debit=a.id and g.posting_kind='payment'),0) as payment_debit,
    coalesce(array_agg(distinct g.booking_id::text) filter(where g.credit=a.id),'{}') as credit_ids,
    coalesce(array_agg(distinct g.booking_id::text) filter(where g.debit=a.id and g.posting_kind='payment'),'{}') as payment_ids
  from legs g join payable a on a.id=g.debit or a.id=g.credit
  join documents d on d.tenant_id=${tenant} and d.id=g.document_id and d.kind='document'
  group by g.document_id,d.number,a.id,a.number
  order by d.number,g.document_id,a.number`);
  type Row = {
    document_id: string;
    document_number: string | null;
    account_id: string;
    account_number: string;
    currency: string | null;
    credit: number | string;
    debit: number | string;
    payment_debit: number | string;
    credit_ids: string[] | null;
    payment_ids: string[] | null;
  };
  return (result.rows as Row[]).map((row) => ({
    document_id: String(row.document_id),
    document_number: row.document_number ?? '',
    account_id: String(row.account_id),
    account_number: String(row.account_number),
    currency: row.currency ?? '',
    credit: Math.trunc(Number(row.credit)),
    debit: Math.trunc(Number(row.debit)),
    payment_debit: Math.trunc(Number(row.payment_debit)),
    credit_ids: row.credit_ids ?? [],
    payment_ids: row.payment_ids ?? [],
  }));
}

/** Ausgleichsbuchung vorhanden: Soll aus `payment` auf dem Verbindlichkeitskonto. */
export function liabilitySettled(balance: LiabilityBalance): boolean {
  return balance.payment_debit > 0;
}

function money(minor: number, currency: string): string {
  return `${formatDe(minor)} ${currency === 'EUR' ? '€' : currency}`;
}

function belegLabel(balance: LiabilityBalance): string {
  return balance.document_number
    ? `Beleg ${balance.document_number}`
    : 'Der Beleg';
}

/**
 * 409 `liability_settled`: Die Verbindlichkeit dieses Belegs ist durch eine
 * Zahlungsbuchung ausgeglichen. Ändern, Löschen oder Entknüpfen einer Seite
 * würde sie wieder öffnen (zweiter Ausgleich möglich) oder 3300 im Soll lassen.
 */
export type LiabilityWrite = 'update' | 'delete' | 'unlink' | 'link';

export function liabilitySettledConflict(
  balance: LiabilityBalance,
  write: LiabilityWrite,
  bookingId?: string,
): ConflictException {
  const beleg = belegLabel(balance);
  const den = balance.document_number
    ? `Beleg ${balance.document_number}`
    : 'den Beleg';
  const payment =
    bookingId != null && balance.payment_ids.includes(bookingId.toLowerCase());
  const message =
    write === 'link'
      ? `${beleg} ist bereits ausgeglichen (Konto ${balance.account_number}). Eine weitere Zahlung mit diesem Beleg würde die Verbindlichkeit zweimal ausgleichen.`
      : payment && write === 'unlink'
        ? `Diese Zahlungsbuchung gleicht ${den} aus (Konto ${balance.account_number}). Ohne den Beleg wäre die Verbindlichkeit wieder offen und könnte ein zweites Mal ausgeglichen werden. Lösche stattdessen die Ausgleichsbuchung.`
        : payment
          ? `Diese Zahlungsbuchung gleicht ${den} aus (Konto ${balance.account_number}). Konten, Betrag und Steuer leitet der Ausgleich ab, sie lassen sich hier nicht ändern. Lösche die Ausgleichsbuchung und gleiche die Verbindlichkeit neu aus.`
          : `${beleg} ist mit einer Zahlung ausgeglichen (Konto ${balance.account_number}). Lösche zuerst die Ausgleichsbuchung, dann lässt sich die Verbindlichkeit ändern, löschen oder vom Beleg lösen. Danach kannst du sie neu ausgleichen.`;
  return new ConflictException({
    error: 'liability_settled',
    delete_block_reason: 'liability_settled',
    message,
    document_id: balance.document_id,
    document_number: balance.document_number,
    account_number: balance.account_number,
    settlement_ids: balance.payment_ids,
  });
}

const balanceKey = (b: LiabilityBalance) => `${b.document_id}|${b.account_id}`;

/**
 * Vergleicht den Stand vor und nach einer Schreibaktion in derselben
 * Transaktion. Ein bereits ausgeglichener Beleg darf seine Summen nicht
 * ändern; kein Beleg darf durch die Aktion stärker ausgeglichen werden als
 * er offen war. Wirft 409 `liability_settled`, die Transaktion rollt zurück.
 */
export function assertLiabilityBalancesKept(
  before: LiabilityBalance[],
  after: LiabilityBalance[],
  write: LiabilityWrite,
  bookingId?: string,
): void {
  const previous = new Map(before.map((b) => [balanceKey(b), b]));
  const next = new Map(after.map((b) => [balanceKey(b), b]));
  // Eine weitere Verbindlichkeit mit demselben Beleg darf den Rest wieder
  // öffnen; nur der doppelte Ausgleich ist gesperrt (zweite Schleife).
  for (const old of write === 'link' ? [] : before) {
    if (!liabilitySettled(old)) continue;
    const now = next.get(balanceKey(old));
    if (
      !now ||
      now.credit !== old.credit ||
      now.debit !== old.debit ||
      now.payment_debit !== old.payment_debit
    )
      throw liabilitySettledConflict(old, write, bookingId);
  }
  for (const now of after) {
    const old = previous.get(balanceKey(now));
    const open = now.credit - now.debit;
    if (
      liabilitySettled(now) &&
      open <= -100 &&
      open < (old ? old.credit - old.debit : 0)
    )
      throw liabilitySettledConflict(now, 'link', bookingId);
  }
}

/**
 * Prüfbefunde für die Monatssperre: ein Verbindlichkeitsbeleg ist mehr als
 * einmal ausgeglichen (Soll übersteigt Haben), oder ein Ausgleich bucht ohne
 * offenen Posten mit demselben Beleg. Beides ließe 3300 im Soll.
 */
export function liabilitySettlementFindings(
  balances: LiabilityBalance[],
): Array<{ id: string; code: string; message: string }> {
  const findings: Array<{ id: string; code: string; message: string }> = [];
  for (const b of balances) {
    if (!liabilitySettled(b)) continue;
    const id = [...b.payment_ids].sort()[0] ?? b.document_id;
    if (b.credit <= 0)
      findings.push({
        id,
        code: 'liability_settlement_without_open_item',
        message: `${belegLabel(b)}: Der Ausgleich bucht ${money(b.payment_debit, b.currency)} ins Soll von ${b.account_number}, mit diesem Beleg ist dort aber keine Verbindlichkeit gebucht. Prüfe die Verbindlichkeitsbuchung oder lösche den Ausgleich, bevor du den Monat sperrst.`,
      });
    else if (b.debit - b.credit >= 100)
      findings.push({
        id,
        code: 'liability_settled_twice',
        message: `${belegLabel(b)}: Die Verbindlichkeit auf ${b.account_number} ist mehr als einmal ausgeglichen (offen waren ${money(b.credit, b.currency)}, ausgeglichen sind ${money(b.debit, b.currency)}). Lösche den doppelten Ausgleich, bevor du den Monat sperrst.`,
      });
  }
  return findings;
}

/** Felder, die beim Ausgleich nur der Server bestimmt. */
const SETTLEMENT_DERIVED = [
  'coa_id',
  'counter_coa_id',
  'amount_eur',
  'amount',
  'gross_amount_eur',
  'positions',
  'tax_category',
  'tax_subcase',
  'tax_rate_status',
  'tax_rate',
  'input_tax_deduction',
  'input_tax_deduction_percent',
  'input_tax_deduction_basis',
  'input_tax_deduction_reason',
  'tax_context',
] as const;

/** Read-only intent normalization and current-source inspection. No draft is inserted. */
export async function kontierungPreview(
  tx: DbExecutor,
  tenant: string,
  input: KontierungPreviewInput,
  /** Legal form of a date; null: no profile, every case is allowed. */
  caseProfile: (date: string) => Promise<Parameters<typeof caseIssue>[1]>,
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
  let settlement: LiabilitySettlement | null = null;
  if (input.settles_document_id != null) {
    const documentId = input.settles_document_id;
    if (typeof documentId !== 'string' || !KONTIERUNG_UUID.test(documentId))
      throw new BadRequestException({
        error: 'bad_request',
        field: 'settles_document_id',
      });
    for (const field of SETTLEMENT_DERIVED)
      if (input[field] !== undefined)
        throw new BadRequestException({
          error: 'settlement_field_derived',
          field,
        });
    if (input.posting_kind != null && input.posting_kind !== 'payment')
      throw new BadRequestException({
        error: 'settlement_field_derived',
        field: 'posting_kind',
      });
    if (
      input.document_id != null &&
      input.document_id.toLowerCase() !== documentId.toLowerCase()
    )
      throw new BadRequestException({
        error: 'settlement_field_derived',
        field: 'document_id',
      });
    // Zahlungsdatum ist das Buchungsdatum des Umsatzes; eine reine Zahlung
    // hat kein eigenes Steuerdatum.
    if (
      input.booking_date !== undefined &&
      input.booking_date !== bank.booking_date
    )
      throw new BadRequestException({
        error: 'settlement_field_derived',
        field: 'booking_date',
      });
    if (input.tax_date != null)
      throw new BadRequestException({
        error: 'settlement_field_derived',
        field: 'tax_date',
      });
    const bankAccount = bank.bank_coa_id
      ? ((
          await tx.execute(
            sql`select framework from chart_of_accounts where tenant_id=${tenant} and id=${bank.bank_coa_id}::uuid`,
          )
        ).rows[0] as { framework: string } | undefined)
      : undefined;
    const frameworkSupported = !bankAccount || bankAccount.framework === '04';
    if (!frameworkSupported)
      blocking_issues.push({
        code: 'liability_framework_unsupported',
        message:
          'Der Verbindlichkeitsausgleich ist bisher nur im Kontenrahmen SKR04 freigegeben (3300 oder Kreditor 70000–99999). Buche die Zahlung über „Neu kontieren“.',
      });
    const open = frameworkSupported
      ? await liabilitySettlements(tx, tenant, bank, documentId)
      : [];
    if (open.length === 1) settlement = open[0];
    if (!open.length && frameworkSupported)
      blocking_issues.push({
        code: 'liability_not_open',
        message:
          'Zu diesem Beleg gibt es keine offene Verbindlichkeit mehr. Bitte die Auswahl neu laden.',
      });
    if (open.length > 1)
      blocking_issues.push({
        code: 'liability_account_ambiguous',
        message:
          'Der Beleg hat offene Beträge auf mehreren Verbindlichkeitskonten. Bitte einzeln kontieren.',
      });
    if (bank.amount > 0)
      blocking_issues.push({
        code: 'liability_requires_outgoing',
        message: 'Eine Verbindlichkeit gleicht nur ein Zahlungsausgang aus.',
      });
    if (settlement && settlement.currency !== bank.currency)
      blocking_issues.push({
        code: 'bank_currency_mismatch',
        message: 'Buchung und Bankquelle müssen dieselbe Währung verwenden.',
      });
    // Reine Zahlung zwischen Bestandskonten: Verbindlichkeit an Bank.
    input = {
      bank_id: input.bank_id,
      booking_date: bank.booking_date,
      tax_date: null,
      coa_id: settlement?.account.id ?? null,
      counter_coa_id: bank.bank_coa_id,
      posting_kind: 'payment',
      tax_category: null,
      tax_subcase: null,
      tax_rate_status: 'not-applicable',
      tax_rate: null,
      input_tax_deduction: 'not-applicable',
      document_id: documentId,
      notes: input.notes ?? settlementNotes(settlement?.document_number ?? ''),
      settles_document_id: documentId,
    };
  }
  if (input.positions?.length)
    blocking_issues.push({
      code: 'split_writer_unsupported',
      message:
        'Mehrpositionskontierung hat noch keinen atomaren Schreibweg. Bitte einen einzelnen Vorgang prüfen.',
    });
  let fields: TaxFields;
  const taxDate = input.tax_date ?? input.booking_date ?? bank.booking_date;
  try {
    fields = taxInput(input, undefined, taxDate);
  } catch (error) {
    if (!(error instanceof BadRequestException)) throw error;
    fields = taxInput({}, undefined, taxDate);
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
  const { net, tax: taxAmount } = kontierungAmounts(
    input,
    fields,
    input.settles_document_id == null
      ? bank.amount
      : (settlement?.open_amount ?? 0),
  );
  if (!isWholeCents(net))
    blocking_issues.push({
      code: 'fraction_of_cent',
      message: FRACTION_OF_CENT,
    });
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
  const refused = caseIssue(draft, await caseProfile(draft.booking_date));
  if (refused) blocking_issues.push(refused);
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
        assertDocumentReady(doc);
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
      ...(settlement ? { settlement } : {}),
    }),
    settlement,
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
