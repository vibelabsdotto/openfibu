import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { tenantId } from '../common/tenant';
import type { DbExecutor } from '../common/audit';
import {
  masterdataWrite,
  masterdataHistory,
  type HistoryQuery,
} from '../common/masterdata-history';
import type { CreateBankAccountDto, UpdateBankAccountDto } from './dto';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface BankAccountShape {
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

function mapRow(r: BankAccountRow): BankAccountShape {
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
 * Die Kasse (`is_cash=true`) ist nicht loeschbar (409). Loeschen bei
 * Referenz durch Buchungen (gleiche IBAN in `bookings.foreign_iban`)
 * wird mit 409 abgelehnt.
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

  async list(): Promise<BankAccountShape[]> {
    const result = await this.db.execute(
      sql`select * from bank_accounts where tenant_id = ${tenantId()} order by name asc`,
    );
    return (result.rows as BankAccountRow[]).map(mapRow);
  }

  async get(id: string, exec: DbExecutor = this.db): Promise<BankAccountShape> {
    const result = await exec.execute(
      sql`select * from bank_accounts where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const rows = result.rows as BankAccountRow[];
    const first = rows[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return mapRow(first);
  }

  async create(dto: CreateBankAccountDto): Promise<BankAccountShape> {
    return masterdataWrite(this.databaseService, async (exec) => {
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
      const current = await this.get(id, exec);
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

  async remove(id: string): Promise<{ ok: true }> {
    return masterdataWrite(this.databaseService, async (exec) => {
      const current = await this.get(id, exec);
      if (current.is_cash) {
        throw new ConflictException({ error: 'conflict' });
      }
      if (current.iban !== '') {
        const refs = await exec.execute(
          sql`select 1 from bookings where foreign_iban = ${current.iban} and tenant_id = ${tenantId()} limit 1`,
        );
        if (refs.rows.length > 0) {
          throw new ConflictException({ error: 'conflict' });
        }
      }
      await exec.execute(
        sql`delete from bank_accounts where id = ${id} and tenant_id = ${tenantId()}`,
      );
      return { ok: true };
    });
  }
}
