import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { inspectBookingEvidence } from '../common/booking-evidence';
import {
  isNoVatPurchaseFields,
  NO_VAT_PURCHASE_RULE_VERSION,
  taxCaseIssues,
  type TaxIssue,
} from '../common/tax-cases';
import { readTaxFields } from '../ustva/tax-source';

export interface NoVatPurchasePlan {
  components: never[];
  blocking_issues: TaxIssue[];
}
export type NoVatPurchasePlans = Record<string, NoVatPurchasePlan>;
const day = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

/** The new rule has no SQL calculator. Resolve accounts in the same tenant and
 * run the shared semantic gate before recognizing an empty component plan.
 * A tax amount of zero alone never selects this path.
 */
export async function inspectNoVatPurchase(
  tx: DbExecutor,
  tenant: string,
  row: Record<string, unknown>,
): Promise<NoVatPurchasePlan | null> {
  if (
    !isNoVatPurchaseFields(readTaxFields(row)) &&
    row.tax_rule_version !== NO_VAT_PURCHASE_RULE_VERSION
  )
    return null;
  const accounts =
    await tx.execute(sql`select id,number,framework from chart_of_accounts
    where tenant_id=${tenant} and id in (${row.coa_id ?? null}::uuid,${row.counter_coa_id ?? null}::uuid)`);
  const list = accounts.rows as Array<{
    id: string;
    number: string;
    framework: string;
  }>;
  const debit = list.find((a) => a.id === row.coa_id);
  const credit = list.find((a) => a.id === row.counter_coa_id);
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
  if (typeof row.id === 'string') {
    // Include retained rows too. An archived technical row is not permission to
    // hide an inconsistent source's tax effect.
    const components = await tx.execute(sql`select id from bookings
      where tenant_id=${tenant} and tax_source_booking_id=${row.id}::uuid`);
    if (components.rows.length)
      add(
        'tax_components_incomplete',
        'Aufwand ohne Umsatzsteuer darf keine Steuerkomponenten besitzen.',
      );
  }
  for (const [reference, reversing] of [
    [row.reversal_of, true],
    [row.reversed_by, false],
  ] as const) {
    if (reference == null) continue;
    const found = await tx.execute(
      sql`select * from bookings where tenant_id=${tenant} and id=${reference}::uuid`,
    );
    const other = found.rows[0] as Record<string, unknown> | undefined;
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
 */
export async function readNoVatPurchasePlans(
  tx: DbExecutor,
  tenant: string,
): Promise<NoVatPurchasePlans> {
  const found =
    await tx.execute(sql`select * from bookings where tenant_id=${tenant}
    and tax_rule_version=${NO_VAT_PURCHASE_RULE_VERSION}`);
  const plans: NoVatPurchasePlans = {};
  for (const row of found.rows as Array<
    Record<string, unknown> & { id: string }
  >) {
    const plan = await inspectNoVatPurchase(tx, tenant, row);
    if (plan) plans[row.id] = plan;
  }
  return plans;
}

/** Preserve the legacy reader for every existing combination. */
export async function taxComponentsValid(
  tx: DbExecutor,
  tenant: string,
  id: string,
): Promise<boolean> {
  const found =
    await tx.execute(sql`select b.*,booking_tax_components_valid(b) as valid
    from bookings b where b.tenant_id=${tenant} and b.id=${id}::uuid`);
  const row = found.rows[0] as Record<string, unknown> | undefined;
  if (!row) return false;
  const plan = await inspectNoVatPurchase(tx, tenant, row);
  if (!plan) return row.valid === true;
  return (
    plan.blocking_issues.length === 0 &&
    (['posted', 'reversed'].includes(String(row.status)) ||
      (row.status === 'draft' &&
        row.journal_draft_version === 'period-lock-v1' &&
        row.journal_group_id != null))
  );
}

/** Apply only to new-rule rows. Do not add derived keys to historical snapshots. */
export async function resolveNoVatComponentValidity(
  tx: DbExecutor,
  tenant: string,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (const row of rows) {
    if (
      row.tax_rule_version === NO_VAT_PURCHASE_RULE_VERSION &&
      typeof row.id === 'string'
    ) {
      row.tax_components_valid = await taxComponentsValid(tx, tenant, row.id);
      if (['posted', 'reversed'].includes(String(row.status))) {
        const evidence = await inspectBookingEvidence(tx, row.id, tenant);
        if (evidence.status === 'missing') row.tax_components_valid = false;
      }
    }
  }
}
