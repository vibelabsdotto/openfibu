import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { inspectBookingEvidences } from '../common/booking-evidence';
import {
  isNoVatPurchaseFields,
  isNoVatPurchaseRuleRow,
  NO_VAT_PURCHASE_RULE_VERSION,
  TAX_RULE_VERSION_2027,
  taxCaseIssues,
  type TaxIssue,
} from '../common/tax-cases';
import { readTaxFields } from '../ustva/tax-source';
import { textArray } from '../common/sql-arrays';

export interface NoVatPurchasePlan {
  components: never[];
  blocking_issues: TaxIssue[];
}
export type NoVatPurchasePlans = Record<string, NoVatPurchasePlan>;
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

interface NoVatLookups {
  /** Accounts of the tenant by id (only the ids asked for need to exist). */
  accounts: Map<string, { id: string; number: string; framework: string }>;
  /** Source ids that already own technical tax rows (retained rows too). */
  componentSources: Set<string>;
  /** Referenced reversal rows, exactly as `select * from bookings`. */
  bookings: Map<string, Record<string, unknown>>;
}

const eligible = (row: Record<string, unknown>) =>
  isNoVatPurchaseFields(readTaxFields(row)) ||
  row.tax_rule_version === NO_VAT_PURCHASE_RULE_VERSION;
/** 2026.2 rows, and 2027.1 rows with the no-VAT purchase facts. */
const noVatRuleRow = (row: Record<string, unknown>) =>
  isNoVatPurchaseRuleRow(row.tax_rule_version, readTaxFields(row));

/** The new rule has no SQL calculator. Resolve accounts in the same tenant and
 * run the shared semantic gate before recognizing an empty component plan.
 * A tax amount of zero alone never selects this path.
 */
export async function inspectNoVatPurchase(
  tx: DbExecutor,
  tenant: string,
  row: Record<string, unknown>,
): Promise<NoVatPurchasePlan | null> {
  const [plan] = await inspectNoVatPurchases(tx, tenant, [row]);
  return plan;
}

/** Plans in the order of `rows`; null for a row outside the no-VAT rule. */
export async function inspectNoVatPurchases(
  tx: DbExecutor,
  tenant: string,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<Array<NoVatPurchasePlan | null>> {
  const selected = rows.filter(eligible);
  if (!selected.length) return rows.map(() => null);
  const lookups = await readNoVatLookups(tx, tenant, selected);
  return rows.map((row) =>
    eligible(row) ? noVatPurchasePlan(tenant, row, lookups) : null,
  );
}

/** One round for accounts and component sources, one for reversal rows. */
async function readNoVatLookups(
  tx: DbExecutor,
  tenant: string,
  rows: ReadonlyArray<Record<string, unknown>>,
): Promise<NoVatLookups> {
  const lookups: NoVatLookups = {
    accounts: new Map(),
    componentSources: new Set(),
    bookings: new Map(),
  };
  const accountIds = rows.flatMap((row) => [
    row.coa_id ?? null,
    row.counter_coa_id ?? null,
  ]);
  const sourceIds = rows.flatMap((row) =>
    typeof row.id === 'string' ? [row.id] : [],
  );
  const found =
    await tx.execute(sql`select 'a' as kind,id::text as id,number,framework
    from chart_of_accounts where tenant_id=${tenant}
      and id=any(array[${sql.join(
        accountIds.map((id) => sql`${id}::uuid`),
        sql`,`,
      )}]::uuid[])
    union all
    select distinct 'c',tax_source_booking_id::text,null,null from bookings
    where tenant_id=${tenant} and tax_source_booking_id=any(${textArray(sourceIds)}::uuid[])`);
  for (const r of found.rows as Array<{
    kind: 'a' | 'c';
    id: string;
    number: string;
    framework: string;
  }>) {
    if (r.kind === 'a')
      lookups.accounts.set(r.id, {
        id: r.id,
        number: r.number,
        framework: r.framework,
      });
    else lookups.componentSources.add(r.id);
  }
  const references = rows.flatMap((row) =>
    [row.reversal_of, row.reversed_by].filter((id) => id != null),
  );
  if (references.length) {
    const other = await tx.execute(
      sql`select * from bookings where tenant_id=${tenant} and id=any(array[${sql.join(
        references.map((id) => sql`${id}::uuid`),
        sql`,`,
      )}]::uuid[])`,
    );
    for (const r of other.rows as Array<Record<string, unknown>>)
      lookups.bookings.set(String(r.id), r);
  }
  return lookups;
}

function noVatPurchasePlan(
  tenant: string,
  row: Record<string, unknown>,
  lookups: NoVatLookups,
): NoVatPurchasePlan {
  const account = (id: unknown) =>
    typeof id === 'string' ? lookups.accounts.get(id) : undefined;
  const debit = account(row.coa_id);
  const credit = account(row.counter_coa_id);
  const fields = readTaxFields(row);
  const issues = taxCaseIssues(
    {
      ...row,
      ...fields,
      posting_kind: String(row.posting_kind),
      amount: Number(row.amount),
      tax_amount: Number(row.tax_amount),
      booking_date: day(row.booking_date),
      tax_date: row.tax_date == null ? null : day(row.tax_date),
      coa_number: debit?.number,
      coa_framework: debit?.framework,
      counter_coa_number: credit?.number,
      counter_coa_framework: credit?.framework,
    },
    'posting',
  );
  const add = (code: string, message: string) => issues.push({ code, message });
  if (row.tenant_id !== undefined && row.tenant_id !== tenant)
    add(
      'tax_component_tenant_mismatch',
      'Der Buchungsursprung gehört nicht zum Mandanten.',
    );
  // Include retained rows too. An archived technical row is not permission to
  // hide an inconsistent source's tax effect.
  if (typeof row.id === 'string' && lookups.componentSources.has(row.id))
    add(
      'tax_components_incomplete',
      'Aufwand ohne Umsatzsteuer darf keine Steuerkomponenten besitzen.',
    );
  for (const [reference, reversing] of [
    [row.reversal_of, true],
    [row.reversed_by, false],
  ] as const) {
    if (reference == null) continue;
    const other =
      typeof reference === 'string'
        ? lookups.bookings.get(reference)
        : undefined;
    const same =
      other &&
      [
        'coa_id',
        'counter_coa_id',
        'currency',
        'contact_id',
        'category_id',
        'document_number',
        'foreign_iban',
        'posting_kind',
      ].every((key) => (other[key] ?? null) === (row[key] ?? null));
    const sameTax =
      other && JSON.stringify(readTaxFields(other)) === JSON.stringify(fields);
    const reciprocal =
      other &&
      (reversing
        ? row.status === 'draft'
          ? other.status === 'posted' && other.reversed_by == null
          : other.status === 'reversed' && other.reversed_by === row.id
        : row.status === 'reversed' &&
          other.reversal_of === row.id &&
          ['posted', 'reversed'].includes(String(other.status)));
    if (
      !other ||
      !same ||
      !sameTax ||
      !reciprocal ||
      Number(other.amount) !== -Number(row.amount) ||
      Number(other.tax_amount) !== 0 ||
      (reversing
        ? day(row.booking_date) < day(other.booking_date)
        : day(other.booking_date) < day(row.booking_date))
    )
      add(
        'tax_component_reversal_source_invalid',
        'Der Stornobezug stimmt nicht mit der unveränderten ursprünglichen Aufwandsbuchung überein.',
      );
  }
  return { components: [], blocking_issues: issues };
}

/** Server-evaluated plans for query consumers. SQL only selects a supplied plan
 * by persisted identity; no business rule, SQL function or global bypass added.
 * All rows share one lookup round instead of two to four queries per row.
 */
export async function readNoVatPurchasePlans(
  tx: DbExecutor,
  tenant: string,
): Promise<NoVatPurchasePlans> {
  const found =
    await tx.execute(sql`select * from bookings where tenant_id=${tenant}
    and tax_rule_version in (${NO_VAT_PURCHASE_RULE_VERSION},${TAX_RULE_VERSION_2027})`);
  const rows = (
    found.rows as Array<Record<string, unknown> & { id: string }>
  ).filter((row) => noVatRuleRow(row) && eligible(row));
  const plans: NoVatPurchasePlans = {};
  if (rows.length === 0) return plans;
  const lookups = await readNoVatLookups(tx, tenant, rows);
  for (const row of rows)
    plans[row.id] = noVatPurchasePlan(tenant, row, lookups);
  return plans;
}

/** Preserve the legacy reader for every existing combination. */
export async function taxComponentsValid(
  tx: DbExecutor,
  tenant: string,
  id: string,
): Promise<boolean> {
  return (await validTaxComponents(tx, tenant, [id])).has(id.toLowerCase());
}

/** The IDs among `ids` whose stored tax legs match their source. */
export async function validTaxComponents(
  tx: DbExecutor,
  tenant: string,
  ids: readonly string[],
): Promise<Set<string>> {
  const found =
    await tx.execute(sql`select b.*,booking_tax_components_valid(b) as valid
    from bookings b where b.tenant_id=${tenant} and b.id=any(${textArray(ids)}::uuid[])`);
  const rows = found.rows as Array<Record<string, unknown> & { id: string }>;
  const plans = await inspectNoVatPurchases(tx, tenant, rows);
  return new Set(
    rows.flatMap((row, index) => {
      const plan = plans[index];
      const valid = plan
        ? plan.blocking_issues.length === 0 &&
          (['posted', 'reversed'].includes(String(row.status)) ||
            (row.status === 'draft' &&
              row.journal_draft_version === 'period-lock-v1' &&
              row.journal_group_id != null))
        : row.valid === true;
      return valid ? [row.id] : [];
    }),
  );
}

/** Apply only to new-rule rows. Do not add derived keys to historical snapshots. */
export async function resolveNoVatComponentValidity(
  tx: DbExecutor,
  tenant: string,
  rows: Record<string, unknown>[],
): Promise<void> {
  const selected = rows.filter(
    (row): row is Record<string, unknown> & { id: string } =>
      noVatRuleRow(row) && typeof row.id === 'string',
  );
  if (!selected.length) return;
  const valid = await validTaxComponents(
    tx,
    tenant,
    selected.map((row) => row.id),
  );
  const evidence = await inspectBookingEvidences(
    tx,
    tenant,
    new Map(
      selected.flatMap((row) =>
        ['posted', 'reversed'].includes(String(row.status))
          ? [[row.id, []] as [string, string[]]]
          : [],
      ),
    ),
  );
  for (const row of selected)
    row.tax_components_valid =
      valid.has(row.id) && evidence.get(row.id)?.status !== 'missing';
}
