import {
  BadRequestException,
  ConflictException,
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
import type { DbExecutor } from '../common/audit';
import {
  masterdataWrite,
  masterdataHistory,
  type HistoryQuery,
} from '../common/masterdata-history';
import { SKR_FRAMEWORKS, type CreateSkrDto, type UpdateSkrDto } from './dto';

type WorkflowRemoval = Awaited<ReturnType<typeof readWorkflowRemoval>>;

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface SkrShape extends WorkflowRemoval {
  id: string;
  framework: string;
  number: string;
  name: string;
  is_default: boolean;
  show_in_menu: boolean;
  created_at: string;
  updated_at: string;
}

interface SkrRow {
  id: string;
  framework: string;
  number: string;
  name: string;
  is_default: boolean | null;
  show_in_menu: boolean | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const str = (v: string | null | undefined, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);
const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : String(v);

function mapRow(r: SkrRow): Omit<SkrShape, keyof WorkflowRemoval> {
  return {
    id: String(r.id),
    framework: str(r.framework),
    number: str(r.number),
    name: str(r.name),
    is_default: r.is_default === true,
    show_in_menu: r.show_in_menu !== false,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

function assertFramework(framework: string): void {
  if (!(SKR_FRAMEWORKS as readonly string[]).includes(framework)) {
    throw new BadRequestException({ error: 'bad_request' });
  }
}

/**
 * SKR-Konten-CRUD (CONTRACT §2/`chart_of_accounts`, §4 `/v1/skr`).
 * Nur SKR04 wird angeboten; jedes andere Framework -> 400. UNIQUE(framework,
 * number) -> 409. Änderungen an Name, Nummer und Rahmen eines Standardkontos
 * benötigen `is_default:false` im selben Update. Die zentrale Workflow-Policy
 * prüft das Entfernen aus der aktiven Kontenauswahl.
 */
@Injectable()
export class SkrService {
  constructor(private readonly databaseService: DatabaseService) {}

  history(id: string, query: HistoryQuery = {}) {
    return masterdataHistory(this.db, 'chart_of_accounts', id, query);
  }

  private get db(): RawDb {
    return this.databaseService.db;
  }

  async list(query: {
    framework?: string;
    archived?: string;
  }): Promise<SkrShape[]> {
    const framework = (query.framework ?? '').trim();
    if (framework) assertFramework(framework);
    const result =
      framework === ''
        ? await this.db.execute(
            sql`select * from chart_of_accounts where tenant_id = ${tenantId()}
              and ${workflowRecordFilter('skr', sql`chart_of_accounts.id`, query.archived === 'true')}
              order by framework asc, number asc`,
          )
        : await this.db.execute(
            sql`select * from chart_of_accounts where framework = ${framework} and tenant_id = ${tenantId()}
              and ${workflowRecordFilter('skr', sql`chart_of_accounts.id`, query.archived === 'true')}
              order by number asc`,
          );
    const rows = result.rows as SkrRow[];
    const removals = await readWorkflowRemovals(
      this.db,
      'skr',
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({
      ...mapRow(row),
      ...workflowRemovalOf(removals, row.id),
    }));
  }

  async get(id: string, exec: DbExecutor = this.db): Promise<SkrShape> {
    const result = await exec.execute(
      sql`select * from chart_of_accounts where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const first = (result.rows as SkrRow[])[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return {
      ...mapRow(first),
      ...(await readWorkflowRemoval(exec, 'skr', id)),
    };
  }

  async create(dto: CreateSkrDto): Promise<SkrShape> {
    return masterdataWrite(this.databaseService, async (exec) => {
      assertFramework(dto.framework);
      const dup = await exec.execute(
        sql`select 1 from chart_of_accounts where framework = ${dto.framework} and number = ${dto.number} and tenant_id = ${tenantId()} limit 1`,
      );
      if (dup.rows.length > 0) {
        throw new ConflictException({ error: 'conflict' });
      }
      const id = randomUUID();
      await exec.execute(
        sql`insert into chart_of_accounts (id, tenant_id, framework, number, name, is_default, show_in_menu)
        values (${id}, ${tenantId()}, ${dto.framework}, ${dto.number}, ${dto.name},
          ${dto.is_default ?? false}, ${dto.show_in_menu ?? true})`,
      );
      return this.get(id, exec);
    });
  }

  async update(id: string, dto: UpdateSkrDto): Promise<SkrShape> {
    return masterdataWrite(this.databaseService, async (exec) => {
      await assertWorkflowRecordActive(exec, 'skr', id);
      const current = await this.get(id, exec);
      if (dto.framework !== undefined) assertFramework(dto.framework);
      const nextFramework = dto.framework ?? current.framework;
      const nextNumber = dto.number ?? current.number;
      const uncheckingDefault = current.is_default && dto.is_default === false;
      const touchesProtected =
        nextFramework !== current.framework ||
        nextNumber !== current.number ||
        (dto.name !== undefined && dto.name !== current.name);
      if (current.is_default && touchesProtected && !uncheckingDefault) {
        throw new ConflictException({ error: 'conflict' });
      }
      if (
        nextFramework !== current.framework ||
        nextNumber !== current.number
      ) {
        const dup = await exec.execute(
          sql`select 1 from chart_of_accounts where framework = ${nextFramework} and number = ${nextNumber} and id <> ${id} and tenant_id = ${tenantId()} limit 1`,
        );
        if (dup.rows.length > 0) {
          throw new ConflictException({ error: 'conflict' });
        }
      }
      await exec.execute(
        sql`update chart_of_accounts set framework = ${nextFramework},
        number = ${nextNumber}, name = ${dto.name ?? current.name},
        is_default = ${dto.is_default ?? current.is_default},
        show_in_menu = ${dto.show_in_menu ?? current.show_in_menu},
        updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`,
      );
      return this.get(id, exec);
    });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, (exec) =>
      removeWorkflowRecord(exec, 'skr', id, currentTenant().email),
    );
  }
}
