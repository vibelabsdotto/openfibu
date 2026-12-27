import { sql } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { bankLifecycleSql } from '../bookings/booking-states';
import { USTVA_FORM_YEARS } from '../ustva/form-years';
import { computeDeadlines, stateOn } from '../deadlines/rules';
import {
  type CompanyProfile,
  LegalFormsService,
} from '../legal-forms/legal-forms.service';
import { addDays, explainingProfile } from '../legal-forms/profile';

/** Read-only counters for the overview's "Zu erledigen" and setup checklist. */
export interface DashboardWorklist {
  today: string;
  bank_transactions: { total: number; unassigned: number; partial: number };
  /** Every month with active journal drafts (type entry, not removed), by
   * booking month, including running and future months. `locked`: the month
   * is in accounting_periods as locked. */
  draft_months: Array<{ period: string; drafts: number; locked: boolean }>;
  /** Sum of draft_months[].drafts. */
  draft_count: number;
  /** Last ended advance return period. From the company profile; without one
   * the last ended quarter and `soll`, as an assumption. */
  ustva: {
    /** False: small business, exempt or yearly returns only. */
    required: boolean;
    interval: 'monthly' | 'quarterly' | 'yearly';
    method: 'soll' | 'ist';
    /** Settings come from the company profile. */
    profile: boolean;
    period: string;
    due_date: string;
    supported: boolean;
    /** Years with a checked official form (`USTVA_FORM_YEARS`), for the running quarter too. */
    supported_years: string[];
    filed: boolean;
    has_activity: boolean;
  };
  /** False when the capture policy names no cash account. */
  cash_register: boolean;
  setup: {
    company_profile: boolean;
    bank_connection: boolean;
    bank_transactions: boolean;
    api_token: boolean;
    invoice: boolean;
  };
}

const int = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isSafeInteger(n) ? n : 0;
};
const bool = (value: unknown): boolean => value === true || value === 't';

function lastEndedQuarter(today: string) {
  const year = Number(today.slice(0, 4));
  const quarter = Math.ceil(Number(today.slice(5, 7)) / 3) - 1;
  const y = quarter === 0 ? year - 1 : year;
  const q = quarter === 0 ? 4 : quarter;
  const endMonth = q * 3;
  const end = new Date(Date.UTC(y, endMonth, 0)).toISOString().slice(0, 10);
  const due = new Date(Date.UTC(y, endMonth, 10)).toISOString().slice(0, 10);
  return { period: `${y}-Q${q}`, year: y, end, due };
}

/** Due date and period of the return that ended last, from the same rules as
 * GET /v1/deadlines. */
function lastReturn(profiles: CompanyProfile[], today: string) {
  const current = stateOn(profiles, today)?.profile;
  const profile = current
    ? profiles.find((p) => p === current)
    : explainingProfile(profiles, today);
  if (!profile) return null;
  const settings = {
    interval: profile.vat_period,
    method: profile.vat_method,
    profile: true,
  };
  const found = computeDeadlines(
    {
      today,
      profiles,
      state: profile.federal_state,
      recapitulative_quarters: [],
      distributions: [],
    },
    addDays(today, -100),
    addDays(today, 75),
  )
    .filter((d) => d.key === 'vat_return' && periodEnd(d.period) < today)
    .sort((a, b) => periodEnd(a.period).localeCompare(periodEnd(b.period)))
    .at(-1);
  // The last return stays due after a change to a small business.
  if (!found) return { ...settings, required: false };
  return {
    ...settings,
    required: true,
    period: found.period,
    year: Number(found.period.slice(0, 4)),
    end: periodEnd(found.period),
    due: found.due_date!,
    method: explainingProfile(profiles, periodEnd(found.period))!.vat_method,
  };
}

function periodEnd(period: string): string {
  const quarter = /-Q([1-4])$/.exec(period)?.[1];
  const month = quarter ? Number(quarter) * 3 : Number(period.slice(5, 7));
  return new Date(Date.UTC(Number(period.slice(0, 4)), month, 0))
    .toISOString()
    .slice(0, 10);
}

export async function readDashboardWorklist(
  database: DatabaseService,
): Promise<DashboardWorklist> {
  const db = database.db;
  const tid = tenantId();
  const todayRow = await db.execute<{ today: string }>(
    sql`select to_char((now() at time zone 'Europe/Berlin')::date, 'YYYY-MM-DD') as today`,
  );
  const today = todayRow.rows[0].today;
  const profiles = await new LegalFormsService(database).profiles();
  const quarter = {
    required: true,
    interval: 'quarterly' as const,
    method: 'soll' as const,
    profile: false,
    ...lastEndedQuarter(today),
    ...lastReturn(profiles, today),
  };

  const [bank, drafts, locks, filing, activity, policy, setup] =
    await Promise.all([
      db.execute<Record<string, unknown>>(
        // Materialized, otherwise every reference to l computes it again.
        sql`with heads as materialized (
            select l.allocation_status as allocation from ${bankLifecycleSql(
              tid,
              sql`select b.id from bookings b
            where b.tenant_id = ${tid} and b.type = 'bank'
              and b.parent_booking_id is null and b.reversal_of is null
              and b.reversed_by is null and b.status <> 'reversed'
              and ${workflowRecordFilter('booking', sql`b.id`)}`,
            )} l)
          select count(*)::int as total,
            count(*) filter (where allocation = 'unassigned')::int as unassigned,
            count(*) filter (where allocation = 'partial')::int as partial
          from heads`,
      ),
      db.execute<{ period: string; drafts: number }>(
        sql`select to_char(b.booking_date, 'YYYY-MM') as period, count(*)::int as drafts
          from bookings b
          where b.tenant_id = ${tid} and b.type = 'entry' and b.status = 'draft'
            and ${workflowRecordFilter('booking', sql`b.id`)}
          group by 1 order by 1`,
      ),
      db.execute<{ period: string }>(
        sql`select period from accounting_periods where tenant_id = ${tid} and locked`,
      ),
      db.execute<Record<string, unknown>>(
        sql`select exists (select 1 from filing_records r
            join filing_events e on e.filing_id = r.id and e.tenant_id = r.tenant_id
            where r.tenant_id = ${tid} and r.kind = 'ustva' and r.period = ${quarter.period}
              and e.type in ('submitted', 'accepted')
              and ${workflowRecordFilter('filing', sql`r.id`)}) as filed`,
      ),
      db.execute<Record<string, unknown>>(
        sql`select (exists (select 1 from bookings b where b.tenant_id = ${tid}
              and b.booking_date <= ${quarter.end}
              and ${workflowRecordFilter('booking', sql`b.id`)})
            or exists (select 1 from invoices i where i.tenant_id = ${tid}
              and i.document_type = 'invoice' and i.issue_date <= ${quarter.end}
              and ${workflowRecordFilter('invoice', sql`i.id`)})) as active`,
      ),
      db.execute<Record<string, unknown>>(
        sql`select coalesce(cardinality(cash_coa_ids), 0) as cash
          from booking_capture_policies where tenant_id = ${tid}
          order by created_at desc limit 1`,
      ),
      db.execute<Record<string, unknown>>(
        sql`select
          exists (select 1 from contacts c
            join contact_type_links l on l.tenant_id = c.tenant_id and l.contact_id = c.id and l.type = 'own'
            join company_details d on d.tenant_id = c.tenant_id and d.contact_id = c.id
            where c.tenant_id = ${tid} and c.entity_type = 'company'
              and coalesce(nullif(d.legal_name, ''), c.display_name, '') <> ''
              and (coalesce(d.tax_number, '') <> '' or coalesce(d.tax_id, '') <> '')
              and ${workflowRecordFilter('contact', sql`c.id`)}) as company_profile,
          exists (select 1 from bank_connections where tenant_id = ${tid}
            and status <> 'disconnected') as bank_connection,
          exists (select 1 from bookings b where b.tenant_id = ${tid} and b.type = 'bank'
            and ${workflowRecordFilter('booking', sql`b.id`)}) as bank_transactions,
          exists (select 1 from api_tokens where tenant_id = ${tid}
            and revoked_at is null and (expires_at is null or expires_at > now())) as api_token,
          exists (select 1 from invoices i where i.tenant_id = ${tid}
            and i.document_type = 'invoice'
            and ${workflowRecordFilter('invoice', sql`i.id`)}) as invoice`,
      ),
    ]);

  const locked = new Set(locks.rows.map((row) => row.period));
  const draftMonths = drafts.rows.map((row) => ({
    period: row.period,
    drafts: int(row.drafts),
    locked: locked.has(row.period),
  }));
  const flags = setup.rows[0] ?? {};
  return {
    today,
    bank_transactions: {
      total: int(bank.rows[0]?.total),
      unassigned: int(bank.rows[0]?.unassigned),
      partial: int(bank.rows[0]?.partial),
    },
    draft_months: draftMonths,
    draft_count: draftMonths.reduce((sum, month) => sum + month.drafts, 0),
    ustva: {
      required: quarter.required,
      interval: quarter.interval,
      method: quarter.method,
      profile: quarter.profile,
      period: quarter.period,
      due_date: quarter.due,
      // Years with a checked official form, as the UStVA preview accepts them.
      supported: (USTVA_FORM_YEARS as readonly string[]).includes(
        String(quarter.year),
      ),
      supported_years: [...USTVA_FORM_YEARS],
      filed: bool(filing.rows[0]?.filed),
      has_activity: bool(activity.rows[0]?.active),
    },
    cash_register: policy.rows.length ? int(policy.rows[0].cash) > 0 : true,
    setup: {
      company_profile: bool(flags.company_profile),
      bank_connection: bool(flags.bank_connection),
      bank_transactions: bool(flags.bank_transactions),
      api_token: bool(flags.api_token),
      invoice: bool(flags.invoice),
    },
  };
}
