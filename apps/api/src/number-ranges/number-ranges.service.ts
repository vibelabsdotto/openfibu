import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { tenantId } from '../common/tenant';
import type { CreateNumberRangeDto, UpdateNumberRangeDto } from './dto';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface NumberRangeShape {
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

const str = (v: unknown, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);

export const NUMBER_RANGE_KINDS = ['invoice', 'receipt'] as const;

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

function mapRow(r: NumberRangeRow): NumberRangeShape {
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

  async list(): Promise<NumberRangeShape[]> {
    const result = await this.db.execute(
      sql`select * from number_ranges where tenant_id = ${tenantId()} order by kind asc`,
    );
    return (result.rows as NumberRangeRow[]).map(mapRow);
  }

  async get(id: string): Promise<NumberRangeShape> {
    const result = await this.db.execute(
      sql`select * from number_ranges where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const first = (result.rows as NumberRangeRow[])[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return mapRow(first);
  }

  /** Peek: naechste Nummer fuer `kind`, ohne zu verbrauchen. */
  async peek(kind: string): Promise<{ kind: string; next: string }> {
    assertKind(kind);
    const range = await this.findByKind(kind);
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
  async nextNumber(kind: string): Promise<string> {
    assertKind(kind);
    return this.databaseService.transaction(async (tx) => {
      const locked = await tx.execute(
        sql`select * from number_ranges where kind = ${kind} and tenant_id = ${tenantId()} order by year desc nulls last limit 1 for update`,
      );
      const current = (locked.rows as NumberRangeRow[])[0];
      if (!current) {
        throw new NotFoundException({ error: 'not_found' });
      }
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
    });
  }

  async create(dto: CreateNumberRangeDto): Promise<NumberRangeShape> {
    assertKind(dto.kind);
    const id = randomUUID();
    await this.db.execute(
      sql`insert into number_ranges (id, tenant_id, kind, prefix, letter, current, year)
        values (${id}, ${tenantId()}, ${dto.kind}, ${dto.prefix ?? ''}, ${dto.letter ?? ''},
          ${dto.current ?? 0}, ${dto.year ?? null})`,
    );
    return this.get(id);
  }

  async update(
    id: string,
    dto: UpdateNumberRangeDto,
  ): Promise<NumberRangeShape> {
    const current = await this.get(id);
    if (dto.current !== undefined && dto.current < current.current) {
      // P1-07: kein Zurückdrehen verbrauchter Kreise (Lücken dokumentieren,
      // nicht wiedervergeben).
      throw new BadRequestException({ error: 'range_rewind' });
    }
    await this.db.execute(
      sql`update number_ranges set prefix = ${dto.prefix ?? current.prefix},
        letter = ${dto.letter ?? current.letter},
        current = ${dto.current ?? current.current},
        year = ${dto.year === undefined ? current.year : dto.year}
        where id = ${id} and tenant_id = ${tenantId()}`,
    );
    return this.get(id);
  }

  async remove(id: string): Promise<{ ok: true }> {
    const current = await this.get(id);
    // P1-07: geführte Kreise nicht löschen, solange Belege existieren.
    if (current.kind === 'invoice') {
      const used = await this.db.execute(sql`select 1 from invoices where tenant_id = ${tenantId()} limit 1`);
      if (used.rows.length > 0) {
        throw new BadRequestException({ error: 'range_in_use' });
      }
    }
    if (current.kind === 'receipt') {
      const used = await this.db.execute(sql`select 1 from documents where tenant_id = ${tenantId()} limit 1`);
      if (used.rows.length > 0) {
        throw new BadRequestException({ error: 'range_in_use' });
      }
    }
    await this.db.execute(sql`delete from number_ranges where id = ${id} and tenant_id = ${tenantId()}`);
    return { ok: true };
  }

  private async findByKind(kind: string): Promise<NumberRangeShape | null> {
    const result = await this.db.execute(
      sql`select * from number_ranges where kind = ${kind} and tenant_id = ${tenantId()} order by year desc nulls last limit 1`,
    );
    const first = (result.rows as NumberRangeRow[])[0];
    return first ? mapRow(first) : null;
  }
}
