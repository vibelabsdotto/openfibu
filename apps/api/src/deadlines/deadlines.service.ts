import { BadRequestException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { writeAudit } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import { CompanyTaxService } from '../company-tax/company-tax.service';
import { currentTenant, tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { DatabaseService } from '../database/database.service';
import { LegalFormsService, today } from '../legal-forms/legal-forms.service';
import { addDays } from '../legal-forms/profile';
import type { DeadlineDoneDto, DeadlineQueryDto } from './dto';
import {
  computeDeadlines,
  type Deadline,
  DEADLINE_CATEGORIES,
  holidayState,
} from './rules';

export interface DeadlineShape extends Deadline {
  /** Never with a condition: nobody knows here whether the date applies. */
  overdue: boolean;
  /** manual: ticked off; filing: submission recorded in the filings. */
  done: { at: string; by: string; note: string; source: string } | null;
}

/** Dates are computed from the profile on every read; only ticks are stored. */
@Injectable()
export class DeadlinesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly legalForms: LegalFormsService,
    private readonly companyTax: CompanyTaxService,
  ) {}

  async list(query: DeadlineQueryDto) {
    const now = today();
    const from = query.from ?? addDays(now, -31);
    const to = query.to ?? addDays(now, 366);
    if (from > to || addDays(from, 366 * 5) < to)
      throw new BadRequestException({
        error: 'bad_period',
        message: 'Der Zeitraum umfasst höchstens fünf Jahre.',
      });
    const profiles = await this.legalForms.profiles();
    const state = query.state ?? holidayState(profiles, now);
    const head = {
      from,
      to,
      today: now,
      profile: profiles.length > 0,
      federal_state: state,
      /** Without a state only nationwide holidays move a date. */
      federal_state_missing: profiles.length > 0 && !state,
      categories: DEADLINE_CATEGORIES,
    };
    if (profiles.length === 0)
      return { ...head, deadlines: [] as DeadlineShape[] };
    const [quarters, distributions, done, filed, size] = await Promise.all([
      this.recapitulativeQuarters(),
      this.distributions(),
      this.states(),
      this.filed(),
      profiles.at(-1)?.size_class ? null : this.companyTax.smallSize(now),
    ]);
    const deadlines = computeDeadlines(
      {
        today: now,
        profiles,
        state,
        recapitulative_quarters: quarters,
        distributions,
        size_class: size,
      },
      from,
      to,
    ).map((d): DeadlineShape => {
      const tick =
        done.get(`${d.key}|${d.period}`) ??
        (d.key === 'vat_return' ? filed.get(d.period) : undefined) ??
        null;
      return {
        ...d,
        done: tick,
        overdue:
          !tick && !d.condition && d.due_date !== null && d.due_date < now,
      };
    });
    return { ...head, deadlines };
  }

  async setDone(dto: DeadlineDoneDto) {
    // Only a date that applies can be done; reopening always works.
    if (dto.done) {
      const { deadlines } = await this.list({
        from: addDays(today(), -731),
        to: addDays(today(), 1095),
      });
      if (!deadlines.some((d) => d.key === dto.key && d.period === dto.period))
        throw new BadRequestException({
          error: 'deadline_not_found',
          message: 'Diesen Termin gibt es für das Unternehmen nicht.',
        });
    }
    return masterdataWrite(this.database, async (tx) => {
      const actor = currentTenant().email;
      const read = async () =>
        (
          await tx.execute(
            sql`select deadline_key as key, period, done_at, done_by, note
              from deadline_states where tenant_id = ${tenantId()}
                and deadline_key = ${dto.key} and period = ${dto.period}`,
          )
        ).rows[0] ?? null;
      const before = await read();
      if (dto.done)
        await tx.execute(
          sql`insert into deadline_states (tenant_id, deadline_key, period, done_by, note)
            values (${tenantId()}, ${dto.key}, ${dto.period}, ${actor}, ${dto.note ?? ''})
            on conflict (tenant_id, deadline_key, period)
            do update set note = coalesce(${dto.note ?? null}, deadline_states.note)`,
        );
      else
        await tx.execute(
          sql`delete from deadline_states where tenant_id = ${tenantId()}
            and deadline_key = ${dto.key} and period = ${dto.period}`,
        );
      const after = await read();
      if (JSON.stringify(before) !== JSON.stringify(after))
        await writeAudit(tx, {
          actor,
          action: dto.done ? 'deadline.done' : 'deadline.reopen',
          entity: 'deadline',
          before: before ?? { key: dto.key, period: dto.period },
          after,
        });
      return { key: dto.key, period: dto.period, done: after !== null };
    });
  }

  private async states() {
    const res = await this.database.db.execute<{
      key: string;
      period: string;
      done_at: string;
      done_by: string;
      note: string;
    }>(
      sql`select deadline_key as key, period, done_at, done_by, note
        from deadline_states where tenant_id = ${tenantId()}`,
    );
    return new Map(
      res.rows.map((r) => [
        `${r.key}|${r.period}`,
        {
          at: new Date(r.done_at).toISOString(),
          by: r.done_by,
          note: r.note,
          source: 'manual',
        },
      ]),
    );
  }

  /** VAT returns whose submission is recorded in the filings. */
  private async filed() {
    const res = await this.database.db.execute<{
      period: string;
      at: string;
      by: string;
    }>(
      sql`select distinct on (r.period) r.period, e.created_at as at, e.created_by as by
        from filing_records r
        join filing_events e on e.filing_id = r.id and e.tenant_id = r.tenant_id
        where r.tenant_id = ${tenantId()} and r.kind = 'ustva'
          and e.type in ('submitted', 'accepted')
          and ${workflowRecordFilter('filing', sql`r.id`)}
        order by r.period, e.created_at`,
    );
    return new Map(
      res.rows.map((r) => [
        r.period,
        {
          at: new Date(r.at).toISOString(),
          by: r.by,
          note: '',
          source: 'filing',
        },
      ]),
    );
  }

  /** Quarters with services under § 3a Abs. 2 UStG, drafts included. */
  private async recapitulativeQuarters(): Promise<string[]> {
    const res = await this.database.db.execute<{ quarter: string }>(
      sql`select distinct to_char(coalesce(b.tax_date, b.booking_date), 'YYYY-"Q"Q') as quarter
        from bookings b
        where b.tenant_id = ${tenantId()} and b.type = 'entry'
          and b.tax_category = 'eu-b2b-service'
          and b.posting_kind in ('manual', 'invoice-revenue')
          and b.status in ('draft', 'posted')
          and ${workflowRecordFilter('booking', sql`b.id`)}`,
    );
    return res.rows.map((r) => r.quarter);
  }

  private async distributions() {
    const res = await this.database.db.execute<{ id: string; paid_on: string }>(
      sql`select a.id, a.paid_on::text from profit_appropriations a
        where a.tenant_id = ${tenantId()} and a.status = 'posted'
          and a.paid_on is not null and a.reversal_of is null`,
    );
    return res.rows;
  }
}
