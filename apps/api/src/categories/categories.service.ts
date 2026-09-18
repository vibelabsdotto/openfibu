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
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import type { DbExecutor } from '../common/audit';
import {
  masterdataWrite,
  masterdataHistory,
  type HistoryQuery,
} from '../common/masterdata-history';
import type { CreateCategoryDto, UpdateCategoryDto } from './dto';

type WorkflowRemoval = Awaited<ReturnType<typeof readWorkflowRemoval>>;

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface CategoryShape extends WorkflowRemoval {
  id: string;
  name: string;
  parent_id: string | null;
  kind: string;
  children: CategoryShape[];
}

interface CategoryRow {
  id: string;
  name: string;
  parent_id: string | null;
  kind: string | null;
}

const str = (v: string | null | undefined, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);

/** Baut aus flachen Zeilen einen Baum (`children` nested, Wurzeln zuerst). */
export function toTree(
  rows: Array<CategoryRow & WorkflowRemoval>,
): CategoryShape[] {
  const byId = new Map<string, CategoryShape>();
  for (const r of rows) {
    byId.set(String(r.id), {
      archived: r.archived,
      archived_at: r.archived_at,
      can_delete: r.can_delete,
      delete_block_reason: r.delete_block_reason,
      id: String(r.id),
      name: str(r.name),
      parent_id: r.parent_id === null ? null : String(r.parent_id),
      kind: str(r.kind, 'business'),
      children: [],
    });
  }
  const roots: CategoryShape[] = [];
  for (const node of byId.values()) {
    if (node.parent_id !== null && byId.has(node.parent_id)) {
      const parent = byId.get(node.parent_id);
      if (parent) parent.children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

/**
 * Kategorien-CRUD (CONTRACT §2/`categories`, §4 `/v1/categories`).
 * Reads liefern den Baum (`children` nested). Kinder verwaister
 * Eltern fallen auf Wurzelebene, ohne ihre gespeicherte parent_id zu ändern.
 */
@Injectable()
export class CategoriesService {
  constructor(private readonly databaseService: DatabaseService) {}

  history(id: string, query: HistoryQuery = {}) {
    return masterdataHistory(this.db, 'categories', id, query);
  }

  private get db(): RawDb {
    return this.databaseService.db;
  }

  async list(query: { archived?: string } = {}): Promise<CategoryShape[]> {
    const result = await this.db.execute(
      sql`select * from categories where tenant_id = ${tenantId()}
        and ${workflowRecordFilter('category', sql`categories.id`, query.archived === 'true')}
        order by name asc, id asc`,
    );
    return this.withRemoval(result.rows as CategoryRow[]);
  }

  /** Einzelner Teilbaum (Knoten + alle Nachfahren, `children` nested). */
  async get(id: string, exec: DbExecutor = this.db): Promise<CategoryShape> {
    const result = await exec.execute(
      sql`select * from categories where tenant_id = ${tenantId()} order by name asc`,
    );
    const tree = await this.withRemoval(result.rows as CategoryRow[], exec);
    const found = findNode(tree, id);
    if (!found) throw new NotFoundException({ error: 'not_found' });
    return found;
  }

  async create(dto: CreateCategoryDto): Promise<CategoryShape> {
    return masterdataWrite(this.databaseService, async (exec) => {
      if (dto.parent_id !== undefined && dto.parent_id !== null) {
        await this.requireExists(dto.parent_id, exec);
        await assertWorkflowRecordActive(exec, 'category', dto.parent_id);
      }
      const id = randomUUID();
      const parentId = dto.parent_id ?? null;
      const kind = dto.kind ?? 'business';
      await exec.execute(
        sql`insert into categories (id, tenant_id, name, parent_id, kind)
        values (${id}, ${tenantId()}, ${dto.name}, ${parentId}, ${kind})`,
      );
      return this.get(id, exec);
    });
  }

  async update(id: string, dto: UpdateCategoryDto): Promise<CategoryShape> {
    return masterdataWrite(this.databaseService, async (exec) => {
      await assertWorkflowRecordActive(exec, 'category', id);
      const rows = await this.requireRows(id, exec);
      const current = rows[0] as CategoryRow;
      if (dto.parent_id !== undefined && dto.parent_id !== null) {
        if (dto.parent_id === id) {
          throw new BadRequestException({ error: 'bad_request' });
        }
        await this.requireExists(dto.parent_id, exec);
        await assertWorkflowRecordActive(exec, 'category', dto.parent_id);
      }
      await exec.execute(
        sql`update categories set name = ${dto.name ?? str(current.name)},
        parent_id = ${dto.parent_id === undefined ? current.parent_id : dto.parent_id},
        kind = ${dto.kind ?? str(current.kind, 'business')}
        where id = ${id} and tenant_id = ${tenantId()}`,
      );
      return this.get(id, exec);
    });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, (exec) =>
      removeWorkflowRecord(exec, 'category', id, currentTenant().email),
    );
  }

  private async withRemoval(rows: CategoryRow[], exec: DbExecutor = this.db) {
    return toTree(
      await Promise.all(
        rows.map(async (row) => ({
          ...row,
          ...(await readWorkflowRemoval(exec, 'category', row.id)),
        })),
      ),
    );
  }

  private async requireRows(
    id: string,
    exec: DbExecutor = this.db,
  ): Promise<unknown[]> {
    const result = await exec.execute(
      sql`select * from categories where id = ${id} and tenant_id = ${tenantId()}`,
    );
    if (result.rows.length === 0) {
      throw new NotFoundException({ error: 'not_found' });
    }
    return result.rows;
  }

  private async requireExists(
    id: string,
    exec: DbExecutor = this.db,
  ): Promise<void> {
    await this.requireRows(id, exec);
  }
}

function findNode(tree: CategoryShape[], id: string): CategoryShape | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const child = findNode(node.children, id);
    if (child) return child;
  }
  return null;
}
