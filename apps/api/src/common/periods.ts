import { ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from './audit';
import { tenantId } from './tenant';

/** Periode YYYY-MM aus ISO-Datum (YYYY-MM-DD). */
export function periodOf(dateStr: string): string {
  return dateStr.slice(0, 7);
}

/** Sperrprüfung: Buchungsmonat darf nicht gesperrt sein (P0-04). */
export async function assertPeriodOpen(
  exec: DbExecutor,
  dateStr: string,
): Promise<void> {
  const period = periodOf(dateStr);
  const res = await exec.execute(
    sql`select locked from accounting_periods where period = ${period} and tenant_id = ${tenantId()}`,
  );
  const row = (res.rows as Array<{ locked: boolean }>)[0];
  if (row?.locked) {
    throw new ConflictException({ error: 'period_locked' });
  }
}
