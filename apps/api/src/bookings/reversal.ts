import { BadRequestException, ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { writeAudit, type DbExecutor } from '../common/audit';
import { removableReversalSql } from '../common/reversal-draft';
import {
  deleteWorkflowRecord,
  type WorkflowDeleteResult,
} from '../common/workflow-removal';

export interface ReversalDay {
  date: string;
  basis: 'requested' | 'original_day' | 'first_open_month';
  message: string;
}

const formatDate = (day: string) => day.split('-').reverse().join('.');

const nextMonth = (period: string): string => {
  const [year, month] = period.split('-').map(Number);
  return month === 12
    ? `${year + 1}-01`
    : `${year}-${String(month + 1).padStart(2, '0')}`;
};

export async function lockedPeriods(
  tx: DbExecutor,
  tenant: string,
): Promise<Set<string>> {
  const found = await tx.execute(sql`select period from accounting_periods
    where tenant_id=${tenant} and locked`);
  return new Set(
    (found.rows as Array<{ period: string }>).map((row) => row.period),
  );
}

/** A reversal stands on the chosen day, else on the day of the original while
 * its month is open, else on the first day of the next open month. */
export function reversalDay(
  locked: ReadonlySet<string>,
  original: string,
  requested?: string,
): ReversalDay {
  const firstOpen = (from: string) => {
    let period = from.slice(0, 7);
    while (locked.has(period)) period = nextMonth(period);
    return period === from.slice(0, 7) ? from : `${period}-01`;
  };
  if (requested !== undefined) {
    const date = requested.slice(0, 10);
    if (date < original)
      throw new BadRequestException({
        error: 'reversal_before_original',
        field: 'date',
        message: `Das Storno darf nicht vor der Buchung liegen. Wähle einen Tag ab ${formatDate(original)}.`,
      });
    if (locked.has(date.slice(0, 7)))
      throw new ConflictException({
        error: 'period_locked',
        field: 'date',
        first_open_date: firstOpen(date),
        message: `Der Monat ist gesperrt. Wähle einen Tag ab ${formatDate(firstOpen(date))}.`,
      });
    return {
      date,
      basis: 'requested',
      message: `Das Storno steht am ${formatDate(date)}.`,
    };
  }
  const date = firstOpen(original);
  return date === original
    ? {
        date,
        basis: 'original_day',
        message: `Das Storno steht am ${formatDate(date)}, dem Tag der Buchung.`,
      }
    : {
        date,
        basis: 'first_open_month',
        message: `Das Storno steht am ${formatDate(date)}. Der Monat der Buchung ist gesperrt, das ist der erste offene Tag danach.`,
      };
}

/** Deletes a whole reversal draft, whichever of its rows is named. Null when
 * `id` is no such draft. The caller holds the journal lock of the tenant. */
export async function deleteReversalDraft(
  tx: DbExecutor,
  tenant: string,
  id: string,
  actor: string,
): Promise<(WorkflowDeleteResult & { deleted_ids: string[] }) | null> {
  const found = await tx.execute(sql`select g.id, g.reversal_of,
      g.parent_booking_id, g.tax_source_booking_id, g.posting_kind
    from bookings x join bookings g on g.tenant_id=x.tenant_id
      and g.journal_group_id=x.journal_group_id
    where x.tenant_id=${tenant} and x.id=${id}::uuid
      and ${removableReversalSql(sql`${tenant}::uuid`, sql`x`)}
    order by g.tax_source_booking_id is null, g.parent_booking_id is null, g.id
    for update of g`);
  const rows = found.rows as Array<{ id: string; reversal_of: string }>;
  if (!rows.length) return null;
  const ids = rows.map((row) => row.id);
  const list = sql.join(
    ids.map((value) => sql`${value}::uuid`),
    sql`, `,
  );
  await writeAudit(tx, {
    actor,
    action: 'booking.reversal.discard',
    entity: 'booking',
    entityId: rows[rows.length - 1].reversal_of,
    before: { reversal_draft: rows },
    after: { status: 'posted' },
  });
  await tx.execute(sql`update bookings set journal_draft_version=null,
      journal_group_id=null, reversal_of=null, tax_source_booking_id=null,
      parent_booking_id=null, posting_kind=case when posting_kind='manual-tax'
        then 'manual' else posting_kind end
    where tenant_id=${tenant} and id in (${list}) and status='draft'`);
  let result: WorkflowDeleteResult | undefined;
  for (const row of rows)
    result = await deleteWorkflowRecord(tx, 'booking', row.id, actor);
  return { ...result!, id, deleted_ids: ids };
}
