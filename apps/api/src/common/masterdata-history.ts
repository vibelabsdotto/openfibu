import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { DatabaseService } from '../database/database.service';
import type { DbExecutor } from './audit';
import { tenantId } from './tenant';

export type MasterdataEntity =
  'chart_of_accounts' | 'categories' | 'bank_accounts' | 'contacts';
export interface HistoryQuery {
  page?: string;
  limit?: string;
}

/** One client, actor from DatabaseService's request context, and the SAME
 * tenant lock as raw-SQL posting guards. Acquire before the first read so two
 * partial updates cannot overwrite each other's values. Database triggers own
 * the full row history, including nested contact components and raw writes. */
export async function masterdataWrite<T>(
  database: DatabaseService,
  fn: (tx: DbExecutor) => Promise<T>,
): Promise<T> {
  try {
    return await database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      return fn(tx);
    });
  } catch (error) {
    const pg = databaseError(error);
    if (pg?.code === '22P02')
      throw new BadRequestException({ error: 'bad_request' });
    if (
      pg &&
      ['23503', '23505', '23514', '40001', '40P01', '55P03'].includes(
        pg.code ?? '',
      )
    ) {
      const reason = pg.message?.startsWith('masterdata_')
        ? pg.message
        : 'masterdata_conflict';
      throw new ConflictException({ error: reason });
    }
    throw error;
  }
}
function databaseError(
  error: unknown,
): { code?: string; message?: string } | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as {
    code?: string;
    message?: string;
    cause?: unknown;
  };
  return candidate.code ? candidate : databaseError(candidate.cause);
}

/** History remains accessible after deletion. Child contact events use the
 * parent entity_id and keep every original child ID in their full snapshots.
 * This is recorded-time history, not a backdated tax-mapping approval. */
export async function masterdataHistory(
  exec: DbExecutor,
  entity: MasterdataEntity,
  id: string,
  query: HistoryQuery = {},
) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )
    throw new BadRequestException({ error: 'bad_request' });
  const page = Number(query.page ?? 1),
    limit = Number(query.limit ?? 50);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isSafeInteger((page - 1) * limit)
  )
    throw new BadRequestException({ error: 'bad_request' });
  const entities =
    entity === 'contacts'
      ? [
          'contacts',
          'contact_addresses',
          'company_details',
          'person_details',
          'contact_type_links',
          'person_roles',
        ]
      : [entity];
  const filter = sql`tenant_id=${tenantId()} AND entity_id=${id}::uuid AND entity IN (${sql.join(
    entities.map((e) => sql`${e}`),
    sql`, `,
  )})`;
  // Count and page share one snapshot, including concurrent history appends.
  const result = await exec.execute(sql`WITH entries AS MATERIALIZED (
      SELECT id,tenant_id,occurred_at,actor,action,entity,entity_id,reason,before,after
      FROM audit_events WHERE ${filter}
    ) SELECT (SELECT count(*)::integer FROM entries) AS total,
      COALESCE((SELECT jsonb_agg(to_jsonb(slice) ORDER BY occurred_at,id) FROM (
        SELECT * FROM entries ORDER BY occurred_at,id LIMIT ${limit} OFFSET ${(page - 1) * limit}
      ) slice),'[]'::jsonb) AS events`);
  const row = (result.rows as Array<{ total: number; events: unknown[] }>)[0];
  const total = Number(row?.total ?? 0);
  if (total === 0) throw new NotFoundException({ error: 'not_found' });
  return { events: row?.events ?? [], total, page, limit };
}
