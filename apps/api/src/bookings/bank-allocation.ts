import { NotFoundException } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import {
  assertWorkflowRecordActive,
  workflowRecordFilter,
} from '../common/workflow-removal';
import type { TaxFields } from '../common/tax-cases';
import { randomUUID } from 'node:crypto';
import {
  inspectNoVatPurchase,
  readNoVatPurchasePlans,
  type NoVatPurchasePlans,
} from './no-vat-purchase';

export interface BankAllocationIssue {
  code: string;
  message: string;
}

export interface BankTaxComponent {
  coa_id: string;
  counter_coa_id: string;
  amount: number;
  parent_booking_id: string | null;
  component: string;
}

/** Already parsed minor units and normalized tax fields, not an HTTP DTO. */
export interface BankEffectIntent extends Partial<TaxFields> {
  bank_coa_id: string | null;
  parent_booking_id: string | null;
  coa_id: string | null;
  counter_coa_id: string | null;
  amount: number;
  tax_amount?: number;
  currency: string;
  id?: string;
  type?: string;
  status?: string;
  posting_kind?: string;
  booking_date?: string;
  tax_date?: string | null;
  reversal_of?: string | null;
  tax_source_booking_id?: string | null;
  invoice_id?: string | null;
  invoice_payment_id?: string | null;
  invoice_correction_id?: string | null;
  invoice_refund_id?: string | null;
  monthly_service_event_id?: string | null;
}

export interface ProjectedBankEffect {
  /** Signed pair effect plus still-unmaterialized, bank-parented tax legs. */
  effect: number;
  source_effect: number;
  tax_effect: number;
  components: BankTaxComponent[];
  blocking_issues: BankAllocationIssue[];
  valid: boolean;
}

export interface BankAllocation {
  id: string;
  booking_date: string;
  amount: number;
  currency: string;
  status: string;
  bank_account_id: string | null;
  coa_id: string | null;
  bank_coa_id: string | null;
  /** Current 0049 ledger effect, including detached recursive reversals. */
  ledger_allocated: number;
  posted_allocated: number;
  /** Additional tax effect reserved by drafts, never by posted sources. */
  reserved_tax: number;
  /** ledger_allocated + reserved_tax. Use this and remainder in write guards. */
  allocated: number;
  remainder: number;
  /** Structural/source/chain validity plus tax-plan and direction validity. */
  valid: boolean;
  child_count: number;
  consumed_invoice_payment: boolean;
  /** Strictly unused, not merely zero net effect after a reversal. */
  unused: boolean;
  allocation_status: 'unassigned' | 'partial' | 'complete';
  journal_status: 'unposted' | 'partial' | 'posted';
  blocking_issues: BankAllocationIssue[];
  /** Deterministic database snapshot including family, plans and payment links. */
  source_state: Record<string, unknown>;
  source_fingerprint: string;
  entry_effects: BankAllocationEntryEffect[];
}

export interface BankAllocationEntryEffect {
  id: string;
  root_id: string;
  source_effect: number;
  tax_effect: number;
  effect: number;
  valid: boolean;
}

/** All matches matter: multiple matches invalidate allocation in 0049. */
export function bankAccountSql(bank: SQL = sql`b`): SQL {
  return sql`select a.id from chart_of_accounts a where a.tenant_id=${bank}.tenant_id and
    (a.id=${bank}.coa_id or (${bank}.coa_id is null and exists(
      select 1 from bank_accounts ba where ba.tenant_id=${bank}.tenant_id and ba.id=${bank}.bank_account_id and ba.skr_account=a.number)))`;
}

const EMPTY_PLAN = sql`jsonb_build_object('components','[]'::jsonb,'blocking_issues','[]'::jsonb)`;

/** Same pair sign as 0049; import polarity is explicit, never a blanket abs(). */
export function signedBankEffectSql(
  entry: SQL,
  bankCoaId: SQL,
  direction: SQL = sql`case when ${entry}.posting_kind='import' and ${entry}.amount<0 then -1 else 1 end`,
): SQL {
  return sql`case when ${entry}.coa_id=${bankCoaId} then (${direction})*${entry}.amount::numeric
    when ${entry}.counter_coa_id=${bankCoaId} then -(${direction})*${entry}.amount::numeric else 0 end`;
}

/**
 * Only unresolved draft sources reserve planned tax. Posted/reversed sources
 * already have real technical rows in the recursive ledger. Even an invalid
 * draft with materialized components must not count those components twice.
 */
export function draftTaxPlanSql(entry: SQL, plans: NoVatPurchasePlans): SQL {
  return sql`case when ${entry}.status='draft' and ${entry}.reversal_of is null
    and ${entry}.tax_source_booking_id is null
    and ${entry}.posting_kind in ('manual','import')
    and ${entry}.tax_category in ('domestic-sale','domestic-purchase','rc-incoming-eu-service','rc-incoming-foreign-service')
    and not exists(select 1 from bookings tc where tc.tenant_id=${entry}.tenant_id and tc.tax_source_booking_id=${entry}.id and ${workflowRecordFilter('booking', sql`tc.id`)})
    then coalesce(${JSON.stringify(plans)}::jsonb->(${entry}.id::text),booking_tax_component_plan(${entry})) else ${EMPTY_PLAN} end`;
}

/** A SELECT usable as a LATERAL subquery, including for prospective parents. */
export function projectedBankEffectSql(
  entry: SQL,
  bankCoaId: SQL,
  plans: NoVatPurchasePlans,
): SQL {
  return sql`select pair.effect as source_effect, tax.effect as tax_effect,
    pair.effect+tax.effect as effect, plan.value->'components' as components,
    plan.value->'blocking_issues' as blocking_issues,
    (${bankCoaId} is not null and ${entry}.type='entry' and ${entry}.amount<>0
      and ${workflowRecordFilter('booking', sql`${entry}.id`)}
      and ${entry}.coa_id<>${entry}.counter_coa_id
      and exists(select 1 from chart_of_accounts a where a.tenant_id=${entry}.tenant_id and a.id=${entry}.coa_id)
      and exists(select 1 from chart_of_accounts a where a.tenant_id=${entry}.tenant_id and a.id=${entry}.counter_coa_id)
      and jsonb_array_length(plan.value->'blocking_issues')=0) is true as valid
    from lateral (select ${signedBankEffectSql(entry, bankCoaId)} as effect) pair
    cross join lateral (select ${draftTaxPlanSql(entry, plans)} as value) plan
    cross join lateral (select coalesce(sum(${signedBankEffectSql(sql`p`, bankCoaId, sql`1`)}),0) as effect
      from jsonb_to_recordset(plan.value->'components') as p(coa_id uuid,counter_coa_id uuid,amount numeric,parent_booking_id uuid)
      where ${entry}.parent_booking_id is not null and p.parent_booking_id=${entry}.parent_booking_id) tax`;
}

/**
 * Plan a draft intent through the installed SQL component calculator. For a
 * posted/reversed family use readBankAllocation, not a standalone row effect.
 * The caller checks currency, nonzero direction and capacity against the bank.
 */
export async function projectedBankEffect(
  tx: DbExecutor,
  tenant: string,
  intent: BankEffectIntent,
): Promise<ProjectedBankEffect> {
  const { bank_coa_id: bankCoaId, ...fields } = intent;
  const record = {
    type: 'entry',
    status: 'draft',
    posting_kind: 'manual',
    tax_amount: 0,
    ...fields,
    id: intent.id ?? randomUUID(),
    tenant_id: tenant,
  };
  const noVat = await inspectNoVatPurchase(tx, tenant, record);
  const plans: NoVatPurchasePlans = noVat ? { [record.id]: noVat } : {};
  const result = await tx.execute(sql`select effect.*
    from jsonb_populate_record(null::bookings,${JSON.stringify(record)}::jsonb) e
    cross join lateral (${projectedBankEffectSql(sql`e`, sql`${bankCoaId}::uuid`, plans)}) effect`);
  const row = result.rows[0] as ProjectedBankEffect;
  return {
    effect: Number(row.effect),
    source_effect: Number(row.source_effect),
    tax_effect: Number(row.tax_effect),
    valid: row.valid,
    components: row.components.map((c) => ({ ...c, amount: Number(c.amount) })),
    blocking_issues: row.blocking_issues,
  };
}

/**
 * Shared current-state ledger SELECT. The family/evaluated/roots calculation
 * mirrors installed drizzle/0049 (list rows: `bankRowsSql` in bank-read.ts),
 * with no cutoff for current writes. Statuses
 * still come from booking_bank_lifecycle; since drizzle/0075 its allocation
 * status counts the same draft tax reservation, so `complete` and
 * `remainder = 0` agree for valid draft splits.
 * Exclusion removes the edited source and its tax rows, never other roots.
 * Lifecycle statuses describe the full persisted state even with exclusion.
 * Callers performing writes must hold journal_lock_tenant before source locks.
 */
export function bankAllocationSql(
  plans: NoVatPurchasePlans,
  bank: SQL = sql`b`,
  excludeEntryId?: string,
): SQL {
  const excluded = sql`${excludeEntryId ?? null}::uuid`;
  const retained = (
    e: SQL,
  ) => sql`${workflowRecordFilter('booking', sql`${e}.id`)}
    and ${e}.id is distinct from ${excluded}
    and (${excluded} is null or ${e}.tax_source_booking_id is distinct from ${excluded})`;
  return sql`with recursive bank_account as (
    ${bankAccountSql(bank)}
  ), family as (
    select e.id as root_id,e as node,array[e.id] as path,
      case when e.posting_kind='import' and e.amount<0 then -1 else 1 end as direction,
      e.posting_kind='import' as import_chain
    from bookings e where e.tenant_id=${bank}.tenant_id and e.parent_booking_id=${bank}.id
      and e.reversal_of is null and ${retained(sql`e`)}
    union all
    select f.root_id,r,f.path||r.id,
      case when f.import_chain and r.posting_kind='import' then f.direction else 1 end,
      f.import_chain and r.posting_kind='import'
    from family f join bookings r on r.tenant_id=${bank}.tenant_id and r.id=(f.node).reversed_by
    where not r.id=any(f.path) and ${workflowRecordFilter('booking', sql`r.id`)}
  ), evaluated as (
    select f.root_id,e.id,
      case when e.coa_id in (select id from bank_account) then f.direction*e.amount::numeric
        when e.counter_coa_id in (select id from bank_account) then -f.direction*e.amount::numeric else 0 end as effect,
      (e.type='entry' and e.currency=${bank}.currency and e.amount<>0 and e.coa_id<>e.counter_coa_id
       and exists(select 1 from chart_of_accounts a where a.tenant_id=e.tenant_id and a.id=e.coa_id)
       and exists(select 1 from chart_of_accounts a where a.tenant_id=e.tenant_id and a.id=e.counter_coa_id)
       and not exists(select 1 from bookings c where c.tenant_id=e.tenant_id and c.parent_booking_id=e.id and ${workflowRecordFilter('booking', sql`c.id`)})
       and (e.reversal_of is null or exists(select 1 from bookings s where s.tenant_id=e.tenant_id and s.id=e.reversal_of
         and s.status='reversed' and s.reversed_by=e.id and e.booking_date>=s.booking_date
         and e.amount::numeric=-s.amount::numeric and e.tax_amount::numeric=-s.tax_amount::numeric
         and row(e.type,e.coa_id,e.counter_coa_id,e.currency) is not distinct from row(s.type,s.coa_id,s.counter_coa_id,s.currency)))
       and ((e.status in ('draft','posted') and e.reversed_by is null and (e.status<>'draft' or e.reversal_of is null))
         or (e.status='reversed' and exists(select 1 from bookings r where r.tenant_id=e.tenant_id and r.id=e.reversed_by
           and r.reversal_of=e.id and r.status in ('posted','reversed') and r.booking_date>=e.booking_date
           and not r.id=any(f.path) and r.amount::numeric=-e.amount::numeric and r.tax_amount::numeric=-e.tax_amount::numeric
           and row(r.type,r.coa_id,r.counter_coa_id,r.currency) is not distinct from row(e.type,e.coa_id,e.counter_coa_id,e.currency))))) is true as valid,
      e.status in ('posted','reversed') and booking_evidence_status(e)<>'missing' as posted,
      ${draftTaxPlanSql(sql`e`, plans)} as tax_plan
    from family f join bookings e on e.tenant_id=${bank}.tenant_id and e.id=(f.node).id
  ), projected as (
    select e.*,
      coalesce((select sum(case when p.coa_id in (select id from bank_account) then p.amount
        when p.counter_coa_id in (select id from bank_account) then -p.amount else 0 end)
        from jsonb_to_recordset(e.tax_plan->'components') as p(coa_id uuid,counter_coa_id uuid,amount numeric,parent_booking_id uuid)
        where p.parent_booking_id=${bank}.id),0) as tax_effect
    from evaluated e
  ), roots as (
    select root_id,coalesce(sum(effect),0) as effect,
      coalesce(sum(effect) filter(where valid and posted),0) as posted_effect,
      coalesce(bool_and(valid),true) as valid,
      coalesce(sum(tax_effect),0) as tax_effect,
      bool_and(jsonb_array_length(tax_plan->'blocking_issues')=0) as tax_valid
    from projected group by root_id
  ), state as (
    select coalesce(sum(effect),0) as ledger_allocated,coalesce(sum(posted_effect),0) as posted_allocated,
      coalesce(sum(tax_effect),0) as reserved_tax,
      (${workflowRecordFilter('booking', sql`${bank}.id`)}
       and ${bank}.amount<>0 and ${bank}.parent_booking_id is null and ${bank}.reversal_of is null and ${bank}.reversed_by is null
       and ${bank}.status<>'reversed' and (select count(*) from bank_account)=1
       and not exists(select 1 from bookings e where e.tenant_id=${bank}.tenant_id and e.parent_booking_id=${bank}.id
         and ${retained(sql`e`)} and e.id not in (select id from evaluated))
       and coalesce(bool_and(valid and tax_valid and (effect+tax_effect=0 or sign(effect+tax_effect)=sign(${bank}.amount::numeric))),true)) is true as valid
    from roots
  ), snapshot as (
    select jsonb_build_object('source',to_jsonb(${bank}),
      'bank_accounts',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]'::jsonb) from chart_of_accounts a where a.id in (select id from bank_account)),
      'family',(select coalesce(jsonb_agg(jsonb_build_object('root_id',f.root_id,'node',to_jsonb(f.node)) order by f.root_id,(f.node).id),'[]'::jsonb) from family f),
      'children',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) from bookings e where e.tenant_id=${bank}.tenant_id and e.parent_booking_id=${bank}.id and ${retained(sql`e`)}),
      'plans',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'plan',tax_plan) order by id),'[]'::jsonb) from evaluated),
      'payments',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'::jsonb) from invoice_payments p where p.tenant_id=${bank}.tenant_id
        and (p.booking_id=${bank}.id or p.id=${bank}.invoice_payment_id or p.booking_id in (select id from evaluated)
          or p.id in (select (f.node).invoice_payment_id from family f)))) as source_state
  )
  select state.*,ledger_allocated+reserved_tax as allocated,
    ${bank}.amount::numeric-ledger_allocated-reserved_tax as remainder,
    (select id from bank_account order by id limit 1) as bank_coa_id,
    (select count(*)::int from bookings e where e.tenant_id=${bank}.tenant_id and e.parent_booking_id=${bank}.id and ${retained(sql`e`)}) as child_count,
    jsonb_array_length(snapshot.source_state->'payments')>0 as consumed_invoice_payment,
    (select coalesce(jsonb_agg(issue),'[]'::jsonb) from evaluated e cross join lateral jsonb_array_elements(e.tax_plan->'blocking_issues') issue) as blocking_issues,
    (select coalesce(jsonb_agg(jsonb_build_object('id',id,'root_id',root_id,'source_effect',effect,'tax_effect',tax_effect,
      'effect',effect+tax_effect,'valid',valid) order by root_id,id),'[]'::jsonb) from projected) as entry_effects,
    snapshot.source_state,encode(sha256(convert_to(snapshot.source_state::text,'UTF8')),'hex') as source_fingerprint
  from state cross join snapshot`;
}

/** No locks or writes. A missing or foreign-tenant source returns not_found. */
export async function readBankAllocation(
  tx: DbExecutor,
  tenant: string,
  bankId: string,
  excludeEntryId?: string,
): Promise<BankAllocation> {
  await assertWorkflowRecordActive(tx, 'booking', bankId);
  const plans = await readNoVatPurchasePlans(tx, tenant);
  const result =
    await tx.execute(sql`select b.id,b.booking_date::text as booking_date,b.amount,b.currency,b.status,b.bank_account_id,b.coa_id,
    allocation.*,booking_bank_lifecycle(b) as lifecycle
    from bookings b cross join lateral (${bankAllocationSql(plans, sql`b`, excludeEntryId)}) allocation
    where b.tenant_id=${tenant} and b.type='bank' and b.id=${bankId}::uuid`);
  const row = result.rows[0] as
    | (BankAllocation & {
        lifecycle: Pick<BankAllocation, 'allocation_status' | 'journal_status'>;
      })
    | undefined;
  if (!row) throw new NotFoundException({ error: 'not_found' });
  return {
    id: row.id,
    booking_date: row.booking_date,
    amount: Number(row.amount),
    currency: row.currency,
    status: row.status,
    bank_account_id: row.bank_account_id,
    coa_id: row.coa_id,
    bank_coa_id: row.bank_coa_id,
    ledger_allocated: Number(row.ledger_allocated),
    posted_allocated: Number(row.posted_allocated),
    reserved_tax: Number(row.reserved_tax),
    allocated: Number(row.allocated),
    remainder: Number(row.remainder),
    valid: row.valid,
    child_count: Number(row.child_count),
    consumed_invoice_payment: row.consumed_invoice_payment,
    unused: Number(row.child_count) === 0 && !row.consumed_invoice_payment,
    allocation_status: row.lifecycle.allocation_status,
    journal_status: row.lifecycle.journal_status,
    blocking_issues: row.blocking_issues,
    source_state: row.source_state,
    source_fingerprint: row.source_fingerprint,
    entry_effects: row.entry_effects.map((e) => ({
      ...e,
      source_effect: Number(e.source_effect),
      tax_effect: Number(e.tax_effect),
      effect: Number(e.effect),
    })),
  };
}
