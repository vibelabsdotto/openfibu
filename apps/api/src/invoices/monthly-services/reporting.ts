import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../../common/audit';
import { day, MonthlyServiceError } from './domain';
import { readMonthlyLedger, type MonthlyContext } from './persistence';
import { rowJson } from '../../ustva/row-shape';

export interface MonthlyReportIssue {
  invoice_id: string;
  item_id?: string;
  reason: string;
}
export interface MonthlyCashAllocation {
  invoice_id: string;
  event_id: string;
  source_event_id: string;
  source_bank_id: string;
  invoice_payment_id: string | null;
  item_id: string;
  date: string;
  kind: 'receipt' | 'refund';
  revenue_coa_id: string;
  gross: number;
  net: number;
  tax: number;
}
export type MonthlyReport = Awaited<ReturnType<typeof readMonthlyTaxReport>>;

/** Stable across PostgreSQL JSONB key ordering and Date/JSON round trips. */
export function monthlyReportHash(value: unknown): string {
  const canonical = (v: unknown): string => {
    if (v instanceof Date) return JSON.stringify(v.toISOString());
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    const row = v as Record<string, unknown>;
    return `{${Object.keys(row)
      .sort()
      .filter((k) => row[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(row[k])}`)
      .join(',')}}`;
  };
  return createHash('sha256').update(canonical(value)).digest('hex');
}
export function monthlyMoneySum(...values: number[]): number {
  if (values.some((v) => !Number.isSafeInteger(v)))
    throw new MonthlyServiceError('unsafe_money_amount');
  const sum = values.reduce((n, v) => n + BigInt(v), 0n);
  if (
    sum > BigInt(Number.MAX_SAFE_INTEGER) ||
    sum < -BigInt(Number.MAX_SAFE_INTEGER)
  )
    throw new MonthlyServiceError('unsafe_money_amount');
  return Number(sum);
}

interface MonthlySourceRow extends Record<string, unknown> {
  id: string;
}
interface MonthlyRelatedSources {
  invoice_items: MonthlySourceRow[];
  source_banks: MonthlySourceRow[];
  invoice_payments: MonthlySourceRow[];
  journal: MonthlySourceRow[];
  booking_evidence: MonthlySourceRow[];
  documents: MonthlySourceRow[];
  document_links: Record<string, unknown>[];
  accounts: MonthlySourceRow[];
}

/** Copy actual joined rows, including out-of-period receipt origins. Monetary
 * BIGINT columns remain decimal strings inside JSONB, not lossy JSON numbers.
 * Storage paths are deployment details, not archived document identities. */
async function relatedSources(
  exec: DbExecutor,
  ctx: MonthlyContext,
  invoice: string,
) {
  const result = await exec.execute(sql`with events as (
      select * from invoice_service_events where tenant_id=${ctx.tenant_id} and invoice_id=${invoice}
    ), journal as (
      select b.* from bookings b where b.tenant_id=${ctx.tenant_id}
        and b.monthly_service_event_id in (select id from events)
    ), banks as (
      select b.* from bookings b where b.tenant_id=${ctx.tenant_id}
        and b.id in (select source_bank_id from events)
    ), links as (
      select d.* from booking_documents d where d.tenant_id=${ctx.tenant_id}
        and d.booking_id in (select id from journal union select id from banks)
    ), reviews as (
      select e.* from booking_evidence e where e.tenant_id=${ctx.tenant_id}
        and e.booking_id in (select id from journal union select id from banks)
    ) select jsonb_build_object(
      'invoice_items', coalesce((select jsonb_agg(to_jsonb(i)||jsonb_build_object('net_price',i.net_price::text) order by i.position,i.id)
        from invoice_items i where i.tenant_id=${ctx.tenant_id} and i.invoice_id=${invoice}), '[]'::jsonb),
      'source_banks', coalesce((select jsonb_agg(${rowJson('bookings', 'b')}||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) order by b.id) from banks b), '[]'::jsonb),
      'invoice_payments', coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('amount',p.amount::text) order by p.id)
        from invoice_payments p where p.tenant_id=${ctx.tenant_id} and p.id in (select invoice_payment_id from events)), '[]'::jsonb),
      'journal', coalesce((select jsonb_agg(${rowJson('bookings', 'b')}||jsonb_build_object('amount',b.amount::text,'tax_amount',b.tax_amount::text) order by b.id) from journal b), '[]'::jsonb),
      'booking_evidence', coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from reviews e), '[]'::jsonb),
      'document_links', coalesce((select jsonb_agg(to_jsonb(d) order by d.booking_id,d.document_id) from links d), '[]'::jsonb),
      'documents', coalesce((select jsonb_agg(${rowJson('documents', 'd')}-'path' order by d.id) from documents d
        where d.tenant_id=${ctx.tenant_id} and d.id in (
          select document_id from invoice_service_contracts where tenant_id=${ctx.tenant_id} and invoice_id=${invoice}
          union select document_id from events union select document_id from links union select document_id from reviews)), '[]'::jsonb),
      'accounts', coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'framework',a.framework,'number',a.number,'name',a.name) order by a.id)
        from chart_of_accounts a where a.tenant_id=${ctx.tenant_id} and a.id in (
          select value::uuid from invoice_service_contracts c cross join lateral jsonb_each_text(c.account_ids)
            where c.tenant_id=${ctx.tenant_id} and c.invoice_id=${invoice}
          union select coa_id from banks)), '[]'::jsonb)
    ) as sources`);
  return (result.rows[0] as { sources: MonthlyRelatedSources }).sources;
}

/** Reads immutable event facts once. Journal pairs stay real journal sources;
 * cash allocations are separately classified receipts, never extra GL legs.
 * By default an existing unsupported scope throws. Report consumers may keep
 * that scope visible as a blocker, but must not add Soll facts to an Ist total.
 */
export async function readMonthlyTaxReport(
  exec: DbExecutor,
  ctx: MonthlyContext,
  from: string,
  to: string,
  method: string,
  options: { unsupportedAsBlocker?: boolean } = {},
) {
  day(from, 'from');
  day(to, 'to');
  if (from > to) throw new MonthlyServiceError('invalid_period');
  const ids = await exec.execute(
    sql`select invoice_id from invoice_service_contracts where tenant_id=${ctx.tenant_id} order by invoice_id`,
  );
  // Ordinary Ist tenants must not fail because this optional ledger is empty.
  if (ids.rows.length && method !== 'soll' && !options.unsupportedAsBlocker)
    throw new MonthlyServiceError('monthly_tax_method_mismatch');
  const sources = [];
  const blocking_issues: MonthlyReportIssue[] = [];
  const cash_allocations: MonthlyCashAllocation[] = [];
  let basis = 0,
    tax = 0;
  for (const { invoice_id } of ids.rows as { invoice_id: string }[]) {
    const ledger = await readMonthlyLedger(exec, ctx, invoice_id);
    // Only frozen invoice fields enter identity. Payment/status metadata is not
    // a replacement for its immutable original or an event's allocation.
    const original = await exec.execute(sql`select jsonb_build_object(
      'id',id,'number',number,'issue_date',issue_date,'delivery_date',delivery_date,
      'due_date',due_date,'payment_terms',payment_terms,'seller_snapshot',seller_snapshot,
      'buyer_snapshot',buyer_snapshot,'net_total',net_total::text,'tax_total',tax_total::text,
      'gross_total',gross_total::text,'document_type',document_type,'invoice_format',invoice_format,
      'pdf_business_case',pdf_business_case,'pdf_recipient_consent',pdf_recipient_consent,
      'finalized_pdf_b64',finalized_pdf_b64,'pdf_sha256',pdf_sha256,
      'finalized_xml',finalized_xml,'xml_sha256',xml_sha256) as invoice
      from invoices where tenant_id=${ctx.tenant_id} and id=${invoice_id}`);
    const invoice = (
      original.rows[0] as { invoice: Record<string, unknown> } | undefined
    )?.invoice;
    if (!invoice)
      throw new MonthlyServiceError('monthly_invoice_original_missing');
    const pdf =
      typeof invoice.finalized_pdf_b64 === 'string'
        ? Buffer.from(invoice.finalized_pdf_b64, 'base64')
        : Buffer.alloc(0);
    if (
      !pdf.length ||
      createHash('sha256').update(pdf).digest('hex') !== invoice.pdf_sha256
    )
      blocking_issues.push({
        invoice_id,
        reason: 'monthly_invoice_original_invalid',
      });
    if (method !== 'soll')
      blocking_issues.push({
        invoice_id,
        reason: 'monthly_tax_method_mismatch',
      });
    // Entire chronology is provenance. A later cancellation is not a
    // retroactive completion attestation for an already elapsed period.
    for (const item of ledger.state.items) {
      const resolvedByPeriodEnd = ledger.events.some(
        (e) =>
          (e.command.type === 'complete' || e.command.type === 'cancel') &&
          e.command.item_id === item.id &&
          e.command.date <= to,
      );
      if (!resolvedByPeriodEnd && item.service_period_end <= to)
        blocking_issues.push({
          invoice_id,
          item_id: item.id,
          reason: 'service_completion_unconfirmed',
        });
    }
    const related = await relatedSources(exec, ctx, invoice_id);
    for (const event of ledger.events) {
      const journal = related.journal.filter(
        (r) => r.monthly_service_event_id === event.id,
      );
      // Economic events remain available to the operational ledger, but draft
      // journal groups contribute neither tax facts nor cash report amounts.
      if (journal.some((r) => r.status === 'draft')) {
        if (event.command.date >= from && event.command.date <= to)
          blocking_issues.push({ invoice_id, reason: 'monthly_journal_draft' });
        continue;
      }
      for (const fact of event.tax_facts) {
        if (method !== 'soll' || fact.date < from || fact.date > to) continue;
        basis = monthlyMoneySum(basis, fact.basis);
        tax = monthlyMoneySum(tax, fact.tax);
      }
      const command = event.command;
      if (
        command.date < from ||
        command.date > to ||
        !['receipt', 'refund'].includes(command.type)
      )
        continue;
      if (!event.source_bank_id)
        throw new MonthlyServiceError('monthly_cash_source_missing');
      const common = {
        invoice_id,
        event_id: event.id,
        source_bank_id: event.source_bank_id,
        invoice_payment_id: event.invoice_payment_id,
        date: command.date,
        revenue_coa_id: ledger.contract.account_ids.revenue,
      };
      if (command.type === 'receipt') {
        for (const allocation of event.state.receipts.filter(
          (r) => r.event_id === event.id,
        ))
          cash_allocations.push({
            ...common,
            source_event_id: event.id,
            item_id: allocation.item_id,
            kind: 'receipt',
            gross: allocation.gross,
            net: monthlyMoneySum(allocation.gross, -allocation.tax),
            tax: allocation.tax,
          });
      } else if (command.type === 'refund') {
        // Use the core's verified cumulative tax residual, never recalculate a ratio.
        const refundTax = event.tax_facts.reduce(
          (n, f) => monthlyMoneySum(n, f.tax),
          0,
        );
        cash_allocations.push({
          ...common,
          source_event_id: command.source_event_id,
          item_id: command.item_id,
          kind: 'refund',
          gross: -command.gross,
          net: monthlyMoneySum(-command.gross, -refundTax),
          tax: refundTax,
        });
      }
    }
    sources.push({
      ...ledger,
      invoice,
      related_sources: related,
    });
  }
  const cash_totals = cash_allocations.reduce(
    (n, a) => ({
      gross: monthlyMoneySum(n.gross, a.gross),
      net: monthlyMoneySum(n.net, a.net),
      tax: monthlyMoneySum(n.tax, a.tax),
    }),
    { gross: 0, net: 0, tax: 0 },
  );
  const identity = {
    mapping_version: 'monthly-domestic-19-soll-v3-period-lock',
    tenant_id: ctx.tenant_id,
    from,
    to,
    method,
    sources,
    blocking_issues,
    cash_allocations,
    cash_totals,
    kz81_basis_19: basis,
    kz81_tax_19: tax,
  };
  return { ...identity, snapshot_hash: monthlyReportHash(identity) };
}
