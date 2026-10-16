import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { textArray } from '../common/sql-arrays';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { toEur } from '../money';
import { OPEN_ITEM_STATUSES } from './invoice-math';
import { invoiceSentStatus } from './invoice-send-state';
import { supplementAccepted } from './tax-completion-query';

/**
 * Zuordnung eingehender Bankumsätze zu offenen Ausgangsrechnungen.
 *
 * Automatisch (`auto`) nur, wenn genau eine offene Rechnung ihre Nummer als
 * eigenes Token im Verwendungszweck trägt, der Betrag exakt dem offenen Rest
 * entspricht und weder Bankkopf noch Rechnung einen Sonderweg brauchen.
 * Alles andere bleibt Vorschlag (`proposal`). Gebucht wird ausschließlich über
 * den bestehenden Zahlungsvertrag `POST /v1/invoices/:id/payments`.
 */

export type MatchDecision = 'auto' | 'proposal' | 'none';
export type MatchKind = 'number' | 'amount' | 'amount_and_name';

export type MatchReason =
  | 'not_incoming'
  | 'not_eur'
  | 'bank_not_draft'
  | 'bank_already_allocated'
  | 'ambiguous_invoice_numbers'
  | 'partial_payment'
  | 'overpayment'
  | 'monthly_requires_allocation'
  | 'pending_tax_completion_required'
  | 'payment_before_service_period_end'
  | 'payment_before_issue_date'
  | 'amount_only';

export interface MatchCandidate {
  invoice_id: string;
  number: string;
  buyer_name: string | null;
  status: string;
  due_date: string | null;
  remaining: number;
  remaining_eur: string;
  match: MatchKind;
  monthly: boolean;
}

export interface PaymentMatch {
  bank_id: string;
  booking_date: string;
  amount: number;
  amount_eur: string;
  counterparty: string | null;
  purpose: string;
  decision: MatchDecision;
  reasons: MatchReason[];
  candidates: MatchCandidate[];
  /** Nur bei `auto`: exakt die Werte, die der Apply-Weg an den Zahlungsvertrag gibt. */
  payment: {
    invoice_id: string;
    booking_id: string;
    amount: number;
    amount_eur: string;
    paid_at: string;
  } | null;
}

interface BankRow {
  id: string;
  booking_date: string;
  amount: string;
  currency: string;
  status: string;
  notes: string | null;
  purpose: string | null;
  counterparty: string | null;
  allocated: boolean;
}

interface InvoiceRow {
  id: string;
  number: string;
  status: string;
  issue_date: string | null;
  due_date: string | null;
  buyer_name: string | null;
  gross_total: string;
  paid_sum: string;
  pending_tax: boolean;
  supplement_accepted: boolean;
  service_period_end: string | null;
  monthly: boolean;
}

const day = (v: unknown): string =>
  v instanceof Date
    ? v.toISOString().slice(0, 10)
    : typeof v === 'string'
      ? v.slice(0, 10)
      : '';
const optDay = (v: unknown): string | null =>
  v === null || v === undefined ? null : day(v);

/** Rechnungsnummer als eigenes Token: links und rechts kein Buchstabe/keine Ziffer. */
export function containsInvoiceNumber(text: string, number: string): boolean {
  const n = number.trim();
  if (n.length < 3) return false;
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
    'iu',
  ).test(text);
}

async function bankRows(
  tx: DbExecutor,
  bankIds: string[] | null,
): Promise<BankRow[]> {
  const t = tenantId();
  const scope =
    bankIds === null
      ? sql`b.amount > 0 and b.status = 'draft'
          and not exists(select 1 from invoice_payments p where p.tenant_id = b.tenant_id and p.booking_id = b.id)
          and not exists(select 1 from bookings c where c.tenant_id = b.tenant_id and c.parent_booking_id = b.id)
          and not exists(select 1 from invoice_service_events ev where ev.tenant_id = b.tenant_id and ev.source_bank_id = b.id)`
      : sql`b.id = any(${textArray(bankIds)}::uuid[])`;
  const res =
    await tx.execute(sql`select b.id, b.booking_date, b.amount, b.currency, b.status, b.notes,
      (select string_agg(coalesce(bt.purpose, ''), ' ') from bank_transactions bt
        where bt.tenant_id = b.tenant_id and bt.booking_id = b.id) as purpose,
      (select max(bt.counterparty_name) from bank_transactions bt
        where bt.tenant_id = b.tenant_id and bt.booking_id = b.id) as counterparty,
      (exists(select 1 from invoice_payments p where p.tenant_id = b.tenant_id and p.booking_id = b.id)
        or exists(select 1 from bookings c where c.tenant_id = b.tenant_id and c.parent_booking_id = b.id)
        or exists(select 1 from invoice_service_events ev where ev.tenant_id = b.tenant_id and ev.source_bank_id = b.id)) as allocated
    from bookings b
    where b.tenant_id = ${t} and b.type = 'bank'
      and ${workflowRecordFilter('booking', sql`b.id`)}
      and b.reversal_of is null and b.reversed_by is null
      and ${scope}
    order by b.booking_date asc, b.id asc`);
  return res.rows as BankRow[];
}

async function openInvoices(tx: DbExecutor): Promise<InvoiceRow[]> {
  const t = tenantId();
  const res = await tx.execute(
    sql`select i.id, i.number, ${invoiceSentStatus('i')} as status, i.issue_date, i.due_date, i.gross_total,
      i.pending_tax is not null as pending_tax, ${supplementAccepted} as supplement_accepted,
      i.pending_tax->>'service_period_end' as service_period_end,
      exists(select 1 from invoice_service_contracts sc where sc.tenant_id = i.tenant_id and sc.invoice_id = i.id) as monthly,
      c.display_name as buyer_name,
      coalesce((select sum(p.amount) from invoice_payments p where p.invoice_id = i.id and p.tenant_id = ${t}), 0) as paid_sum
    from invoices i left join contacts c on c.id = i.contact_id and c.tenant_id = ${t}
    where i.tenant_id = ${t} and (i.document_type = 'invoice' or i.document_type is null)
      and coalesce(i.number, '') <> ''
      and i.status in (${sql.join(
        OPEN_ITEM_STATUSES.map((s) => sql`${s}`),
        sql`, `,
      )})`,
  );
  return (res.rows as InvoiceRow[]).filter(
    (r) => Number(r.gross_total) - Number(r.paid_sum) > 0,
  );
}

function candidate(inv: InvoiceRow, match: MatchKind): MatchCandidate {
  const remaining = Number(inv.gross_total) - Number(inv.paid_sum);
  return {
    invoice_id: String(inv.id),
    number: String(inv.number),
    buyer_name: inv.buyer_name ?? null,
    status: String(inv.status),
    due_date: optDay(inv.due_date),
    remaining,
    remaining_eur: toEur(remaining),
    match,
    monthly: inv.monthly === true,
  };
}

function classify(bank: BankRow, invoices: InvoiceRow[]): PaymentMatch {
  const amount = Number(bank.amount);
  const bookingDate = day(bank.booking_date);
  const purpose = [bank.purpose, bank.notes].filter(Boolean).join(' ');
  const base = {
    bank_id: String(bank.id),
    booking_date: bookingDate,
    amount,
    amount_eur: toEur(amount),
    counterparty: bank.counterparty ?? null,
    purpose: bank.purpose?.trim() || bank.notes?.trim() || '',
  };
  const bankReasons: MatchReason[] = [];
  if (!(amount > 0)) bankReasons.push('not_incoming');
  if (bank.currency !== 'EUR') bankReasons.push('not_eur');
  if (bank.status !== 'draft') bankReasons.push('bank_not_draft');
  if (bank.allocated)
    // Ein zugeordneter Bankkopf ist erledigt: kein neuer Vorschlag.
    return {
      ...base,
      decision: 'none',
      reasons: [...bankReasons, 'bank_already_allocated'],
      candidates: [],
      payment: null,
    };

  const byNumber = invoices.filter((i) =>
    containsInvoiceNumber(purpose, String(i.number)),
  );
  if (byNumber.length === 0) {
    const counterparty = (bank.counterparty ?? bank.notes ?? '').toLowerCase();
    const byAmount = invoices
      .filter((i) => Number(i.gross_total) - Number(i.paid_sum) === amount)
      .map((i) => {
        const name = (i.buyer_name ?? '').trim().toLowerCase();
        return candidate(
          i,
          name.length >= 3 && counterparty.includes(name)
            ? 'amount_and_name'
            : 'amount',
        );
      });
    return {
      ...base,
      decision: byAmount.length ? 'proposal' : 'none',
      reasons: byAmount.length ? [...bankReasons, 'amount_only'] : bankReasons,
      candidates: byAmount,
      payment: null,
    };
  }
  const reasons = [...bankReasons];
  const candidates = byNumber.map((i) => candidate(i, 'number'));
  if (byNumber.length > 1) reasons.push('ambiguous_invoice_numbers');
  const inv = byNumber[0];
  if (byNumber.length === 1 && inv) {
    const remaining = Number(inv.gross_total) - Number(inv.paid_sum);
    if (amount > 0 && amount < remaining) reasons.push('partial_payment');
    if (amount > remaining) reasons.push('overpayment');
    if (inv.monthly) reasons.push('monthly_requires_allocation');
    if (inv.pending_tax && inv.supplement_accepted !== true)
      reasons.push('pending_tax_completion_required');
    if (
      inv.pending_tax &&
      inv.service_period_end &&
      bookingDate < day(inv.service_period_end)
    )
      reasons.push('payment_before_service_period_end');
    if (inv.issue_date && bookingDate < day(inv.issue_date))
      reasons.push('payment_before_issue_date');
  }
  const auto = byNumber.length === 1 && inv && reasons.length === 0;
  return {
    ...base,
    decision: auto ? 'auto' : 'proposal',
    reasons,
    candidates,
    payment: auto
      ? {
          invoice_id: String(inv.id),
          booking_id: String(bank.id),
          amount,
          amount_eur: toEur(amount),
          paid_at: bookingDate,
        }
      : null,
  };
}

/**
 * Schreibfreie Prüfung. Ohne `bankIds`: alle unzugeordneten eingehenden
 * Bankköpfe mit Treffer. Mit `bankIds`: genau diese, auch ohne Treffer.
 */
export async function findPaymentMatches(
  tx: DbExecutor,
  bankIds: string[] | null,
): Promise<PaymentMatch[]> {
  const banks = await bankRows(tx, bankIds);
  const invoices = await openInvoices(tx);
  const matches = banks.map((b) => classify(b, invoices));
  return bankIds === null
    ? matches.filter((m) => m.decision !== 'none')
    : matches;
}
