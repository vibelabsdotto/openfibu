import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import {
  assertWorkflowRecordActive,
  readWorkflowRemoval,
  readWorkflowRemovals,
  workflowRemovalOf,
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import type { CreateNumberRangeDto, UpdateNumberRangeDto } from './dto';
import { masterdataWrite } from '../common/masterdata-history';

type WorkflowRemoval = Awaited<ReturnType<typeof readWorkflowRemoval>>;

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface NumberRangeShape extends WorkflowRemoval {
  id: string;
  kind: string;
  prefix: string;
  letter: string;
  current: number;
  year: number | null;
  next_preview: string;
}

export interface NumberRangeRow {
  id: string;
  kind: string;
  prefix: string | null;
  letter: string | null;
  current: number | null;
  year: number | null;
}

const str = (v: string | null | undefined, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);

export const NUMBER_RANGE_KINDS = [
  'invoice',
  'quote',
  'receipt',
  'donation',
] as const;

/**
 * Format `YY[Buchstabe][Praefix]###` (CONTRACT §2, z. B. `26R001`):
 * zweistelliges Jahr + Buchstabe + Praefix + dreistellig Zaehler.
 */
export function formatNumber(
  range: { prefix: string; letter: string; year: number | null },
  seq: number,
  now = new Date(),
): string {
  const fullYear = range.year ?? now.getFullYear();
  const yy = String(fullYear % 100).padStart(2, '0');
  return `${yy}${range.letter}${range.prefix}${String(seq).padStart(3, '0')}`;
}

function mapRow(
  r: NumberRangeRow,
): Omit<NumberRangeShape, keyof WorkflowRemoval> {
  const letter = str(r.letter);
  const prefix = str(r.prefix);
  const current = Number(r.current ?? 0);
  return {
    id: String(r.id),
    kind: str(r.kind),
    prefix,
    letter,
    current,
    year: r.year === null || r.year === undefined ? null : Number(r.year),
    next_preview: formatNumber(
      { prefix, letter, year: r.year ?? null },
      current + 1,
    ),
  };
}

function assertKind(kind: string): void {
  if (!(NUMBER_RANGE_KINDS as readonly string[]).includes(kind)) {
    throw new BadRequestException({ error: 'bad_request' });
  }
}

/**
 * Nummernkreise-CRUD (CONTRACT §2/`number_ranges`, §4
 * `/v1/number-ranges`). `GET next` ist Peek (verbraucht NICHT);
 * `nextNumber()` vergibt atomar (Transaktion + Row-Lock) und wird
 * von Documents/Bookings beim Speichern aufgerufen.
 */
@Injectable()
export class NumberRangesService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): RawDb {
    return this.databaseService.db;
  }

  async list(query: { archived?: string } = {}): Promise<NumberRangeShape[]> {
    const result = await this.db.execute(
      sql`select * from number_ranges where tenant_id = ${tenantId()}
        and ${workflowRecordFilter('number_range', sql`number_ranges.id`, query.archived === 'true')}
        order by kind asc, id asc`,
    );
    const rows = result.rows as NumberRangeRow[];
    const removals = await readWorkflowRemovals(
      this.db,
      'number_range',
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({
      ...mapRow(row),
      ...workflowRemovalOf(removals, row.id),
    }));
  }

  async get(
    id: string,
    exec: RawDb = this.db,
    lock = false,
  ): Promise<NumberRangeShape> {
    const result = await exec.execute(
      sql`select * from number_ranges where id = ${id} and tenant_id = ${tenantId()} ${lock ? sql`for update` : sql``}`,
    );
    const first = (result.rows as NumberRangeRow[])[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return {
      ...mapRow(first),
      ...(await readWorkflowRemoval(exec, 'number_range', id)),
    };
  }

  /** Peek: naechste Nummer fuer `kind`, ohne zu verbrauchen. */
  async peek(
    kind: string,
    year = new Date().getFullYear(),
  ): Promise<{ kind: string; next: string }> {
    assertKind(kind);
    const range = await this.findByKind(kind, this.db, false, year);
    if (!range) throw new NotFoundException({ error: 'not_found' });
    return {
      kind,
      next: formatNumber(
        { prefix: range.prefix, letter: range.letter, year: range.year },
        range.current + 1,
      ),
    };
  }

  /**
   * Atomare Vergabe (P1-01/P1-07): Transaktion auf EINER Connection +
   * Row-Lock — die alte BEGIN/COMMIT-Folge über Pool-Calls war kein
   * Schutz. Peek (`GET next`) verbraucht weiterhin nichts.
   */
  async nextNumber(
    kind: string,
    transaction?: RawDb,
    year = new Date().getFullYear(),
  ): Promise<string> {
    assertKind(kind);
    const allocate = async (tx: RawDb): Promise<string> => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      const current = await this.findByKind(kind, tx, true, year);
      if (!current) {
        throw new NotFoundException({ error: 'not_found' });
      }
      await assertWorkflowRecordActive(tx, 'number_range', current.id);
      const seq = Number(current.current ?? 0) + 1;
      await tx.execute(
        sql`update number_ranges set current = ${seq} where id = ${String(current.id)} and tenant_id = ${tenantId()}`,
      );
      return formatNumber(
        {
          prefix: str(current.prefix),
          letter: str(current.letter),
          year:
            current.year === null || current.year === undefined
              ? null
              : Number(current.year),
        },
        seq,
      );
    };
    return transaction
      ? allocate(transaction)
      : this.databaseService.transaction(allocate);
  }

  async create(dto: CreateNumberRangeDto): Promise<NumberRangeShape> {
    assertKind(dto.kind);
    const id = randomUUID();
    return masterdataWrite(this.databaseService, async (tx) => {
      await tx.execute(
        sql`insert into number_ranges (id, tenant_id, kind, prefix, letter, current, year)
        values (${id}, ${tenantId()}, ${dto.kind}, ${dto.prefix ?? ''}, ${dto.letter ?? ''},
          ${dto.current ?? 0}, ${dto.year ?? new Date().getFullYear()})`,
      );
      return this.get(id, tx);
    });
  }

  async update(
    id: string,
    dto: UpdateNumberRangeDto,
  ): Promise<NumberRangeShape> {
    return masterdataWrite(this.databaseService, async (tx) => {
      await assertWorkflowRecordActive(tx, 'number_range', id);
      const current = await this.get(id, tx, true);
      if (dto.current !== undefined && dto.current < current.current) {
        // P1-07: kein Zurückdrehen verbrauchter Kreise (Lücken dokumentieren,
        // nicht wiedervergeben).
        throw new BadRequestException({ error: 'range_rewind' });
      }
      await tx.execute(
        sql`update number_ranges set prefix = ${dto.prefix ?? current.prefix},
        letter = ${dto.letter ?? current.letter},
        current = ${dto.current ?? current.current},
        year = ${dto.year === undefined ? current.year : dto.year}
        where id = ${id} and tenant_id = ${tenantId()}`,
      );
      return this.get(id, tx);
    });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, (tx) =>
      removeWorkflowRecord(tx, 'number_range', id, currentTenant().email),
    );
  }

  private async findByKind(
    kind: string,
    exec: RawDb = this.db,
    lock = false,
    year = new Date().getFullYear(),
  ): Promise<ReturnType<typeof mapRow> | null> {
    if (!Number.isInteger(year) || year < 1900 || year > 9999) {
      throw new BadRequestException({ error: 'bad_range_year' });
    }
    const result = await exec.execute(sql`select * from number_ranges
      where kind = ${kind} and tenant_id = ${tenantId()}
        and ${workflowRecordFilter('number_range', sql`number_ranges.id`)}
        and (year = ${year} or (year is null and ${year} = ${new Date().getFullYear()}))
      order by year desc nulls last, id ${lock ? sql`for update` : sql``}`);
    const rows = result.rows as NumberRangeRow[];
    const exact = rows.filter((row) => Number(row.year) === year);
    const eligible = exact.length ? exact : rows;
    if (eligible.length > 1)
      throw new BadRequestException({ error: 'ambiguous_number_range' });
    return eligible[0] ? mapRow(eligible[0]) : null;
  }
}
