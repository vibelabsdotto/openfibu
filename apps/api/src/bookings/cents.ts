import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { type DbExecutor, writeAudit } from '../common/audit';
import { classifyAccount } from '../common/account-class';
import { isWholeCents } from '../common/cents';
import { textArray } from '../common/sql-arrays';
import {
  deductibleTaxAmount,
  isPairedReverseCharge,
  ROUNDING_DIFFERENCE_SUBCASE,
  type TaxFields,
} from '../common/tax-cases';
import {
  deleteWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { fiscalYearAt } from '../legal-forms/profile';
import { readYearFacts } from '../legal-forms/year-facts';
import {
  formatPlain,
  roundMinor,
  taxCentsFromGross,
  taxFromNet,
} from '../money';
import { readTaxFields } from '../ustva/tax-source';
import {
  bankAccountSql,
  draftTaxPlanSql,
  readBankAllocation,
} from './bank-allocation';
import { kontierungDigest } from './kontierung-preview';
import { readNoVatPurchasePlans } from './no-vat-purchase';

const CENT = 100;
const VAT_CASES = new Set([
  'domestic-sale',
  'domestic-purchase',
  'rc-incoming-eu-service',
  'rc-incoming-foreign-service',
]);

export interface CentRow {
  id: string;
  type: string;
  amount: number;
  tax_amount: number;
  tax: TaxFields;
  /** Written by this step; other rows only count in their groups. */
  open: boolean;
}
/** Amounts that have to add up: the parts of a bank transaction, or a
 * document's debt and its payment. */
export interface CentGroup {
  key: string;
  /** Already decided total, otherwise the rounded sum of the members. */
  total?: number;
  members: Array<{ id: string; sign: 1 | -1 }>;
}
export interface CentAmount {
  amount: number;
  tax_amount: number;
}

const vatRate = (row: CentRow): number | null =>
  row.tax.tax_rate_status === 'known' &&
  VAT_CASES.has(row.tax.tax_category ?? '')
    ? row.tax.tax_rate
    : null;
/** What the counter account of the booking gets: net plus VAT, but the net
 * alone under reverse charge. */
export const settled = (row: CentRow, value: CentAmount): number =>
  vatRate(row) !== null && !isPairedReverseCharge(row.tax.tax_category)
    ? value.amount + value.tax_amount
    : value.amount;
const withTotal = (row: CentRow, total: number): CentAmount => {
  const rate = vatRate(row);
  if (rate === null) return { amount: total, tax_amount: 0 };
  if (isPairedReverseCharge(row.tax.tax_category))
    return { amount: total, tax_amount: roundMinor(taxFromNet(total, rate)) };
  const tax_amount = taxCentsFromGross(total, rate);
  return { amount: total - tax_amount, tax_amount };
};

/** Rounds every open row to cents. Where the members of a group then miss
 * their total, the largest rounding errors give way first. */
export function planWholeCents(
  rows: readonly CentRow[],
  groups: readonly CentGroup[],
): { amounts: Map<string, CentAmount>; missing: Map<string, number> } {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const amounts = new Map<string, CentAmount>();
  for (const row of rows) {
    if (!row.open) amounts.set(row.id, row);
    else if (isWholeCents(row.amount))
      amounts.set(row.id, {
        amount: row.amount,
        tax_amount: roundMinor(row.tax_amount),
      });
    else amounts.set(row.id, withTotal(row, roundMinor(settled(row, row))));
  }
  const missing = new Map<string, number>();
  const placed = new Set<string>();
  for (const group of groups) {
    const total = (value: (row: CentRow) => CentAmount) =>
      group.members.reduce((sum, { id, sign }) => {
        const row = byId.get(id)!;
        return sum + sign * settled(row, value(row));
      }, 0);
    const target = group.total ?? roundMinor(total((row) => row));
    let steps = Math.round((total((r) => amounts.get(r.id)!) - target) / CENT);
    const down = Math.sign(steps);
    const free = group.members
      .filter(({ id }) => byId.get(id)!.open && !placed.has(id))
      .map(({ id, sign }) => {
        const row = byId.get(id)!;
        const error = settled(row, amounts.get(id)!) - settled(row, { ...row });
        return { row, sign, weight: sign * error * down };
      })
      .sort((a, b) => b.weight - a.weight || a.row.id.localeCompare(b.row.id));
    for (const { row, sign } of free) {
      if (steps === 0) break;
      const now = settled(row, amounts.get(row.id)!) - sign * down * CENT;
      amounts.set(row.id, withTotal(row, now));
      steps -= down;
    }
    if (steps !== 0) missing.set(group.key, steps * CENT);
    for (const { id } of group.members) placed.add(id);
  }
  return { amounts, missing };
}

interface StoredRow {
  id: string;
  type: string;
  status: string;
  booking_date: string;
  amount: string | number;
  tax_amount: string | number;
  posting_kind: string;
  document_number: string;
  notes: string;
  parent_booking_id: string | null;
  bank_coa_id: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  debit_number: string | null;
  credit_number: string | null;
  open: boolean;
  [key: string]: unknown;
}
const eur = (minor: number) => formatPlain(minor, isWholeCents(minor) ? 2 : 4);
/** 1200, 3300, 3500 and personal accounts: one document, one open item. */
const OPEN_ITEM = /^(?:1200|3300|3500|[1-9]\d{4})$/;

/** Drafts from times when four decimals were accepted, with the amounts they
 * get. Reads only. Posted bookings stay; see `roundingResidues`. */
export async function wholeCentsPreview(tx: DbExecutor, tenant: string) {
  const plans = await readNoVatPurchasePlans(tx, tenant);
  const active = workflowRecordFilter('booking', sql`b.id`);
  const fraction = sql`b.status='draft' and b.reversal_of is null and b.tax_source_booking_id is null
    and b.journal_draft_version is null and ${active}
    and not (b.tax_subcase is not distinct from ${ROUNDING_DIFFERENCE_SUBCASE} and abs(b.amount)<${CENT})
    and (b.amount%${CENT}<>0 or b.tax_amount%${CENT}<>0 or (b.type='entry' and exists(select 1
      from jsonb_to_recordset((${draftTaxPlanSql(sql`b`, plans)})->'components') as p(amount numeric)
      where p.amount%${CENT}<>0)))`;
  const generated =
    await tx.execute(sql`select b.id,b.booking_date::text,b.amount,b.document_number,b.notes
    from bookings b where b.tenant_id=${tenant} and ${fraction}
      and not (b.type='bank' or b.posting_kind in ('manual','payment')) order by b.booking_date,b.id`);
  const found = await tx.execute(sql`with wanted as (
      select b.id,b.type,b.parent_booking_id from bookings b
      where b.tenant_id=${tenant} and ${fraction} and (b.type='bank' or b.posting_kind in ('manual','payment'))
    ), related as (
      select id from wanted
      union select b.id from bookings b join wanted w on b.parent_booking_id=w.parent_booking_id or b.id=w.parent_booking_id
        or b.parent_booking_id=w.id where b.tenant_id=${tenant}
      union select d.booking_id from booking_documents d join booking_documents o on o.document_id=d.document_id
        join wanted w on w.id=o.booking_id where d.tenant_id=${tenant} and o.tenant_id=${tenant}
    )
    select b.*,b.booking_date::text as booking_date,(b.id in (select id from wanted)) as open,
      debit.number as debit_number,credit.number as credit_number,
      case when b.type='bank' then (select id from (${bankAccountSql(sql`b`)}) bank_account order by id limit 1) end as bank_coa_id
    from bookings b left join chart_of_accounts debit on debit.tenant_id=b.tenant_id and debit.id=b.coa_id
      left join chart_of_accounts credit on credit.tenant_id=b.tenant_id and credit.id=b.counter_coa_id
    where b.tenant_id=${tenant} and b.id in (select id from related) and ${active}
      and b.tax_source_booking_id is null and b.reversal_of is null and b.reversed_by is null
    order by b.booking_date,b.id`);
  const stored = found.rows as StoredRow[];
  const links = stored.length
    ? ((
        await tx.execute(sql`select bd.booking_id,bd.document_id,d.number from booking_documents bd
          join documents d on d.tenant_id=bd.tenant_id and d.id=bd.document_id
          where bd.tenant_id=${tenant} and bd.booking_id=any(${textArray(stored.map((r) => r.id))}::uuid[])
          order by bd.document_id,bd.booking_id`)
      ).rows as Array<{
        booking_id: string;
        document_id: string;
        number: string | null;
      }>)
    : [];
  const rows = stored.map((row): CentRow => ({
    id: row.id,
    type: row.type,
    amount: Number(row.amount),
    tax_amount: Number(row.tax_amount),
    tax: readTaxFields(row),
    open: row.open,
  }));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const entries = stored.filter((row) => row.type === 'entry');
  // The tax legs of a purchase use its credit side, those of a sale its debit.
  const sides = (row: StoredRow) => {
    const vat = vatRate(byId.get(row.id)!) !== null;
    const sale = row.tax_category === 'domestic-sale';
    return [
      ...(vat && !sale
        ? []
        : [{ id: row.coa_id, number: row.debit_number, sign: 1 as const }]),
      ...(vat && sale
        ? []
        : [
            {
              id: row.counter_coa_id,
              number: row.credit_number,
              sign: -1 as const,
            },
          ]),
    ];
  };
  const groups: CentGroup[] = [];
  for (const bank of stored.filter((row) => row.type === 'bank')) {
    const members = entries
      .filter((row) => row.parent_booking_id === bank.id)
      .flatMap((row) =>
        sides(row)
          .filter((side) => side.id !== null && side.id === bank.bank_coa_id)
          .map(({ sign }) => ({ id: row.id, sign })),
      );
    if (!members.length) continue;
    const used = members.reduce(
      (sum, { id, sign }) => sum + sign * settled(byId.get(id)!, byId.get(id)!),
      0,
    );
    const amount = Number(bank.amount);
    groups.push({
      key: bank.id,
      members,
      // Fully used before, fully used afterwards.
      ...(Math.abs(used - amount) < CENT ? { total: roundMinor(amount) } : {}),
    });
  }
  const items = new Map<string, CentGroup>();
  for (const link of links) {
    const row = entries.find((entry) => entry.id === link.booking_id);
    if (!row) continue;
    for (const { number, sign } of sides(row)) {
      if (!OPEN_ITEM.test(number ?? '')) continue;
      const key = `${link.document_id}|${number}`;
      const group = items.get(key) ?? { key, members: [] };
      group.members.push({ id: row.id, sign });
      items.set(key, group);
    }
  }
  groups.push(...items.values());
  const { amounts, missing } = planWholeCents(rows, groups);
  const changed = stored
    .filter((row) => row.open)
    .map((row) => {
      const before = byId.get(row.id)!;
      const after = amounts.get(row.id)!;
      return {
        id: row.id,
        type: row.type,
        booking_date: row.booking_date,
        document_number: row.document_number,
        notes: row.notes,
        debit_account_number: row.debit_number,
        credit_account_number: row.credit_number,
        amount: before.amount,
        amount_eur: eur(before.amount),
        tax_amount: before.tax_amount,
        tax_amount_eur: eur(before.tax_amount),
        new_amount: after.amount,
        new_amount_eur: eur(after.amount),
        new_tax_amount: after.tax_amount,
        new_tax_amount_eur: eur(after.tax_amount),
        /** Less than half a cent: nothing is left to book. */
        removed: after.amount === 0,
      };
    });
  const sum = (field: 'amount' | 'new_amount') =>
    changed.reduce((n, row) => n + row[field], 0);
  const remaining = [...missing].map(([key, amount]) => {
    const [document_id, account_number] = key.split('|');
    return {
      ...(account_number
        ? {
            document_id,
            document_number:
              links.find((l) => l.document_id === document_id)?.number ?? '',
            account_number,
          }
        : { bank_id: document_id }),
      amount,
      amount_eur: eur(amount),
    };
  });
  const not_adjustable = (
    generated.rows as Array<{
      id: string;
      booking_date: string;
      amount: string | number;
      document_number: string;
      notes: string;
    }>
  ).map((row) => ({
    id: row.id,
    booking_date: row.booking_date,
    document_number: row.document_number,
    notes: row.notes,
    amount: Number(row.amount),
    amount_eur: eur(Number(row.amount)),
  }));
  return {
    fingerprint: kontierungDigest({
      version: 'whole-cents-v1',
      tenant,
      changed,
      not_adjustable,
    }),
    count: changed.length,
    items: changed,
    total_before: sum('amount'),
    total_before_eur: eur(sum('amount')),
    total_after: sum('new_amount'),
    total_after_eur: eur(sum('new_amount')),
    /** Cents that no draft can take, for example against a posted payment. */
    remaining,
    /** Written by an invoice; corrected there. */
    not_adjustable,
  };
}
export type WholeCentsPreview = Awaited<ReturnType<typeof wholeCentsPreview>>;

/** All of the previewed drafts or none. The caller holds the tenant lock. */
export async function applyWholeCents(
  tx: DbExecutor,
  tenant: string,
  expectedFingerprint: string,
  actor: string,
): Promise<WholeCentsPreview> {
  const preview = await wholeCentsPreview(tx, tenant);
  if (preview.fingerprint !== expectedFingerprint)
    throw new ConflictException({
      error: 'whole_cents_changed',
      message:
        'Die Entwürfe haben sich inzwischen geändert. Bitte die Vorschau neu laden.',
    });
  const banks = new Set<string>();
  for (const item of preview.items) {
    const before = (
      await tx.execute(
        sql`select * from bookings where tenant_id=${tenant} and id=${item.id}::uuid for update`,
      )
    ).rows[0] as StoredRow;
    if (item.type === 'bank') banks.add(item.id);
    else if (before.parent_booking_id) banks.add(before.parent_booking_id);
    if (item.removed) {
      await deleteWorkflowRecord(tx, 'booking', item.id, actor);
      continue;
    }
    const share = Number(before.input_tax_deduction_percent ?? 100);
    const after =
      await tx.execute(sql`update bookings set amount=${item.new_amount},tax_amount=${item.new_tax_amount},
      tax_context=${
        share > 0 && share < 100
          ? sql`tax_context||'{"deduction_rounding":"cent"}'::jsonb`
          : sql`tax_context`
      },updated_at=now()
      where tenant_id=${tenant} and id=${item.id}::uuid and status='draft' returning *`);
    await writeAudit(tx, {
      actor,
      action: 'booking.update',
      entity: 'booking',
      entityId: item.id,
      reason: 'Auf ganze Cent gestellt',
      before,
      after: after.rows[0],
    });
  }
  for (const id of banks) {
    const bank = await readBankAllocation(tx, tenant, id);
    if (
      Math.abs(bank.allocated) > Math.abs(bank.amount) ||
      (bank.allocated !== 0 && !bank.valid)
    )
      throw new ConflictException({
        error: 'whole_cents_bank_mismatch',
        message:
          'Die gerundeten Teile passen nicht mehr zum Bankumsatz. Bitte diese Aufteilung von Hand prüfen.',
        bank_id: id,
      });
  }
  return preview;
}

/** Account balances with a fraction of a cent in posted bookings, on a day.
 * Income and expenses count from the first day of the fiscal year. */
export async function roundingResidues(
  tx: DbExecutor,
  tenant: string,
  day: string,
) {
  const year = fiscalYearAt(await readYearFacts(tx), day) ?? {
    from: `${day.slice(0, 4)}-01-01`,
    to: `${day.slice(0, 4)}-12-31`,
  };
  const result = await tx.execute(sql`with recursive import_directions as (
      select id,case when amount<0 then -1 else 1 end as direction from bookings
      where tenant_id=${tenant} and posting_kind='import' and reversal_of is null
      union all
      select b.id,d.direction from bookings b join import_directions d on b.reversal_of=d.id
      where b.tenant_id=${tenant} and b.posting_kind='import'
    ), legs as (
      select b.coa_id,b.counter_coa_id,b.booking_date,coalesce(d.direction,1)*b.amount as amount
      from bookings b left join import_directions d on d.id=b.id
      where b.tenant_id=${tenant} and b.type='entry' and b.currency='EUR' and b.booking_date<=${day}
        and (b.status in ('posted','reversed') or (b.status='draft'
          and b.tax_subcase=${ROUNDING_DIFFERENCE_SUBCASE} and ${workflowRecordFilter('booking', sql`b.id`)}))
    ), sides as (
      select coa_id as id,booking_date,amount from legs
      union all select counter_coa_id,booking_date,-amount from legs
    )
    select a.id,a.number,a.name,a.framework,
      coalesce(sum(s.amount),0)::text as total,
      coalesce(sum(s.amount) filter (where s.booking_date>=${year.from}),0)::text as in_year
    from sides s join chart_of_accounts a on a.tenant_id=${tenant} and a.id=s.id
    group by a.id,a.number,a.name,a.framework order by a.number`);
  const accounts = (
    result.rows as Array<{
      id: string;
      number: string;
      name: string;
      framework: string;
      total: string;
      in_year: string;
    }>
  )
    .map((row) => {
      const { kind } = classifyAccount(row.number, true);
      const balance = Number(
        kind === 'ertrag' || kind === 'aufwand' ? row.in_year : row.total,
      );
      return {
        account_id: row.id,
        account_number: row.number,
        account_name: row.name,
        framework: row.framework,
        balance,
        balance_eur: eur(balance),
        difference: roundMinor(balance) - balance,
      };
    })
    .filter((row) => row.difference !== 0);
  return { fiscal_year: { from: year.from, to: year.to }, accounts };
}

/** Shares of a booking's VAT that are no whole cents. */
export const hasFraction = (row: CentRow): boolean =>
  !isWholeCents(row.amount) ||
  !isWholeCents(row.tax_amount) ||
  (vatRate(row) !== null &&
    row.tax.tax_category !== 'domestic-sale' &&
    !isWholeCents(deductibleTaxAmount(row.tax_amount, row.tax)));
