import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { tenantId } from '../common/tenant';
import { toEur, toMinor } from '../money';
import type { CreateArticleDto, UpdateArticleDto } from './dto';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface ArticleShape {
  id: string;
  name: string;
  unit: string;
  net_price: number;
  net_price_eur: string;
  tax_rate: number;
  description: string;
  active: boolean;
}

interface ArticleRow {
  id: string;
  name: string;
  unit: string | null;
  net_price: number | string | null;
  tax_rate: number | string | null;
  description: string | null;
  active: boolean | null;
}

const str = (v: string | null | undefined, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);
const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Loest die Preis-Eingabe auf (`net_price_eur` gewinnt vor `net_price`). */
function resolveNetPrice(dto: {
  net_price_eur?: string | number;
  net_price?: number;
}): number | undefined {
  if (dto.net_price_eur !== undefined) {
    try {
      return toMinor(dto.net_price_eur);
    } catch {
      throw new BadRequestException({ error: 'bad_request' });
    }
  }
  if (dto.net_price !== undefined) {
    const n = Math.trunc(Number(dto.net_price));
    if (!Number.isSafeInteger(n)) {
      throw new BadRequestException({ error: 'bad_request' });
    }
    return n;
  }
  return undefined;
}

function mapRow(r: ArticleRow): ArticleShape {
  const minor =
    typeof r.net_price === 'string' ? Number(r.net_price) : (r.net_price ?? 0);
  return {
    id: String(r.id),
    name: str(r.name),
    unit: str(r.unit, 'Stk'),
    net_price: Math.trunc(Number(minor)),
    net_price_eur: toEur(Math.trunc(Number(minor))),
    tax_rate: num(r.tax_rate, 19),
    description: str(r.description),
    active: r.active !== false,
  };
}

/**
 * Artikel-CRUD (CONTRACT §2/`articles`, §4 `/v1/articles`).
 * Eingabe `net_price_eur` (String/Number), Ablage `net_price`
 * (BIGINT Minor Units), Ausgabe beider Formen.
 */
@Injectable()
export class ArticlesService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): RawDb {
    return this.databaseService.db;
  }

  async list(query: { active?: string }): Promise<ArticleShape[]> {
    const { active } = query;
    const result =
      active === undefined || active === ''
        ? await this.db.execute(
            sql`select * from articles where tenant_id = ${tenantId()} order by name asc`,
          )
        : await this.db.execute(
            sql`select * from articles where active = ${active === 'true'} and tenant_id = ${tenantId()} order by name asc`,
          );
    return (result.rows as ArticleRow[]).map(mapRow);
  }

  async get(id: string): Promise<ArticleShape> {
    const result = await this.db.execute(
      sql`select * from articles where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const first = (result.rows as ArticleRow[])[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return mapRow(first);
  }

  async create(dto: CreateArticleDto): Promise<ArticleShape> {
    const netPrice = resolveNetPrice(dto) ?? 0;
    const id = randomUUID();
    await this.db.execute(
      sql`insert into articles (id, tenant_id, name, unit, net_price, tax_rate, description, active)
        values (${id}, ${tenantId()}, ${dto.name}, ${dto.unit ?? 'Stk'}, ${netPrice},
          ${dto.tax_rate === undefined ? '19' : String(dto.tax_rate)},
          ${dto.description ?? ''}, ${dto.active ?? true})`,
    );
    return this.get(id);
  }

  async update(id: string, dto: UpdateArticleDto): Promise<ArticleShape> {
    const current = await this.get(id);
    const netPrice = resolveNetPrice(dto) ?? current.net_price;
    await this.db.execute(
      sql`update articles set name = ${dto.name ?? current.name},
        unit = ${dto.unit ?? current.unit}, net_price = ${netPrice},
        tax_rate = ${dto.tax_rate === undefined ? String(current.tax_rate) : String(dto.tax_rate)},
        description = ${dto.description ?? current.description},
        active = ${dto.active ?? current.active}
        where id = ${id} and tenant_id = ${tenantId()}`,
    );
    return this.get(id);
  }

  async remove(id: string): Promise<{ ok: true }> {
    await this.get(id);
    await this.db.execute(
      sql`delete from articles where id = ${id} and tenant_id = ${tenantId()}`,
    );
    return { ok: true };
  }
}
