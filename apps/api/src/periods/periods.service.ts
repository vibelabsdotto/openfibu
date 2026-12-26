import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service';
import { writeAudit, type DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import {
  commitPeriodLock,
  inspectPeriodLock,
  periodLockStatus,
  type PeriodLockInput,
} from './period-lock';
import { workflowRecordFilter } from '../common/workflow-removal';
import { monthName } from '../common/periods';
import { computeDeadlines } from '../deadlines/rules';
import { LegalFormsService, today } from '../legal-forms/legal-forms.service';
import { addDays } from '../legal-forms/profile';

export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Months of `2026-Q3` or `2026-07`; empty for a year. */
function monthsOf(period: string): string[] {
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
  if (!quarter) return PERIOD_RE.test(period) ? [period] : [];
  const first = (Number(quarter[2]) - 1) * 3 + 1;
  return [0, 1, 2].map(
    (i) => `${quarter[1]}-${String(first + i).padStart(2, '0')}`,
  );
}

export function assertPeriodFormat(period: string): void {
  if (!PERIOD_RE.test(period)) {
    throw new BadRequestException({ error: 'bad_period' });
  }
}

interface PeriodRow {
  period: string;
  locked: boolean;
  locked_at: Date | string | null;
  locked_by: string | null;
  note: string | null;
}

export interface PeriodShape {
  period: string;
  locked: boolean;
  locked_at: string | null;
  locked_by: string | null;
  note: string;
}

export interface PeriodEventShape {
  action: 'lock' | 'unlock';
  actor: string;
  at: string | null;
  reason: string;
}

export interface PeriodOverviewShape extends PeriodShape {
  draft_count: number;
  posted_count: number;
  reversed_count: number;
  foreign_count: number;
  /** EUR minor units (SCALE=4), booking-date month. */
  draft_amount: number;
  total_amount: number;
  history: PeriodEventShape[];
  /** VAT return this month belongs to, with what is still to do. */
  vat_return: VatReturnShape | null;
}

export interface VatReturnShape {
  period: string;
  submitted_on: string | null;
  /** The return is submitted and a month of it is open, or all months are
   * locked and no submission is recorded. */
  open_step: 'lock_months' | 'record_submission' | null;
  hint: string | null;
}

function mapPeriod(r: PeriodRow): PeriodShape {
  return {
    period: String(r.period),
    locked: r.locked === true,
    locked_at: r.locked_at === null ? null : String(r.locked_at),
    locked_by: r.locked_by === null ? null : String(r.locked_by),
    note: String(r.note ?? ''),
  };
}

/**
 * Periodensperren (Phase 1a, P0-04). Eine gesperrte Periode (YYYY-MM)
 * blockiert Buchen/Ändern/Storno mit Buchungsdatum in diesem Monat.
 * Lock/Unlock sind selbst Audit-Ereignisse. Rollen/Freigaben folgen in
 * Phase 1b (Tenant-/Rollenmodell).
 */
@Injectable()
export class PeriodsService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): DbExecutor {
    return this.databaseService.db;
  }

  async list(): Promise<PeriodShape[]> {
    const result = await this.db.execute(
      sql`select period, locked, locked_at, locked_by, note
        from accounting_periods where tenant_id = ${tenantId()} order by period desc`,
    );
    return (result.rows as PeriodRow[]).map((r) => mapPeriod(r));
  }

  /** Submitted and expected VAT returns by month. */
  private async vatReturns(
    months: ReadonlyMap<string, boolean>,
  ): Promise<Map<string, VatReturnShape>> {
    const found = new Map<string, VatReturnShape>();
    const first = [...months.keys()].sort()[0];
    if (!first) return found;
    const day = today();
    const filed = await this.db.execute(
      sql`select r.period, max((e.created_at at time zone 'Europe/Berlin')::date)::text as day
        from filing_records r
        join filing_events e on e.filing_id=r.id and e.tenant_id=r.tenant_id
        where r.tenant_id=${tenantId()} and r.kind='ustva'
          and e.type in ('submitted','accepted')
          and ${workflowRecordFilter('filing', sql`r.id`)}
        group by r.period`,
    );
    const submitted = new Map(
      (filed.rows as Array<{ period: string; day: string }>).map((r) => [
        r.period,
        r.day,
      ]),
    );
    const profiles = await new LegalFormsService(
      this.databaseService,
    ).profiles();
    const due = computeDeadlines(
      {
        today: day,
        profiles,
        state: null,
        recapitulative_quarters: [],
        distributions: [],
      },
      `${first}-01`,
      addDays(day, 75),
    )
      .filter((d) => d.key === 'vat_return')
      .map((d) => d.period);
    for (const period of new Set([...due, ...submitted.keys()])) {
      const own = monthsOf(period);
      if (!own.length || own[own.length - 1] >= day.slice(0, 7)) continue;
      const submitted_on = submitted.get(period) ?? null;
      const open = own.filter((m) => !months.get(m));
      const step = submitted_on
        ? open.length
          ? 'lock_months'
          : null
        : open.length
          ? null
          : 'record_submission';
      const hint =
        step === 'lock_months'
          ? `Die Umsatzsteuer-Voranmeldung ${period} ist übermittelt, aber noch offen: ${open.map(monthName).join(', ')}. Sperre ${open.length === 1 ? 'den Monat' : 'die Monate'}, damit die gemeldeten Zahlen gleich bleiben.`
          : step === 'record_submission'
            ? `Alle Monate von ${period} sind gesperrt, aber die Übermittlung der Umsatzsteuer-Voranmeldung ist noch nicht erfasst.`
            : null;
      for (const month of own)
        found.set(month, { period, submitted_on, open_step: step, hint });
    }
    return found;
  }

  /**
   * Read-only month overview from the first booking month to the current
   * month. Months are grouped by booking date; the lock preview stays the
   * authority for the exact lock scope (it also includes tax dates).
   */
  async overview(): Promise<PeriodOverviewShape[]> {
    const tenant = tenantId();
    const result = await this.db.execute(sql`with b as (
        select to_char(bk.booking_date,'YYYY-MM') as period, bk.status, bk.currency, bk.amount
        from bookings bk where bk.tenant_id=${tenant} and bk.type='entry'
          and ${workflowRecordFilter('booking', sql`bk.id`)}
      ), bounds as (
        select min(m) as first, greatest(max(m), to_char(now() at time zone 'Europe/Berlin','YYYY-MM')) as last
        from (select period as m from b union all
          select period from accounting_periods where tenant_id=${tenant}) x
      ), months as (
        select to_char(g,'YYYY-MM') as period from bounds,
          generate_series(to_date(bounds.first,'YYYY-MM'), to_date(bounds.last,'YYYY-MM'), interval '1 month') g
        where bounds.first is not null
      )
      select m.period, coalesce(p.locked,false) as locked, p.locked_at, p.locked_by, coalesce(p.note,'') as note,
        count(b.period) filter (where b.status='draft')::int as draft_count,
        count(b.period) filter (where b.status='posted')::int as posted_count,
        count(b.period) filter (where b.status='reversed')::int as reversed_count,
        count(b.period) filter (where b.currency<>'EUR')::int as foreign_count,
        coalesce(sum(abs(b.amount)) filter (where b.status='draft' and b.currency='EUR'),0)::text as draft_amount,
        coalesce(sum(abs(b.amount)) filter (where b.currency='EUR'),0)::text as total_amount
      from months m
      left join accounting_periods p on p.tenant_id=${tenant} and p.period=m.period
      left join b on b.period=m.period
      group by m.period,p.locked,p.locked_at,p.locked_by,p.note
      order by m.period desc`);
    const events = await this.db
      .execute(sql`select a.after->>'period' as period, a.action, a.actor,
        a.occurred_at, a.reason from audit_events a
      where a.tenant_id=${tenant} and a.entity='period' and a.action in ('period.lock','period.unlock')
      order by a.occurred_at desc, a.id desc`);
    const text = (value: unknown): string =>
      typeof value === 'string'
        ? value
        : typeof value === 'number' || typeof value === 'boolean'
          ? String(value)
          : '';
    const iso = (value: unknown): string | null =>
      value instanceof Date ? value.toISOString() : text(value) || null;
    const history = new Map<string, PeriodEventShape[]>();
    for (const event of events.rows as Array<Record<string, unknown>>) {
      const period = text(event.period);
      if (!PERIOD_RE.test(period)) continue;
      const list = history.get(period) ?? [];
      list.push({
        action: event.action === 'period.unlock' ? 'unlock' : 'lock',
        actor: text(event.actor),
        at: iso(event.occurred_at),
        reason: text(event.reason),
      });
      history.set(period, list);
    }
    const rows = result.rows as Array<Record<string, unknown>>;
    const returns = await this.vatReturns(
      new Map(rows.map((r) => [text(r.period), r.locked === true])),
    );
    return rows.map((row) => ({
      vat_return: returns.get(text(row.period)) ?? null,
      period: text(row.period),
      locked: row.locked === true,
      locked_at: iso(row.locked_at),
      locked_by: text(row.locked_by) || null,
      note: text(row.note),
      draft_count: Number(row.draft_count),
      posted_count: Number(row.posted_count),
      reversed_count: Number(row.reversed_count),
      foreign_count: Number(row.foreign_count),
      draft_amount: Number(row.draft_amount),
      total_amount: Number(row.total_amount),
      history: history.get(text(row.period)) ?? [],
    }));
  }

  async lock(
    period: string,
    actor: string,
    note?: string,
  ): Promise<PeriodShape> {
    assertPeriodFormat(period);
    const shape = await this.databaseService.transaction(
      async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        const drafts =
          await tx.execute(sql`select id from bookings b where tenant_id=${tenantId()} and type='entry' and status='draft'
          and ${workflowRecordFilter('booking', sql`b.id`)}
          and (to_char(booking_date,'YYYY-MM')=${period} or to_char(coalesce(tax_date,booking_date),'YYYY-MM')=${period}) limit 1`);
        if (drafts.rows.length)
          throw new ConflictException({
            error: 'period_lock_preview_required',
          });
        await tx.execute(
          sql`insert into accounting_periods (tenant_id, period, locked, locked_at, locked_by, note)
          values (${tenantId()}, ${period}, true, now(), ${actor}, ${note ?? ''})
          on conflict (tenant_id, period) do update set locked = true, locked_at = now(),
            locked_by = ${actor}, note = ${note ?? ''}`,
        );
        await writeAudit(tx, {
          actor,
          action: 'period.lock',
          entity: 'period',
          reason: note ?? '',
          after: { period, locked: true },
        });
        return this.readTx(tx, period);
      },
      { actor },
    );
    if (!shape) throw new NotFoundException({ error: 'not_found' });
    return shape;
  }

  async unlock(
    period: string,
    actor: string,
    reason?: string,
  ): Promise<PeriodShape> {
    assertPeriodFormat(period);
    if (!reason?.trim()) {
      throw new BadRequestException({ error: 'period_reason_required' });
    }
    const shape = await this.databaseService.transaction(
      async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        await tx.execute(
          sql`insert into accounting_periods (tenant_id, period, locked, locked_at, locked_by, note)
          values (${tenantId()}, ${period}, false, null, null, ${reason ?? ''})
          on conflict (tenant_id, period) do update set locked = false, locked_at = null,
            locked_by = null, note = ${reason ?? ''}`,
        );
        await writeAudit(tx, {
          actor,
          action: 'period.unlock',
          entity: 'period',
          reason: reason ?? '',
          after: { period, locked: false },
        });
        return this.readTx(tx, period);
      },
      { actor },
    );
    if (!shape) throw new NotFoundException({ error: 'not_found' });
    return shape;
  }

  lockPreview(period: string) {
    assertPeriodFormat(period);
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return (await inspectPeriodLock(tx, tenantId(), period)).preview;
    });
  }

  lockCommit(period: string, input: PeriodLockInput, actor: string) {
    assertPeriodFormat(period);
    return this.databaseService.transaction(
      (tx) => commitPeriodLock(tx, tenantId(), period, input, actor),
      { actor },
    );
  }

  lockStatus(period: string, key: string) {
    assertPeriodFormat(period);
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`set transaction isolation level repeatable read read only`,
      );
      return periodLockStatus(tx, tenantId(), period, key);
    });
  }

  private async readTx(
    tx: DbExecutor,
    period: string,
  ): Promise<PeriodShape | null> {
    const result = await tx.execute(
      sql`select period, locked, locked_at, locked_by, note
        from accounting_periods where period = ${period} and tenant_id = ${tenantId()}`,
    );
    const r = (result.rows as PeriodRow[])[0];
    if (!r) return null;
    return mapPeriod(r);
  }
}
