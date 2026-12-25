import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { DbExecutor } from '../../common/audit';
import { readDocumentOriginal } from '../../documents/document-storage';
import {
  invoiceServiceContracts,
  invoiceServiceEvents,
} from '../../db/invoice-integration';
import { columnsExcept } from '../../common/sql-columns';
import { componentTaxFields } from '../posting-tax-fields';
import { readInvoiceJournal } from '../journal-state';
import { taxCaseIssues } from '../../common/tax-cases';
import { monthlyServiceDiscountIssues } from '../document-settings';
import { berlinDate } from '../pdf-invoice-policy';
import { RequiredFieldsError } from '../required-fields/errors';
import {
  createContract,
  day,
  MonthlyServiceError,
  transition,
  type AccountRole,
  type ContractInput,
  type MonthlyCommand,
  type MonthlyState,
  type ServiceItemInput,
  type Transition,
} from './domain';

export interface MonthlyContext {
  tenant_id: string;
  actor: string;
}
export interface EvidenceInput {
  document_id: string;
  reason: string;
  /** The document as it is stored. */
  path: string;
  sha256: string;
  bytes: number;
}
export interface RegisterInput {
  invoice_id: string;
  idempotency_key: string;
  domestic_monthly_service_confirmed: boolean;
  separately_agreed_periods_confirmed: boolean;
  evidence: EvidenceInput;
}
export interface AppendInput {
  invoice_id: string;
  idempotency_key: string;
  command: Record<string, unknown>;
  evidence: EvidenceInput;
  source_bank_id?: string;
}
interface ContractRow {
  id: string;
  invoice_id: string;
  request_hash: string;
  initial_state: MonthlyState;
  account_ids: Record<Exclude<AccountRole, 'bank'>, string>;
}
export interface MonthlyEvent extends Transition {
  id: string;
  invoice_id: string;
  version: number;
  request_hash: string;
  command: MonthlyCommand;
  source_bank_id: string | null;
  invoice_payment_id: string | null;
}
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(',')}}`;
}
/** The rows without the document copy older versions put into them. */
const contractColumns = columnsExcept(invoiceServiceContracts, [
  'content_base64',
]);
const eventColumns = columnsExcept(invoiceServiceEvents, ['content_base64']);
const hashOf = (input: RegisterInput | AppendInput) => {
  const { document_id, reason, sha256 } = input.evidence;
  return hash(
    canonical({ ...input, evidence: { document_id, reason, sha256 } }),
  );
};
/** Hashes from before 0080 cover the document itself instead of its hash. */
async function sameRequest(
  ctx: MonthlyContext,
  stored: string,
  input: RegisterInput | AppendInput,
): Promise<boolean> {
  if (stored === hashOf(input)) return true;
  const { document_id, reason, path } = input.evidence;
  const content = await readDocumentOriginal(path, ctx.tenant_id);
  return (
    stored ===
    hash(
      canonical({
        ...input,
        evidence: {
          document_id,
          reason,
          content_base64: content.toString('base64'),
        },
      }),
    )
  );
}
function fail(code: string): never {
  throw new MonthlyServiceError(code);
}
function uuid(value: string) {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    fail('invalid_uuid');
}
async function lock(exec: DbExecutor, ctx: MonthlyContext) {
  uuid(ctx.tenant_id);
  const transactionProbe = randomUUID();
  await exec.execute(
    sql`select set_config('vibe.monthly_transaction',${transactionProbe},true),journal_lock_tenant(${ctx.tenant_id}::uuid)`,
  );
  const probe = await exec.execute(
    sql`select current_setting('vibe.monthly_transaction',true) token`,
  );
  if ((probe.rows[0] as { token: string }).token !== transactionProbe)
    fail('monthly_transaction_required');
  const owner = await exec.execute(
    sql`select booking_evidence_owner(${ctx.tenant_id}::uuid, ${ctx.actor}) allowed`,
  );
  if (!(owner.rows[0] as { allowed: boolean }).allowed)
    fail('monthly_owner_required');
  await exec.execute(sql`select set_config('vibe.actor',${ctx.actor},true)`);
}
async function verifyEvidence(
  exec: DbExecutor,
  ctx: MonthlyContext,
  evidence: EvidenceInput,
) {
  uuid(evidence.document_id);
  if (
    typeof evidence.reason !== 'string' ||
    evidence.reason.trim().length < 10 ||
    evidence.reason.length > 4000
  )
    fail('evidence_reason_required');
  const r =
    await exec.execute(sql`select id from documents where tenant_id=${ctx.tenant_id} and id=${evidence.document_id}
    and path<>'' and bytes=${evidence.bytes} and content_sha256=${evidence.sha256} for share`);
  if (!r.rows.length) fail('evidence_invalid');
  return { sha256: evidence.sha256, bytes: evidence.bytes };
}
async function period(exec: DbExecutor, ctx: MonthlyContext, date: string) {
  day(date, 'date');
  // Same Berlin calendar day as every other "today" rule (berlinDate).
  const today = berlinDate();
  const r = await exec.execute(
    sql`select exists(select 1 from accounting_periods where tenant_id=${ctx.tenant_id} and locked and period=${date.slice(0, 7)}) locked`,
  );
  const row = { ...(r.rows[0] as { locked: boolean }), today };
  if (date > row.today) fail('future_event');
  if (row.locked) fail('period_locked');
  return row.today;
}
async function contractRow(
  exec: DbExecutor,
  ctx: MonthlyContext,
  invoice: string,
): Promise<ContractRow> {
  uuid(invoice);
  const r = await exec.execute(
    sql`select ${contractColumns} from invoice_service_contracts where tenant_id=${ctx.tenant_id} and invoice_id=${invoice}`,
  );
  if (!r.rows.length) fail('monthly_contract_not_found');
  return r.rows[0] as ContractRow;
}
/** Caller must pass the SAME READ COMMITTED transaction used to freeze/number/archive the invoice. */
export async function registerMonthlyContractTx(
  exec: DbExecutor,
  ctx: MonthlyContext,
  input: RegisterInput,
): Promise<ContractRow> {
  await lock(exec, ctx);
  uuid(input.invoice_id);
  uuid(input.idempotency_key);
  const requestHash = hashOf(input);
  const replay = await exec.execute(
    sql`select ${contractColumns} from invoice_service_contracts where tenant_id=${ctx.tenant_id} and (idempotency_key=${input.idempotency_key} or invoice_id=${input.invoice_id})`,
  );
  if (replay.rows.length) {
    const row = replay.rows[0] as ContractRow;
    if (!(await sameRequest(ctx, row.request_hash, input)))
      fail('idempotency_conflict');
    return row;
  }
  const e = await verifyEvidence(exec, ctx, input.evidence);
  const h = await exec.execute(
    sql`select id,status,document_type,issue_date,seller_snapshot,buyer_snapshot,net_total,tax_total,gross_total,pdf_sha256,pending_tax,document_settings from invoices where tenant_id=${ctx.tenant_id} and id=${input.invoice_id} for update`,
  );
  const header = h.rows[0] as
    | {
        id: string;
        status: string;
        document_type: string;
        issue_date: string;
        seller_snapshot: Record<string, unknown>;
        buyer_snapshot: Record<string, unknown>;
        net_total: string;
        tax_total: string;
        gross_total: string;
        pdf_sha256: string;
        pending_tax: { service_scope?: unknown } | null;
        document_settings: { discount?: unknown } | null;
      }
    | undefined;
  if (
    !header ||
    !['final', 'sent'].includes(header.status) ||
    header.document_type !== 'invoice' ||
    !header.pdf_sha256
  )
    fail('finalized_invoice_required');
  // No discounts in the monthly route (shared rule, see document-settings).
  // finalize() checks it before numbering; this guard stays atomic before any
  // contract, event or posting exists (the caller's transaction rolls back).
  const discounted = await exec.execute(
    sql`select (i.discount is not null and i.discount <> 'null'::jsonb) discounted from invoice_items i where i.tenant_id=${ctx.tenant_id} and i.invoice_id=${input.invoice_id} order by i.position,i.id`,
  );
  const fields = monthlyServiceDiscountIssues(
    header.document_settings,
    (discounted.rows as { discounted: boolean }[]).map((row) => ({
      discount: row.discounted,
    })),
  );
  if (fields.length) throw new RequiredFieldsError('finalization', fields);
  if (
    header.pending_tax &&
    header.pending_tax.service_scope !== 'monthly_services'
  )
    fail('pending_tax_service_scope_mismatch');
  if (
    header.seller_snapshot.country !== 'DE' ||
    header.buyer_snapshot.country !== 'DE'
  )
    fail('domestic_eur_19_soll_only');
  if (
    (
      await exec.execute(
        sql`select id from bookings where tenant_id=${ctx.tenant_id} and invoice_id=${input.invoice_id} limit 1`,
      )
    ).rows.length
  )
    fail('existing_invoice_postings_unsupported');
  await period(exec, ctx, header.issue_date);
  const rows = await exec.execute(
    sql`select id,position,description,quantity,net_price,tax_rate,service_period_start::text,service_period_end::text from invoice_items where tenant_id=${ctx.tenant_id} and invoice_id=${input.invoice_id} order by position,id`,
  );
  const source: ContractInput = {
    invoice_id: input.invoice_id,
    issue_date: header.issue_date,
    currency: 'EUR',
    tax_method:
      typeof header.seller_snapshot.tax_method === 'string'
        ? header.seller_snapshot.tax_method
        : '',
    domestic_monthly_service_confirmed:
      input.domestic_monthly_service_confirmed,
    separately_agreed_periods_confirmed:
      input.separately_agreed_periods_confirmed,
    items: (rows.rows as (ServiceItemInput & { net_price: string })[]).map(
      (i) => ({ ...i, net_price: Number(i.net_price) }),
    ),
  };
  const state = createContract(source);
  const sum = (key: 'net' | 'tax' | 'gross') =>
    state.items.reduce((n, i) => n + BigInt(i[key]), 0n);
  if (
    sum('net') !== BigInt(header.net_total) ||
    sum('tax') !== BigInt(header.tax_total) ||
    sum('gross') !== BigInt(header.gross_total)
  )
    fail('invoice_totals_mismatch');
  const accountIds = {} as ContractRow['account_ids'];
  for (const [role, number] of Object.entries({
    receivable: '10000',
    revenue: '4400',
    advances: '3272',
    vat: '3806',
    vat_pending: '1300',
    refund_liability: '3500',
  })) {
    const found = await exec.execute(
      sql`select id from chart_of_accounts where tenant_id=${ctx.tenant_id} and framework='04' and number=${number}`,
    );
    if (found.rows.length !== 1) fail(`monthly_account_required_${number}`);
    accountIds[role as keyof typeof accountIds] = (
      found.rows[0] as { id: string }
    ).id;
  }
  const result =
    await exec.execute(sql`insert into invoice_service_contracts(id,tenant_id,invoice_id,idempotency_key,request_hash,initial_state,account_ids,document_id,document_sha256,reason,created_by)
    values(${randomUUID()},${ctx.tenant_id},${input.invoice_id},${input.idempotency_key},${requestHash},${JSON.stringify(state)}::jsonb,${JSON.stringify(accountIds)}::jsonb,${input.evidence.document_id},${e.sha256},${input.evidence.reason},${ctx.actor}) returning ${contractColumns}`);
  return result.rows[0] as ContractRow;
}

export async function readMonthlyLedger(
  exec: DbExecutor,
  ctx: MonthlyContext,
  invoice: string,
) {
  const contract = await contractRow(exec, ctx, invoice);
  const r = await exec.execute(
    sql`select ${eventColumns} from invoice_service_events where tenant_id=${ctx.tenant_id} and invoice_id=${invoice} order by version`,
  );
  const events = r.rows as MonthlyEvent[];
  let state = contract.initial_state;
  for (const event of events) {
    const recalculated = transition(state, event.command, event.command.date);
    // PostgreSQL JSONB key order is not an identity. Compare canonical values.
    if (
      canonical(recalculated.state) !== canonical(event.state) ||
      canonical(recalculated.pairs) !== canonical(event.pairs) ||
      canonical(recalculated.tax_facts) !== canonical(event.tax_facts)
    )
      fail('monthly_event_integrity_failure');
    await readMonthlyEventJournal(exec, ctx, event);
    state = recalculated.state;
  }
  return { contract, state, events };
}

/** Validate persisted source rows without changing immutable event snapshots. */
export async function readMonthlyEventJournal(
  exec: DbExecutor,
  ctx: MonthlyContext,
  event: MonthlyEvent,
) {
  const journal = await readInvoiceJournal(
    exec,
    ctx.tenant_id,
    sql`invoice_id=${event.invoice_id} and monthly_service_event_id=${event.id}`,
  );
  if (
    journal.journal.length !== event.pairs.length ||
    journal.journal_status === 'invalid' ||
    journal.journal_status === 'partial' ||
    journal.journal.some(
      (r) =>
        r.journal_draft_version === 'period-lock-v1' &&
        r.journal_group_id !== event.id,
    )
  )
    fail('monthly_event_journal_integrity_failure');
  return journal;
}

/** Immutable event + invoice payment + draft account pairs + original evidence, one caller transaction. */
export async function appendMonthlyEventTx(
  exec: DbExecutor,
  ctx: MonthlyContext,
  input: AppendInput,
): Promise<
  MonthlyEvent & {
    journal_state: Awaited<ReturnType<typeof readInvoiceJournal>>;
    replayed: boolean;
  }
> {
  await lock(exec, ctx);
  uuid(input.invoice_id);
  uuid(input.idempotency_key);
  const requestHash = hashOf(input);
  const prior = await exec.execute(
    sql`select ${eventColumns} from invoice_service_events where tenant_id=${ctx.tenant_id} and idempotency_key=${input.idempotency_key}`,
  );
  if (prior.rows.length) {
    const row = prior.rows[0] as MonthlyEvent;
    if (!(await sameRequest(ctx, row.request_hash, input)))
      fail('idempotency_conflict');
    return {
      ...row,
      replayed: true,
      journal_state: await readMonthlyEventJournal(exec, ctx, row),
    };
  }
  const ledger = await readMonthlyLedger(exec, ctx, input.invoice_id);
  const e = await verifyEvidence(exec, ctx, input.evidence);
  const command = {
    ...input.command,
    event_id: randomUUID(),
  } as MonthlyCommand;
  if (!['receipt', 'complete', 'cancel', 'refund'].includes(command.type))
    fail('unsupported_monthly_command');
  const today = await period(exec, ctx, command.date);
  const result = transition(ledger.state, command, today);
  let bankCoa: string | null = null,
    paymentId: string | null = null;
  if (command.type === 'receipt' || command.type === 'refund') {
    if (!input.source_bank_id) fail('source_bank_required');
    uuid(input.source_bank_id);
    if (
      (
        await exec.execute(
          sql`select id from invoice_service_events where tenant_id=${ctx.tenant_id} and source_bank_id=${input.source_bank_id}`,
        )
      ).rows.length ||
      (
        await exec.execute(
          sql`select id from invoice_payments where tenant_id=${ctx.tenant_id} and booking_id=${input.source_bank_id}`,
        )
      ).rows.length
    )
      fail('bank_already_allocated');
    const b =
      await exec.execute(sql`select b.id,b.amount,b.booking_date::text,b.coa_id from bookings b join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.coa_id
      where b.tenant_id=${ctx.tenant_id} and b.id=${input.source_bank_id} and b.type='bank' and b.currency='EUR' and b.reversal_of is null and b.status='draft'
      and exists(select 1 from bank_accounts a where a.tenant_id=b.tenant_id and a.skr_account=c.number)
      and exists(select 1 from booking_documents d where d.tenant_id=b.tenant_id and d.booking_id=b.id and d.document_id=${input.evidence.document_id}) for update of b`);
    const bank = b.rows[0] as
      { amount: string; booking_date: string; coa_id: string } | undefined;
    const gross =
      command.type === 'receipt'
        ? command.allocations.reduce((n, a) => n + BigInt(a.gross), 0n)
        : -BigInt(command.gross);
    if (
      !bank ||
      bank.booking_date !== command.date ||
      BigInt(bank.amount) !== gross
    )
      fail('bank_evidence_mismatch');
    if (
      (
        await exec.execute(
          sql`select id from bookings where tenant_id=${ctx.tenant_id} and parent_booking_id=${input.source_bank_id}`,
        )
      ).rows.length
    )
      fail('bank_already_allocated');
    bankCoa = bank.coa_id;
    if (command.type === 'receipt') paymentId = randomUUID();
  } else if (input.source_bank_id) fail('unexpected_bank_source');
  const h = await exec.execute(
    sql`select number,status from invoices where tenant_id=${ctx.tenant_id} and id=${input.invoice_id} for update`,
  );
  const header = h.rows[0] as { number: string; status: string };
  if (header.status === 'cancelled') fail('invoice_cancelled');
  if (paymentId && command.type === 'receipt') {
    const amount = command.allocations
      .reduce((n, a) => n + BigInt(a.gross), 0n)
      .toString();
    await exec.execute(
      sql`insert into invoice_payments(id,tenant_id,invoice_id,booking_id,amount,paid_at) values(${paymentId},${ctx.tenant_id},${input.invoice_id},${input.source_bank_id},${amount},${command.date})`,
    );
  }
  const postings = result.pairs.map((p) => ({
    ...p,
    id: randomUUID(),
    debit_id:
      p.debit === 'bank' ? bankCoa : ledger.contract.account_ids[p.debit],
    credit_id:
      p.credit === 'bank' ? bankCoa : ledger.contract.account_ids[p.credit],
  }));
  const rows =
    await exec.execute(sql`insert into invoice_service_events(id,tenant_id,invoice_id,version,previous_event_id,idempotency_key,request_hash,command,state,pairs,tax_facts,postings,source_bank_id,invoice_payment_id,document_id,document_sha256,reason,created_by)
    values(${command.event_id},${ctx.tenant_id},${input.invoice_id},${ledger.events.length + 1},${ledger.events.at(-1)?.id ?? null},${input.idempotency_key},${requestHash},${JSON.stringify(command)}::jsonb,${JSON.stringify(result.state)}::jsonb,${JSON.stringify(result.pairs)}::jsonb,${JSON.stringify(result.tax_facts)}::jsonb,${JSON.stringify(postings)}::jsonb,${input.source_bank_id ?? null},${paymentId},${input.evidence.document_id},${e.sha256},${input.evidence.reason},${ctx.actor}) returning ${eventColumns}`);
  for (const p of postings) {
    const isCash = p.debit === 'bank' || p.credit === 'bank';
    const fields = componentTaxFields(p.date);
    const taxIssues = taxCaseIssues(
      {
        ...fields,
        type: 'entry',
        posting_kind: `monthly-service-${command.type}`,
        currency: 'EUR',
        booking_date: p.date,
        tax_date: p.date,
        amount: Number(p.amount),
        tax_amount: 0,
        invoice_id: input.invoice_id,
        monthly_service_event_id: command.event_id,
      },
      'posting',
    );
    if (taxIssues.length) fail(taxIssues[0].code);
    await exec.execute(sql`insert into bookings(id,tenant_id,type,status,booking_date,tax_date,coa_id,counter_coa_id,amount,tax_amount,tax_rate,currency,tax_category,posting_kind,invoice_id,invoice_payment_id,parent_booking_id,document_number,notes,posted_at,journal_draft_version,journal_group_id,monthly_service_event_id,
      tax_subcase,tax_rate_status,input_tax_deduction,input_tax_deduction_percent,input_tax_deduction_basis,input_tax_deduction_reason,tax_context,tax_model_version,tax_rule_version)
      values(${p.id},${ctx.tenant_id},'entry','draft',${p.date},${p.date},${p.debit_id},${p.credit_id},${p.amount},0,${fields.tax_rate},'EUR',${fields.tax_category},${`monthly-service-${command.type}`},${input.invoice_id},${paymentId},${isCash ? (input.source_bank_id ?? null) : null},${header.number},${input.evidence.reason},null,'period-lock-v1',${command.event_id},${command.event_id},
      ${fields.tax_subcase},${fields.tax_rate_status},${fields.input_tax_deduction},${fields.input_tax_deduction_percent},${fields.input_tax_deduction_basis},${fields.input_tax_deduction_reason},${JSON.stringify(fields.tax_context)}::jsonb,${fields.tax_model_version},${fields.tax_rule_version})`);
    await exec.execute(
      sql`insert into booking_documents(tenant_id,booking_id,document_id) values(${ctx.tenant_id},${p.id},${input.evidence.document_id})`,
    );
    await exec.execute(sql`insert into booking_evidence(id,tenant_id,booking_id,kind,document_id,document_sha256,document_bytes,booking_snapshot,reason,reviewed_by)
      values(${randomUUID()},${ctx.tenant_id},${p.id},'original',${input.evidence.document_id},${e.sha256},${e.bytes},'{}'::jsonb,${input.evidence.reason},${ctx.actor})`);
  }
  const event = rows.rows[0] as MonthlyEvent;
  return {
    ...event,
    replayed: false,
    journal_state: await readMonthlyEventJournal(exec, ctx, event),
  };
}
