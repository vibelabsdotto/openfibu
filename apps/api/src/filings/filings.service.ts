import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { documentReady } from '../documents/stored-files';
import { DatabaseService } from '../database/database.service';
import type { DbExecutor } from '../common/audit';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  readWorkflowRemoval,
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { UstvaService } from '../ustva/ustva.service';
import type { UstvaSums } from '../common/tax';
import { withoutFiles } from '../common/without-files';
import { monthlyReportHash } from '../invoices/monthly-services/reporting';
import type {
  CreateFilingDto,
  CreateFilingEventDto,
  ListFilingsDto,
} from './dto';
import type { FilingEvent, FilingRecord } from './filings.types';
import { ustvaOfficialForm2026 } from '../ustva/official-form-2026';

const MAX_EVIDENCE_BYTES = 25 * 1024 * 1024;
type FilingView = FilingRecord &
  Awaited<ReturnType<typeof readWorkflowRemoval>>;
type StoredEvent = Omit<FilingEvent, 'created_at' | 'document_bytes'> & {
  created_at: Date | string;
  document_bytes: string | number;
};
type StoredRecord = Omit<
  FilingRecord,
  'created_at' | 'events' | 'status' | 'external_acceptance_verified'
> & { created_at: Date | string; events: StoredEvent[] };
const iso = (value: Date | string) => new Date(value).toISOString();

/** One SELECT produces the record and its history at one MVCC snapshot. */
const projection = sql`f.*,
  coalesce((select jsonb_agg(to_jsonb(e) order by
    case when e.type = 'submitted' then 0 else 1 end, e.created_at, e.id)
    from filing_events e where e.tenant_id=f.tenant_id and e.filing_id=f.id), '[]'::jsonb) as events,
  coalesce((select array_agg(s.booking_id order by s.booking_id)
    from filing_sources s where s.tenant_id=f.tenant_id and s.filing_id=f.id), ARRAY[]::uuid[]) as source_booking_ids`;

function record(row: StoredRecord): FilingRecord {
  const events = row.events.map((event) => ({
    ...event,
    created_at: iso(event.created_at),
    document_bytes: Number(event.document_bytes),
  }));
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    kind: row.kind,
    period: row.period,
    method: row.method,
    version: row.version,
    replaces_id: row.replaces_id,
    reason: row.reason,
    created_by: row.created_by,
    created_at: iso(row.created_at),
    snapshot: row.snapshot,
    snapshot_hash: row.snapshot_hash,
    official_form: ustvaOfficialForm2026(row.snapshot),
    source_booking_ids: row.source_booking_ids,
    events,
    status: events.at(-1)?.type ?? 'prepared',
    external_acceptance_verified: false,
  };
}

/** Versions from before 0080 with monthly services carry whole files inside, so
 * their hash differs although nothing changed. */
function sameWithoutFiles(current: UstvaSums, stored: UstvaSums): boolean {
  const facts = (sums: UstvaSums) => {
    const { snapshot_hash: _hash, ...rest } = withoutFiles(sums);
    void _hash;
    return monthlyReportHash({
      ...rest,
      monthly_services: rest.monthly_services && {
        ...rest.monthly_services,
        snapshot_hash: undefined,
      },
    });
  };
  return !!stored.monthly_services && facts(current) === facts(stored);
}

@Injectable()
export class FilingsService {
  constructor(private readonly database: DatabaseService) {}

  async list(query: ListFilingsDto): Promise<{
    data: FilingView[];
    total: number;
    page: number;
    limit: number;
  }> {
    const { page = 1, limit = 25 } = query;
    const offset = (page - 1) * limit;
    if (!Number.isSafeInteger(offset))
      throw new BadRequestException({ error: 'bad_request' });
    const filters = [
      sql`f.tenant_id=${tenantId()}`,
      workflowRecordFilter('filing', sql`f.id`, query.archived === 'true'),
    ];
    if (query.kind !== undefined) filters.push(sql`f.kind=${query.kind}`);
    if (query.period !== undefined) filters.push(sql`f.period=${query.period}`);
    if (query.method !== undefined) filters.push(sql`f.method=${query.method}`);
    const result = await this.database.db.execute(sql`with matching as (
        select ${projection} from filing_records f where ${sql.join(filters, sql` and `)}
      ), page_rows as (
        select * from matching order by created_at desc, id desc limit ${limit} offset ${offset}
      ) select (select count(*) from matching) as total,
        coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc, p.id desc) from page_rows p), '[]'::jsonb) as data`);
    const row = result.rows[0] as { total: string; data: StoredRecord[] };
    return {
      data: await Promise.all(
        row.data.map(async (item) => ({
          ...record(item),
          ...(await readWorkflowRemoval(this.database.db, 'filing', item.id)),
        })),
      ),
      total: Number(row.total),
      page,
      limit,
    };
  }

  get(id: string): Promise<FilingView> {
    return this.getFrom(this.database.db, id);
  }

  async remove(id: string) {
    this.assertOwner();
    return this.mutate(
      (tx) => removeWorkflowRecord(tx, 'filing', id, currentTenant().email),
      'Aus dem aktiven Abgabeworkflow entfernt; Originalstand bleibt erhalten.',
    );
  }

  async create(dto: CreateFilingDto): Promise<FilingRecord> {
    this.assertOwner();
    return this.mutate(async (tx) => {
      await this.lockJournal(tx);
      await this.lockChain(tx, dto.kind, dto.period);
      // An archived predecessor is retained ancestry, not a workflow target.
      // Never filter or renumber the immutable version chain.
      const previous = dto.replaces_id
        ? await this.getFrom(tx, dto.replaces_id)
        : null;
      const latest = await this.latestId(tx, dto.kind, dto.period);
      if (
        (latest && previous?.id !== latest) ||
        (!latest && previous) ||
        (previous &&
          (previous.kind !== dto.kind || previous.period !== dto.period))
      ) {
        throw new ConflictException({ error: 'filing_version_conflict' });
      }
      const snapshot = await this.preview(tx, dto.period, dto.method);
      // The caller reviewed (and exported) a specific state. A different state
      // must not become a new version that a later `submitted` could reuse.
      if (
        dto.expected_snapshot_hash !== undefined &&
        snapshot.snapshot_hash !== dto.expected_snapshot_hash
      )
        throw new ConflictException({ error: 'filing_stale' });
      const id = randomUUID();
      await tx.execute(sql`insert into filing_records
        (id,tenant_id,kind,period,method,version,replaces_id,reason,created_by,snapshot,snapshot_hash)
        values (${id},${tenantId()},${dto.kind},${dto.period},${dto.method},${(previous?.version ?? 0) + 1},
          ${previous?.id ?? null},${dto.reason},${currentTenant().email},${JSON.stringify(snapshot)}::jsonb,${snapshot.snapshot_hash})`);
      if (snapshot.source_rows.length) {
        const ids = [
          ...new Set(snapshot.source_rows.map((row) => row.id)),
        ].sort();
        await tx.execute(sql`insert into filing_sources(tenant_id,filing_id,booking_id)
          select ${tenantId()}::uuid, ${id}::uuid, value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)`);
      }
      return this.getFrom(tx, id);
    }, dto.reason);
  }

  async addEvent(id: string, dto: CreateFilingEventDto): Promise<FilingRecord> {
    this.assertOwner();
    return this.mutate(async (tx) => {
      if (dto.type === 'submitted') await this.lockJournal(tx);
      const identity = await this.getFrom(tx, id);
      await this.lockChain(tx, identity.kind, identity.period);
      await assertWorkflowRecordActive(tx, 'filing', id);
      // Reload history after waiting for a concurrent append to commit.
      const filing = await this.getFrom(tx, id);
      // The declared state must be exactly the archived one, for every event type.
      if (
        dto.expected_snapshot_hash !== undefined &&
        dto.expected_snapshot_hash !== filing.snapshot_hash
      )
        throw new ConflictException({ error: 'filing_stale' });
      if (dto.type === 'submitted') {
        if (filing.status !== 'prepared')
          throw new ConflictException({ error: 'filing_event_conflict' });
        if ((await this.latestId(tx, filing.kind, filing.period)) !== id)
          throw new ConflictException({ error: 'filing_stale' });
        const current = await this.preview(tx, filing.period, filing.method);
        if (
          current.snapshot_hash !== filing.snapshot_hash &&
          !sameWithoutFiles(current, filing.snapshot)
        )
          throw new ConflictException({ error: 'filing_stale' });
        if (current.blocking_issues.length)
          throw new ConflictException({ error: 'filing_blocked' });
      } else if (filing.status !== 'submitted') {
        throw new ConflictException({ error: 'filing_event_conflict' });
      }
      const evidence = await this.evidence(tx, dto.document_id);
      await tx.execute(sql`insert into filing_events
        (id,tenant_id,filing_id,type,document_id,document_sha256,document_bytes,reference,note,created_by)
        values (${randomUUID()},${tenantId()},${id},${dto.type},${dto.document_id},${evidence.hash},${evidence.bytes},
          ${dto.reference},${dto.note},${currentTenant().email})`);
      return this.getFrom(tx, id);
    }, dto.note);
  }

  private assertOwner(): void {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
  }

  private async getFrom(tx: DbExecutor, id: string): Promise<FilingView> {
    const result = await tx.execute(
      sql`select ${projection} from filing_records f where f.tenant_id=${tenantId()} and f.id=${id}`,
    );
    const row = result.rows[0] as StoredRecord | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return { ...record(row), ...(await readWorkflowRemoval(tx, 'filing', id)) };
  }

  private async latestId(
    tx: DbExecutor,
    kind: string,
    period: string,
  ): Promise<string | null> {
    const result = await tx.execute(
      sql`select id from filing_records where tenant_id=${tenantId()} and kind=${kind} and period=${period} order by version desc limit 1`,
    );
    return (result.rows[0] as { id: string } | undefined)?.id ?? null;
  }

  private async lockChain(
    tx: DbExecutor,
    kind: string,
    period: string,
  ): Promise<void> {
    await tx.execute(
      sql`select filing_lock(${tenantId()}::uuid,${kind},${period})`,
    );
  }

  private async lockJournal(tx: DbExecutor): Promise<void> {
    // The actual calculator joins bookings and invoices. Hold both relations
    // stable until COMMIT, including writers that do not use service locks.
    // SHARE locks are compatible between filing readers. Never upgrade them.
    await tx.execute(sql`lock table bookings, invoices, invoice_service_contracts, invoice_service_events,
      invoice_items, invoice_payments, booking_documents, booking_evidence, documents, chart_of_accounts in share mode`);
  }

  private preview(
    tx: DbExecutor,
    period: string,
    method: string,
  ): Promise<UstvaSums> {
    // A transaction-only view, not a new pool and never a changed singleton.
    // Fail closed if a future calculator starts reaching outside its executor.
    // Filing snapshots archive only the posted journal; drafts stay preview.
    const transactionDatabase = new Proxy(this.database, {
      get(_target, key) {
        if (key === 'db') return tx;
        throw new Error('filing_calculator_requires_transaction_adapter');
      },
    });
    return new UstvaService(transactionDatabase).preview(period, method, false);
  }

  private async evidence(
    tx: DbExecutor,
    id: string,
  ): Promise<{ hash: string; bytes: number }> {
    await assertWorkflowRecordActive(tx, 'document', id);
    const found = await tx.execute(
      sql`select path,bytes,content_sha256 from documents where tenant_id=${tenantId()} and id=${id} for share`,
    );
    const doc = found.rows[0] as
      | {
          path: string | null;
          bytes: string | number;
          content_sha256: string | null;
        }
      | undefined;
    if (!doc) throw new NotFoundException({ error: 'not_found' });
    const invalid = () =>
      new ConflictException({ error: 'filing_evidence_invalid' });
    if (
      !doc.path ||
      !doc.content_sha256 ||
      !/^[a-f0-9]{64}$/.test(doc.content_sha256)
    )
      throw invalid();
    if (Number(doc.bytes) > MAX_EVIDENCE_BYTES)
      throw new HttpException({ error: 'payload_too_large' }, 413);
    if (!documentReady(doc)) throw invalid();
    return { hash: doc.content_sha256, bytes: Number(doc.bytes) };
  }

  private async mutate<T>(
    fn: (tx: DbExecutor) => Promise<T>,
    reason: string,
  ): Promise<T> {
    try {
      return await this.database.transaction(
        async (tx) => {
          await tx.execute(sql`set local lock_timeout = '5s'`);
          await tx.execute(
            sql`select journal_lock_tenant(${tenantId()}::uuid)`,
          );
          return fn(tx);
        },
        { actor: currentTenant().email, reason },
      );
    } catch (error) {
      let cause: unknown = error;
      while (cause && typeof cause === 'object') {
        const pg = cause as {
          code?: string;
          message?: string;
          cause?: unknown;
        };
        if (pg.code === '55P03' || pg.code === '40P01' || pg.code === '40001')
          throw new ConflictException({ error: 'filing_busy' });
        if (pg.code === '23505')
          throw new ConflictException({ error: 'filing_version_conflict' });
        if (
          pg.code === '23514' &&
          ['filing_version_conflict', 'filing_event_conflict'].includes(
            pg.message ?? '',
          )
        )
          throw new ConflictException({ error: pg.message });
        if (pg.cause === cause) break;
        cause = pg.cause;
      }
      throw error;
    }
  }
}
