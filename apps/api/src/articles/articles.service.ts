import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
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
import { toEur, toMinor } from '../money';
import type { DbExecutor } from '../common/audit';
import { masterdataWrite } from '../common/masterdata-history';
import {
  assertKeyNotDeleted,
  idempotencyKeyUsed,
} from '../contacts/idempotency-key';
import type { CreateArticleDto, UpdateArticleDto } from './dto';

type WorkflowRemoval = Awaited<ReturnType<typeof readWorkflowRemoval>>;

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface ArticleShape extends WorkflowRemoval {
  id: string;
  name: string;
  unit: string;
  net_price: number;
  net_price_eur: string;
  tax_rate: number;
  description: string;
  active: boolean;
  /** Hash of the stored values; PUT takes it back as expected_version. */
  version: string;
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

type ArticleValues = Pick<
  ArticleShape,
  'name' | 'unit' | 'net_price' | 'tax_rate' | 'description' | 'active'
>;
const valuesKey = (v: ArticleValues) =>
  JSON.stringify([
    v.name,
    v.unit,
    v.net_price,
    Math.round(Number(v.tax_rate) * 100),
    v.description,
    v.active,
  ]);

function mapRow(r: ArticleRow): Omit<ArticleShape, keyof WorkflowRemoval> {
  const minor =
    typeof r.net_price === 'string' ? Number(r.net_price) : (r.net_price ?? 0);
  const values: ArticleValues = {
    name: str(r.name),
    unit: str(r.unit, 'Stk'),
    net_price: Math.trunc(Number(minor)),
    tax_rate: num(r.tax_rate, 19),
    description: str(r.description),
    active: r.active !== false,
  };
  return {
    id: String(r.id),
    ...values,
    net_price_eur: toEur(values.net_price),
    version: createHash('sha256')
      .update(valuesKey(values))
      .digest('hex')
      .slice(0, 32),
  };
}

/** The values a create (no current) or update would store. */
function targetValues(
  dto: CreateArticleDto | UpdateArticleDto,
  current?: ArticleValues,
): ArticleValues {
  return {
    name: dto.name ?? current?.name ?? '',
    unit: dto.unit ?? current?.unit ?? 'Stk',
    net_price: resolveNetPrice(dto) ?? current?.net_price ?? 0,
    tax_rate: Number(dto.tax_rate ?? current?.tax_rate ?? 19),
    description: dto.description ?? current?.description ?? '',
    active: dto.active ?? current?.active ?? true,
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

  async list(query: {
    active?: string;
    archived?: string;
  }): Promise<ArticleShape[]> {
    const { active } = query;
    const result =
      active === undefined || active === ''
        ? await this.db.execute(
            sql`select * from articles where tenant_id = ${tenantId()}
              and ${workflowRecordFilter('article', sql`articles.id`, query.archived === 'true')}
              order by name asc, id asc`,
          )
        : await this.db.execute(
            sql`select * from articles where active = ${active === 'true'} and tenant_id = ${tenantId()}
              and ${workflowRecordFilter('article', sql`articles.id`, query.archived === 'true')}
              order by name asc, id asc`,
          );
    const rows = result.rows as ArticleRow[];
    const removals = await readWorkflowRemovals(
      this.db,
      'article',
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({
      ...mapRow(row),
      ...workflowRemovalOf(removals, row.id),
    }));
  }

  async get(id: string, exec: DbExecutor = this.db): Promise<ArticleShape> {
    const result = await exec.execute(
      sql`select * from articles where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const first = (result.rows as ArticleRow[])[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return {
      ...mapRow(first),
      ...(await readWorkflowRemoval(exec, 'article', id)),
    };
  }

  async create(
    dto: CreateArticleDto,
  ): Promise<ArticleShape & { replayed: boolean }> {
    const netPrice = resolveNetPrice(dto) ?? 0;
    const id = randomUUID();
    return masterdataWrite(this.databaseService, async (exec) => {
      // Same contract as contacts: checked under the tenant lock.
      if (dto.idempotency_key) {
        const prior = await exec.execute(
          sql`select id from articles where tenant_id = ${tenantId()} and idempotency_key = ${dto.idempotency_key}`,
        );
        const priorId = (prior.rows as { id: string }[])[0]?.id;
        // A permanently deleted article keeps its key only in the audit trail.
        if (!priorId)
          await assertKeyNotDeleted(exec, 'article', dto.idempotency_key);
        if (priorId) {
          const saved = await this.get(priorId, exec);
          // Removed since: same rule as contacts.
          if (saved.archived) throw idempotencyKeyUsed('article', priorId);
          if (valuesKey(targetValues(dto)) !== valuesKey(saved))
            throw new ConflictException({
              error: 'idempotency_conflict',
              id: priorId,
              message:
                'Mit diesem Schlüssel wurde schon ein Produkt mit anderen Angaben angelegt.',
            });
          return { ...saved, replayed: true };
        }
      }
      await exec.execute(
        sql`insert into articles (id, tenant_id, name, unit, net_price, tax_rate, description, active, idempotency_key)
        values (${id}, ${tenantId()}, ${dto.name}, ${dto.unit ?? 'Stk'}, ${netPrice},
          ${dto.tax_rate === undefined ? '19' : String(dto.tax_rate)},
          ${dto.description ?? ''}, ${dto.active ?? true}, ${dto.idempotency_key ?? null})`,
      );
      return { ...(await this.get(id, exec)), replayed: false };
    });
  }

  async update(
    id: string,
    dto: UpdateArticleDto,
  ): Promise<ArticleShape & { replayed: boolean }> {
    return masterdataWrite(this.databaseService, async (exec) => {
      await assertWorkflowRecordActive(exec, 'article', id);
      const current = await this.get(id, exec);
      if (
        dto.expected_version !== undefined &&
        dto.expected_version !== current.version
      ) {
        // The stored values already are the requested ones: a retry.
        if (valuesKey(targetValues(dto, current)) === valuesKey(current))
          return { ...current, replayed: true };
        throw new ConflictException({
          error: 'stale_record',
          version: current.version,
          message:
            'Das Produkt wurde inzwischen geändert. Lade es neu und speichere dann erneut.',
        });
      }
      const netPrice = resolveNetPrice(dto) ?? current.net_price;
      await exec.execute(
        sql`update articles set name = ${dto.name ?? current.name},
        unit = ${dto.unit ?? current.unit}, net_price = ${netPrice},
        tax_rate = ${dto.tax_rate === undefined ? String(current.tax_rate) : String(dto.tax_rate)},
        description = ${dto.description ?? current.description},
        active = ${dto.active ?? current.active}
        where id = ${id} and tenant_id = ${tenantId()}`,
      );
      return { ...(await this.get(id, exec)), replayed: false };
    });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, (exec) =>
      removeWorkflowRecord(exec, 'article', id, currentTenant().email),
    );
  }
}
