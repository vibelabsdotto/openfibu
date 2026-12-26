import { sql } from 'drizzle-orm';
import {
  classifyAccount,
  isLiquidAccount,
  TRANSIT_ACCOUNTS,
} from '../common/account-class';
import type { DbExecutor } from '../common/audit';
import { isPairedReverseCharge, isWithheldInterest } from '../common/tax-cases';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { importDirections } from '../bookings/journal-read';
import type { Sphere, SphereFact } from './rules';

/** One booking that needs a sphere, or a neutral cash movement. */
export interface LedgerFact extends Omit<SphereFact, 'direction'> {
  id: string;
  date: string;
  direction: SphereFact['direction'] | 'other';
  account: string;
  account_name: string;
  contact_id: string | null;
  contact: string | null;
  category_id: string | null;
  text: string;
  document_number: string;
  /** VAT contained in the gross amount. */
  tax: number;
  draft: boolean;
  assigned_at: string | null;
  /** Second side of a booking that is already in the list. */
  second?: true;
}

interface Row {
  id: string;
  booking_date: string;
  amount: string;
  tax_amount: string;
  status: string;
  posting_kind: string;
  tax_category: string | null;
  notes: string;
  document_number: string;
  contact_id: string | null;
  contact: string | null;
  category_id: string | null;
  debit_number: string | null;
  debit_name: string | null;
  credit_number: string | null;
  credit_name: string | null;
  revenue_number: string | null;
  revenue_name: string | null;
  sphere: Sphere | null;
  assigned_at: string | null;
}

/** VAT paid to or refunded by the tax office; a flow of its own in a cash
 * report that shows receipts and payments including VAT. */
export const VAT_ACCOUNT =
  /^(?:1400|1401|1406|1407|1421|3801|3806|3820|3830|3837|3840|3841|3860)$/;
/** `amount` already contains the VAT (see common/account-class). */
const GROSS_KINDS = new Set([
  'import',
  'receivable',
  'invoice-payment',
  'invoice-refund',
]);

/**
 * All income, expenses and purchases of a period with their sphere.
 * `cash` follows the EÜR rule (only movements of bank, cash and transit);
 * otherwise the income statement decides. Drafts are included and marked,
 * separate VAT rows are not: the main row carries the gross amount.
 */
export async function ledgerFacts(
  exec: DbExecutor,
  from: string,
  to: string,
  cash: boolean,
): Promise<{ facts: LedgerFact[]; unsupported: string[] }> {
  const tenant = tenantId();
  const res = await exec.execute(sql`with recursive ${importDirections(tenant)}
    select bookings.id, bookings.booking_date::text, bookings.status, bookings.posting_kind,
      bookings.amount::numeric * coalesce(d.direction, 1) as amount,
      bookings.tax_amount::numeric * coalesce(d.direction, 1) as tax_amount,
      bookings.tax_category, bookings.notes, bookings.document_number,
      bookings.contact_id, c.display_name as contact, bookings.category_id,
      debit.number as debit_number, debit.name as debit_name,
      credit.number as credit_number, credit.name as credit_name,
      revenue.number as revenue_number, revenue.name as revenue_name,
      coalesce(s.sphere, origin.sphere) as sphere, s.assigned_at
    from bookings
    left join import_directions d on d.id = bookings.id
    left join chart_of_accounts debit on debit.tenant_id = bookings.tenant_id and debit.id = bookings.coa_id
    left join chart_of_accounts credit on credit.tenant_id = bookings.tenant_id and credit.id = bookings.counter_coa_id
    left join contacts c on c.tenant_id = bookings.tenant_id and c.id = bookings.contact_id
    left join booking_spheres s on s.tenant_id = bookings.tenant_id and s.booking_id = bookings.id
    left join booking_spheres origin on origin.tenant_id = bookings.tenant_id and origin.booking_id = bookings.reversal_of
    left join lateral (select a.number, a.name from bookings r
      join chart_of_accounts a on a.tenant_id = r.tenant_id and a.id = r.counter_coa_id
      where bookings.posting_kind in ('invoice-payment', 'invoice-refund')
        and r.tenant_id = bookings.tenant_id and r.invoice_id = bookings.invoice_id
        and r.posting_kind = 'invoice-revenue' and r.reversal_of is null
      order by (r.tax_rate is not distinct from bookings.tax_rate) desc, r.id limit 1) revenue on true
    where bookings.tenant_id = ${tenant} and bookings.type = 'entry'
      and bookings.booking_date between ${from}::date and ${to}::date
      and bookings.currency = 'EUR' and bookings.tax_source_booking_id is null
      and ${workflowRecordFilter('booking', sql`bookings.id`)}
    order by bookings.booking_date desc, bookings.id`);
  const banks = await exec.execute(
    sql`select skr_account from bank_accounts where tenant_id = ${tenant}`,
  );
  const liquid = new Set(
    (banks.rows as { skr_account: string }[]).map((b) => b.skr_account),
  );
  const isCash = (number: string | null) =>
    !!number &&
    (liquid.has(number) ||
      isLiquidAccount(number) ||
      (cash && TRANSIT_ACCOUNTS.includes(number)));
  const facts: LedgerFact[] = [];
  const unsupported: string[] = [];
  for (const row of res.rows as Row[]) {
    const debitCash = isCash(row.debit_number);
    const creditCash = isCash(row.credit_number);
    // Tax the bank kept back: the interest came in, and the tax was paid.
    const withheld =
      cash && isWithheldInterest(row.debit_number, row.credit_number);
    if (cash && debitCash === creditCash && !withheld) continue;
    if (cash && row.posting_kind.startsWith('monthly-service-')) {
      unsupported.push(row.id);
      continue;
    }
    const side = pickSide(row, cash, debitCash || withheld);
    if (!side) continue;
    const amount = Number(row.amount);
    const gross =
      side.direction === 'other' ||
      GROSS_KINDS.has(row.posting_kind) ||
      isPairedReverseCharge(row.tax_category)
        ? amount
        : amount + Number(row.tax_amount);
    if (gross === 0) continue;
    const fact: LedgerFact = {
      id: row.id,
      date: row.booking_date,
      sphere: row.sphere,
      direction: side.direction,
      gross: gross * side.sign,
      account: side.number,
      account_name: side.name,
      contact_id: row.contact_id,
      contact: row.contact,
      category_id: row.category_id,
      text: row.notes,
      document_number: row.document_number,
      tax: (gross === amount ? 0 : Number(row.tax_amount)) * side.sign,
      draft: row.status === 'draft',
      assigned_at: row.assigned_at
        ? new Date(row.assigned_at).toISOString()
        : null,
    };
    facts.push(fact);
    if (withheld)
      facts.push({
        ...fact,
        direction: 'expense',
        account: row.debit_number!,
        account_name: row.debit_name ?? '',
        second: true,
      });
  }
  return { facts, unsupported };
}

function pickSide(row: Row, cash: boolean, debitCash: boolean) {
  // Purpose account and whether it stands on the credit side.
  const sides: { number: string; name: string; credit: boolean }[] = [];
  if (row.revenue_number)
    sides.push({
      number: row.revenue_number,
      name: row.revenue_name ?? '',
      credit: debitCash,
    });
  else {
    if (row.credit_number && (!cash || debitCash))
      sides.push({
        number: row.credit_number,
        name: row.credit_name ?? '',
        credit: true,
      });
    if (row.debit_number && (!cash || !debitCash))
      sides.push({
        number: row.debit_number,
        name: row.debit_name ?? '',
        credit: false,
      });
  }
  // Outside a cash report a payment is not income a second time.
  if (!cash && row.revenue_number) return null;
  for (const s of sides) {
    const kind = classifyAccount(s.number).kind;
    if (kind === 'ertrag')
      return { ...s, direction: 'income' as const, sign: s.credit ? 1 : -1 };
    if (kind === 'aufwand')
      return { ...s, direction: 'expense' as const, sign: s.credit ? -1 : 1 };
    if (cash && VAT_ACCOUNT.test(s.number))
      return {
        ...s,
        direction: s.credit ? ('income' as const) : ('expense' as const),
        sign: 1,
      };
  }
  const asset = sides.find(
    (s) => /^0\d{3}$/.test(s.number) || /^(?:470|500|670)$/.test(s.number),
  );
  if (
    asset &&
    sides.filter((s) => s !== asset).every((s) => !/^0/.test(s.number))
  )
    return {
      ...asset,
      direction: 'investment' as const,
      sign: asset.credit ? -1 : 1,
    };
  if (!cash || !sides.length) return null;
  return {
    ...sides[0],
    direction: 'other' as const,
    sign: sides[0].credit ? 1 : -1,
  };
}

// -- suggestions -----------------------------------------------------------

export interface SphereSuggestion {
  sphere: Sphere;
  reason: string;
}
/** Accounts whose name already tells the sphere. Without a tax exemption the
 * withheld tax follows the interest and every sale is business. */
function accountSphere(
  number: string,
  separate: boolean,
): SphereSuggestion | null {
  if (separate && /^763\d$/.test(number))
    return { sphere: 'assets', reason: 'Steuer auf Zinsen' };
  if (separate && number === '4300')
    return { sphere: 'business', reason: 'Erlöse mit 7 % Umsatzsteuer' };
  if (/^409[0-5]$/.test(number))
    return {
      sphere: 'ideal',
      reason: 'Konto für Beiträge, Spenden, Zuschüsse',
    };
  if (/^7[01]\d{2}$/.test(number) || /^486[0-9]$/.test(number))
    return { sphere: 'assets', reason: 'Konto für Zinsen, Miete oder Pacht' };
  if (number === '4300')
    return { sphere: 'purpose', reason: 'Erlöse mit 7 % Umsatzsteuer' };
  if (number === '4400' || VAT_ACCOUNT.test(number))
    return {
      sphere: 'business',
      reason:
        number === '4400' ? 'Erlöse mit 19 % Umsatzsteuer' : 'Umsatzsteuer',
    };
  return null;
}

/** Newest assignment with the same account and contact, then category, then
 * the account's own meaning, then the newest assignment of the account. */
export function suggester(facts: readonly LedgerFact[], separate = false) {
  const seen = new Map<string, Sphere>();
  const keys = (f: LedgerFact) => ({
    contact: f.contact_id && `c:${f.account}:${f.contact_id}`,
    category: f.category_id && `k:${f.category_id}`,
    account: `a:${f.account}`,
  });
  for (const f of [...facts].sort((a, b) =>
    (b.assigned_at ?? '').localeCompare(a.assigned_at ?? ''),
  )) {
    if (!f.assigned_at || !f.sphere) continue;
    if (separate && f.sphere === 'purpose') continue;
    for (const key of Object.values(keys(f)))
      if (key && !seen.has(key)) seen.set(key, f.sphere);
  }
  return (f: LedgerFact): SphereSuggestion | null => {
    const k = keys(f);
    const known = (key: string | null, reason: string) => {
      const sphere = key ? seen.get(key) : undefined;
      return sphere ? { sphere, reason } : null;
    };
    return (
      known(k.contact, 'Wie zuletzt bei diesem Kontakt') ??
      known(k.category, 'Wie zuletzt bei dieser Kategorie') ??
      accountSphere(f.account, separate) ??
      known(k.account, 'Wie zuletzt bei diesem Konto')
    );
  };
}
