import { Injectable, NotFoundException } from '@nestjs/common';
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
import type { CreateBankAccountDto, UpdateBankAccountDto } from './dto';

type WorkflowRemoval = Awaited<ReturnType<typeof readWorkflowRemoval>>;

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface BankAccountShape extends WorkflowRemoval {
  id: string;
  name: string;
  holder: string;
  iban: string;
  bic: string;
  bank_name: string;
  skr_account: string;
  is_cash: boolean;
}

interface BankAccountRow {
  id: string;
  name: string;
  holder: string | null;
  iban: string | null;
  bic: string | null;
  bank_name: string | null;
  skr_account: string | null;
  is_cash: boolean | null;
}

const str = (v: string | null | undefined, fallback = ''): string =>
  v === null || v === undefined ? fallback : String(v);

function mapRow(
  r: BankAccountRow,
): Omit<BankAccountShape, keyof WorkflowRemoval> {
  return {
    id: String(r.id),
    name: str(r.name),
    holder: str(r.holder),
    iban: str(r.iban),
    bic: str(r.bic),
    bank_name: str(r.bank_name),
    skr_account: str(r.skr_account),
    is_cash: r.is_cash === true,
  };
}

/**
 * Bankkonten-CRUD (CONTRACT §2/`bank_accounts`, §4 `/v1/bank-accounts`).
 * Die zentrale Workflow-Policy schützt Kasse und tatsächliche Finanzverwendung.
 * Entfernte Konten bleiben für historische Referenzen lesbar.
 */
@Injectable()
export class BankAccountsService {
  constructor(private readonly databaseService: DatabaseService) {}

  history(id: string, query: HistoryQuery = {}) {
    return masterdataHistory(this.db, 'bank_accounts', id, query);
  }

  private get db(): RawDb {
    return this.databaseService.db;
  }

  async list(query: { archived?: string } = {}): Promise<BankAccountShape[]> {
    const result = await this.db.execute(
      sql`select * from bank_accounts where tenant_id = ${tenantId()}
        and ${workflowRecordFilter('bank_account', sql`bank_accounts.id`, query.archived === 'true')}
        order by name asc, id asc`,
    );
    const rows = result.rows as BankAccountRow[];
    const removals = await readWorkflowRemovals(
      this.db,
      'bank_account',
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({
      ...mapRow(row),
      ...workflowRemovalOf(removals, row.id),
    }));
  }

  async get(id: string, exec: DbExecutor = this.db): Promise<BankAccountShape> {
    const result = await exec.execute(
      sql`select * from bank_accounts where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const rows = result.rows as BankAccountRow[];
    const first = rows[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return {
      ...mapRow(first),
      ...(await readWorkflowRemoval(exec, 'bank_account', id)),
    };
  }

  async create(dto: CreateBankAccountDto): Promise<BankAccountShape> {
    return masterdataWrite(this.databaseService, async (exec) => {
      await this.assertSkrActive(dto.skr_account, exec);
      const id = randomUUID();
      await exec.execute(
        sql`insert into bank_accounts (id, tenant_id, name, holder, iban, bic, bank_name, skr_account, is_cash)
        values (${id}, ${tenantId()}, ${dto.name}, ${dto.holder ?? ''}, ${dto.iban ?? ''},
          ${dto.bic ?? ''}, ${dto.bank_name ?? ''}, ${dto.skr_account ?? ''},
          ${dto.is_cash ?? false})`,
      );
      return this.get(id, exec);
    });
  }

  async update(
    id: string,
    dto: UpdateBankAccountDto,
  ): Promise<BankAccountShape> {
    return masterdataWrite(this.databaseService, async (exec) => {
      await assertWorkflowRecordActive(exec, 'bank_account', id);
      const current = await this.get(id, exec);
      await this.assertSkrActive(dto.skr_account, exec);
      await exec.execute(
        sql`update bank_accounts set name = ${dto.name ?? current.name},
        holder = ${dto.holder ?? current.holder},
        iban = ${dto.iban ?? current.iban},
        bic = ${dto.bic ?? current.bic},
        bank_name = ${dto.bank_name ?? current.bank_name},
        skr_account = ${dto.skr_account ?? current.skr_account},
        is_cash = ${dto.is_cash ?? current.is_cash}
        where id = ${id} and tenant_id = ${tenantId()}`,
      );
      return this.get(id, exec);
    });
  }

  async remove(id: string) {
    return masterdataWrite(this.databaseService, (exec) =>
      removeWorkflowRecord(exec, 'bank_account', id, currentTenant().email),
    );
  }

  private async assertSkrActive(number: string | undefined, exec: DbExecutor) {
    if (!number) return;
    const result = await exec.execute(
      sql`select id from chart_of_accounts where tenant_id = ${tenantId()}
        and framework = '04' and number = ${number}`,
    );
    for (const row of result.rows as Array<{ id: string }>) {
      await assertWorkflowRecordActive(exec, 'skr', row.id);
    }
  }
}
