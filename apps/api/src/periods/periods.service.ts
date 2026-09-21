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

export const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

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
