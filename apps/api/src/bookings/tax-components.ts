import { ConflictException, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { type DbExecutor, writeAudit, writeAudits } from '../common/audit';
import {
  normalizeTaxFields,
  taxCaseIssues,
  type TaxCaseRow,
  type TaxIssue,
} from '../common/tax-cases';
import { tenantId } from '../common/tenant';
import { textArray } from '../common/sql-arrays';
import { evidenceStatusSql } from './booking-states';
import { inspectNoVatPurchases, validTaxComponents } from './no-vat-purchase';
import {
  assertWorkflowRecordActive,
  removedBookings,
  workflowRecordFilter,
} from '../common/workflow-removal';

export interface TaxComponent {
  coa_id: string;
  counter_coa_id: string;
  amount: number;
  parent_booking_id: string | null;
  component: string;
}
export interface TaxComponentInspection {
  components: TaxComponent[];
  blocking_issues: TaxIssue[];
}
type Source = { id: string; [key: string]: unknown };
interface StoredComponent extends Source {
  coa_id: string;
  counter_coa_id: string;
  amount: string | number;
  status: string;
  reversal_of: string | null;
  reversed_by: string | null;
}
const CORE = new Set([
  'domestic-sale',
  'domestic-purchase',
  'rc-incoming-eu-service',
  'rc-incoming-foreign-service',
]);
const day = (value: unknown): string | undefined =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : typeof value === 'string'
      ? value.slice(0, 10)
      : undefined;
const nullableNumber = (value: unknown): number | null =>
  value === null || value === undefined ? null : Number(value);
const blocked = (error: string, blocking_issues?: TaxIssue[]): never => {
  throw new ConflictException({
    error,
    ...(blocking_issues ? { blocking_issues } : {}),
  });
};

async function readSources(
  tx: DbExecutor,
  tenant: string,
  ids: readonly string[],
) {
  const result =
    await tx.execute(sql`select b.*,a.number as coa_number,a.framework as coa_framework,
    c.number as counter_coa_number,c.framework as counter_coa_framework
    from bookings b left join chart_of_accounts a on a.tenant_id=b.tenant_id and a.id=b.coa_id
    left join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.counter_coa_id
    where b.tenant_id=${tenant} and b.id=any(${textArray(ids)}::uuid[])`);
  if (result.rows.length !== ids.length)
    throw new NotFoundException({ error: 'not_found' });
  return result.rows as Source[];
}

/** Read-only, no locks and no guessed accounts. Only the persisted same-tenant
 * source is authoritative; supplied display/account metadata is never trusted.
 * Evidence and period admission remain the transaction-bound posting gate's job.
 */
export async function inspectTaxComponents(
  tx: DbExecutor,
  tenant: string,
  source: Source,
): Promise<TaxComponentInspection> {
  await assertWorkflowRecordActive(tx, 'booking', source.id);
  const [inspection] = (
    await inspectActiveTaxComponents(tx, tenant, [source.id])
  ).values();
  return inspection;
}

/** The same decision for many bookings the caller already knows to be active. */
export async function inspectActiveTaxComponents(
  tx: DbExecutor,
  tenant: string,
  ids: readonly string[],
): Promise<Map<string, TaxComponentInspection>> {
  const inspections = new Map<string, TaxComponentInspection>();
  if (!ids.length) return inspections;
  const rows: Source[] = [];
  for (const row of await readSources(tx, tenant, ids)) {
    if (row.posting_kind === 'manual-tax' || row.tax_source_booking_id != null)
      inspections.set(row.id, {
        components: [],
        blocking_issues: [
          {
            code: 'tax_component_source_invalid',
            message:
              'Eine Steuerkomponente darf nicht selbst als Nettoquelle festgeschrieben werden.',
          },
        ],
      });
    else if (
      !['manual', 'import'].includes(String(row.posting_kind)) ||
      !CORE.has(String(row.tax_category))
    )
      inspections.set(row.id, { components: [], blocking_issues: [] });
    else rows.push(row);
  }
  const noVat = await inspectNoVatPurchases(tx, tenant, rows);
  const planned = rows.filter((row, index) => {
    const plan = noVat[index];
    if (plan) inspections.set(row.id, plan);
    return !plan;
  });
  if (!planned.length) return inspections;
  // The SQL calculator is also used by the deferred guard, so account direction,
  // minor-unit rounding and component cardinality cannot diverge between writers.
  const result =
    await tx.execute(sql`select b.id,booking_tax_component_plan(b) as plan
    from bookings b where b.tenant_id=${tenant} and b.id=any(${textArray(planned.map((row) => row.id))}::uuid[])`);
  const plans = new Map(
    (result.rows as Array<{ id: string; plan: TaxComponentInspection }>).map(
      ({ id, plan }) => [id, plan],
    ),
  );
  for (const row of planned) {
    const fields = {
      ...row,
      amount: Number(row.amount),
      tax_amount: Number(row.tax_amount),
      tax_rate: nullableNumber(row.tax_rate),
      input_tax_deduction_percent: nullableNumber(
        row.input_tax_deduction_percent,
      ),
      booking_date: day(row.booking_date),
      tax_date: row.tax_date == null ? null : day(row.tax_date),
    } as unknown as TaxCaseRow; // Raw SQL fields are validated by taxCaseIssues below.
    const blocking_issues = taxCaseIssues(fields, 'posting');
    const plan = plans.get(row.id);
    if (!plan) throw new NotFoundException({ error: 'not_found' });
    for (const issue of plan.blocking_issues)
      if (!blocking_issues.some((existing) => existing.code === issue.code))
        blocking_issues.push(issue);
    if (
      plan.components.some(
        (component) => !Number.isSafeInteger(component.amount),
      )
    )
      blocking_issues.push({
        code: 'unsafe_money_amount',
        message:
          'Der Steuerkomponentenbetrag ist keine sichere Minor-Unit-Ganzzahl.',
      });
    inspections.set(row.id, {
      components: blocking_issues.length ? [] : plan.components,
      blocking_issues,
    });
  }
  return inspections;
}

/** Preview-only: accept a draft source whose lock-time component plan is clean.
 * Persisted legs materialize at lock; the same `inspectTaxComponents` planner
 * that gates `inspectPosting` decides. Genuinely broken drafts stay invalid
 * (blocker, excluded from totals). Never throws: fail closed.
 */
export async function resolveDraftComponentValidity(
  tx: DbExecutor,
  tenant: string,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  const drafts = rows.filter(
    (row): row is Record<string, unknown> & { id: string } =>
      row.status === 'draft' &&
      row.posting_kind === 'manual' &&
      CORE.has(String(row.tax_category)) &&
      row.tax_components_valid !== true &&
      typeof row.id === 'string',
  );
  if (!drafts.length) return;
  const removed = await removedBookings(
    tx,
    tenant,
    drafts.map((row) => row.id),
  );
  const active = drafts.filter((row) => !removed.has(row.id));
  const clean = async (ids: string[]) => {
    try {
      const inspections = await inspectActiveTaxComponents(tx, tenant, ids);
      return ids.filter((id) => !inspections.get(id)!.blocking_issues.length);
    } catch {
      return null;
    }
  };
  const ids = active.map((row) => row.id);
  let valid = await clean(ids);
  if (!valid) {
    // One unreadable row must not hide the others.
    valid = [];
    for (const id of ids) valid.push(...((await clean([id])) ?? []));
  }
  const passed = new Set(valid);
  for (const row of active)
    if (passed.has(row.id)) row.tax_components_valid = true;
}

async function readComponents(
  tx: DbExecutor,
  tenant: string,
  sourceIds: readonly string[],
): Promise<Map<string, StoredComponent[]>> {
  const result =
    await tx.execute(sql`select * from bookings where tenant_id=${tenant}
    and tax_source_booking_id=any(${textArray(sourceIds)}::uuid[])
    and ${workflowRecordFilter('booking', sql`bookings.id`)} order by coa_id,counter_coa_id,id`);
  const components = new Map<string, StoredComponent[]>(
    sourceIds.map((id) => [id, []]),
  );
  for (const row of result.rows as StoredComponent[])
    components.get(String(row.tax_source_booking_id))!.push(row);
  return components;
}
async function verifyComponents(
  tx: DbExecutor,
  tenant: string,
  sourceIds: readonly string[],
) {
  if (!sourceIds.length) return;
  const result = await tx.execute(
    sql`select id from ${evidenceStatusSql(
      tenant,
      sql`select unnest(${textArray(sourceIds)}::uuid[])`,
    )} s where status<>'missing'`,
  );
  const proven = new Set(
    (result.rows as Array<{ id: string }>).map((r) => r.id),
  );
  const valid = await validTaxComponents(tx, tenant, sourceIds);
  if (sourceIds.some((id) => !proven.has(id) || !valid.has(id)))
    blocked('tax_components_incomplete');
}
const assertComponents = (plan: TaxComponent[], rows: StoredComponent[]) => {
  for (const leg of plan) {
    const row = rows.find(
      (item) =>
        item.coa_id === leg.coa_id &&
        item.counter_coa_id === leg.counter_coa_id,
    );
    if (!row || Number(row.amount) !== leg.amount)
      blocked('tax_components_incomplete');
  }
};

/** Call within the source posting transaction, after each source is posted and
 * its original evidence is saved. For a reversal, first post the signed source
 * and set its original to reversed. This writes real pair-ledger rows, not
 * balances. It never commits, changes the source amount, or fabricates
 * evidence. Retry is accepted only for a complete, exactly verified existing
 * component group.
 */
export async function writeTaxComponents(
  tx: DbExecutor,
  tenant: string,
  sourceIds: readonly string[],
  actor: string,
): Promise<void> {
  if (tenantId() !== tenant) blocked('tax_component_tenant_mismatch');
  if (!sourceIds.length) return;
  await tx.execute(sql`select journal_lock_tenant(${tenant}::uuid)`);
  await tx.execute(
    sql`select id from bookings where tenant_id=${tenant} and id=any(${textArray(sourceIds)}::uuid[]) order by id for update`,
  );
  const sources = await readSources(tx, tenant, sourceIds);
  for (const id of await removedBookings(tx, tenant, sourceIds))
    await assertWorkflowRecordActive(tx, 'booking', id);
  const inspections = await inspectActiveTaxComponents(tx, tenant, sourceIds);
  const stored = await readComponents(tx, tenant, sourceIds);
  const missingEvidence = await tx.execute(
    sql`select id from ${evidenceStatusSql(
      tenant,
      sql`select unnest(${textArray(sourceIds)}::uuid[])`,
    )} s where status='missing'`,
  );
  const unproven = new Set(
    (missingEvidence.rows as Array<{ id: string }>).map((row) => row.id),
  );

  const legs: Array<{
    id: string;
    source_id: string;
    leg: TaxComponent;
    stamp: ReturnType<typeof normalizeTaxFields>;
    original: StoredComponent | undefined;
  }> = [];
  const complete: string[] = [];
  const reversed: string[] = [];
  for (const source of sources) {
    const inspection = inspections.get(source.id)!;
    if (inspection.blocking_issues.length)
      blocked('tax_components_blocked', inspection.blocking_issues);
    if (!['posted', 'reversed'].includes(String(source.status)))
      blocked('tax_component_source_not_posted');
    if (
      source.posting_kind !== 'manual' ||
      !CORE.has(String(source.tax_category))
    )
      continue;
    complete.push(source.id);
    if (stored.get(source.id)!.length || inspection.components.length === 0)
      continue;
    if (source.status !== 'posted') blocked('tax_component_source_not_posted');
    if (unproven.has(source.id)) blocked('booking_evidence_required');
    let originals: StoredComponent[] = [];
    if (typeof source.reversal_of === 'string') {
      originals = await reversedComponents(
        tx,
        tenant,
        source.id,
        source.reversal_of,
        inspection.components,
      );
      reversed.push(source.reversal_of);
    }
    const stamp = normalizeTaxFields({
      tax_category: null,
      tax_subcase: null,
      tax_rate_status: 'not-applicable',
      tax_rate: null,
      input_tax_deduction: 'not-applicable',
      input_tax_deduction_percent: null,
      input_tax_deduction_basis: null,
      input_tax_deduction_reason: null,
      tax_context: {},
      // Components carry their source's rule version (2026.1, 2027.1, or the
      // original's stamp on a reversal).
      tax_rule_version: String(source.tax_rule_version),
    });
    for (const leg of inspection.components)
      legs.push({
        id: randomUUID(),
        source_id: source.id,
        leg,
        stamp,
        original: originals.find(
          (old) =>
            old.coa_id === leg.coa_id &&
            old.counter_coa_id === leg.counter_coa_id,
        ),
      });
  }

  if (legs.length) {
    const rows = legs.map(({ id, source_id, leg, stamp, original }) => ({
      ...stamp,
      ...leg,
      id,
      source_id,
      notes: `Steuerkomponente ${leg.component} zu ${source_id}`,
      reversal_of: original?.id ?? null,
    }));
    // SELECT copies immutable source dates and business references without a
    // lossy JS money/date conversion; every technical tax field is explicit.
    const inserted =
      await tx.execute(sql`insert into bookings (id,tenant_id,type,bank_account_id,parent_booking_id,
      booking_date,tax_date,coa_id,counter_coa_id,amount,currency,tax_category,tax_subcase,tax_rate_status,tax_rate,tax_amount,
      input_tax_deduction,input_tax_deduction_percent,input_tax_deduction_basis,input_tax_deduction_reason,
      tax_context,tax_model_version,tax_rule_version,posting_kind,tax_source_booking_id,
      invoice_id,invoice_payment_id,invoice_correction_id,invoice_refund_id,monthly_service_event_id,
      contact_id,category_id,document_number,foreign_iban,notes,status,posted_at,reversal_of,reversed_by,created_at,updated_at,journal_draft_version,journal_group_id)
      select l.id,b.tenant_id,'entry',null,l.parent_booking_id,b.booking_date,b.tax_date,
      l.coa_id,l.counter_coa_id,l.amount,b.currency,
      l.tax_category,l.tax_subcase,l.tax_rate_status,l.tax_rate,0,
      l.input_tax_deduction,l.input_tax_deduction_percent,l.input_tax_deduction_basis,l.input_tax_deduction_reason,
      l.tax_context,l.tax_model_version,l.tax_rule_version,'manual-tax',b.id,
      null,null,null,null,null,b.contact_id,b.category_id,b.document_number,b.foreign_iban,
      l.notes,'draft',null,l.reversal_of,null,now(),now(),'period-lock-v1',coalesce(b.journal_group_id,b.id)
      from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as l(id uuid,source_id uuid,parent_booking_id uuid,coa_id uuid,counter_coa_id uuid,amount bigint,
        tax_category text,tax_subcase text,tax_rate_status text,tax_rate numeric,input_tax_deduction text,input_tax_deduction_percent numeric,
        input_tax_deduction_basis text,input_tax_deduction_reason text,tax_context jsonb,tax_model_version text,tax_rule_version text,notes text,reversal_of uuid)
      join bookings b on b.tenant_id=${tenant} and b.id=l.source_id and b.status='posted' returning id`);
    if (inserted.rows.length !== legs.length)
      blocked('tax_component_source_not_posted');
    await tx.execute(
      sql`update bookings set status='posted',posted_at=now(),updated_at=now() where tenant_id=${tenant} and id=any(${textArray(legs.map((leg) => leg.id))}::uuid[])`,
    );
    for (const { id, source_id, original } of legs) {
      if (!original) continue;
      const updated =
        await tx.execute(sql`update bookings set status='reversed',reversed_by=${id}::uuid,updated_at=now()
        where tenant_id=${tenant} and id=${original.id}::uuid and status='posted' and reversed_by is null returning id`);
      if (updated.rows.length !== 1) blocked('tax_component_reversal_changed');
      await writeAudit(tx, {
        actor,
        action: 'booking.reverse',
        entity: 'booking',
        entityId: original.id,
        reason: `Steuerkomponentenstorno über Nettoquelle ${source_id}`,
        before: original,
        after: { status: 'reversed', reversed_by: id },
      });
    }
    await writeAudits(
      tx,
      legs.map(({ id, source_id, leg, stamp, original }) => ({
        actor,
        action: 'booking.tax-component.post',
        entity: 'booking',
        entityId: id,
        after: {
          ...leg,
          ...stamp,
          tax_amount: 0,
          posting_kind: 'manual-tax',
          tax_source_booking_id: source_id,
          reversal_of: original?.id ?? null,
          status: 'posted',
        },
      })),
    );
  }
  await verifyComponents(tx, tenant, [...new Set([...complete, ...reversed])]);
  const written = await readComponents(tx, tenant, complete);
  for (const id of complete)
    assertComponents(inspections.get(id)!.components, written.get(id)!);
}

/** The posted legs a reversal has to mirror one to one. */
async function reversedComponents(
  tx: DbExecutor,
  tenant: string,
  sourceId: string,
  originalId: string,
  components: TaxComponent[],
): Promise<StoredComponent[]> {
  const previous =
    await tx.execute(sql`select o.id from bookings o join bookings b
    on b.tenant_id=o.tenant_id and b.reversal_of=o.id
    where b.tenant_id=${tenant} and b.id=${sourceId}::uuid and o.status='reversed' and o.reversed_by=b.id
    and o.posting_kind='manual' and o.tax_source_booking_id is null
    and b.amount::numeric=-o.amount::numeric and b.tax_amount::numeric=-o.tax_amount::numeric
    and booking_tax_fields(b)=booking_tax_fields(o)
    and row(b.coa_id,b.counter_coa_id,b.currency,b.contact_id,b.category_id,b.document_number,b.foreign_iban)
      is not distinct from row(o.coa_id,o.counter_coa_id,o.currency,o.contact_id,o.category_id,o.document_number,o.foreign_iban)
    and b.booking_date>=o.booking_date`);
  if (previous.rows.length !== 1)
    blocked('tax_component_reversal_source_invalid');
  const originals = (await readComponents(tx, tenant, [originalId])).get(
    originalId,
  )!;
  if (
    originals.length !== components.length ||
    components.some(
      (leg) =>
        !originals.some(
          (old) =>
            old.coa_id === leg.coa_id &&
            old.counter_coa_id === leg.counter_coa_id &&
            Number(old.amount) === -leg.amount &&
            old.status === 'posted' &&
            old.reversed_by === null,
        ),
    )
  )
    blocked('tax_component_reversal_source_invalid');
  return originals;
}
