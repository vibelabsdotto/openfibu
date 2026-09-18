import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { isUUID } from 'class-validator';
import { DatabaseService } from '../database/database.service';
import { type DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import {
  readWorkflowRemoval,
  removeWorkflowRecord,
  workflowRecordFilter,
} from '../common/workflow-removal';
import { InvoicesService } from './invoices.service';
import { RequiredFieldsStore } from './required-fields/store';
import { inspectRequiredFields } from './required-fields/validation';
import type {
  CreateInvoiceTemplateDto,
  UpdateInvoiceTemplateDto,
  CreateTemplateDraftDto,
} from './invoice-templates.dto';

type TemplateItem = ReturnType<InvoicesService['normalizeItems']>[number] & {
  id: string;
  position: number;
  net_price_eur: string;
};
interface TemplateRow {
  id: string;
  name: string;
  contact_id: string | null;
  buyer_snapshot: Record<string, string>;
  notes: string;
  items: TemplateItem[];
  payment_terms?: unknown;
  version: number;
  idempotency_key: string;
  request_hash: string;
  created_at: Date;
  updated_at: Date;
}
function uuid(id: string) {
  if (!isUUID(id)) throw new BadRequestException({ error: 'bad_request' });
  return id.toLowerCase();
}
function pagination(query: Record<string, string | undefined>) {
  const page = Number(query.page ?? 1),
    limit = Number(query.limit ?? 50);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 1000000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new BadRequestException({ error: 'bad_request' });
  return { page, limit };
}
function shape(row: TemplateRow) {
  return {
    id: row.id,
    name: row.name,
    contact_id: row.contact_id,
    buyer_snapshot: row.buyer_snapshot,
    notes: row.notes,
    items: row.items,
    payment_terms: row.payment_terms ?? null,
    required_field_issues: inspectRequiredFields({ ...row }, 'template'),
    version: row.version,
    idempotency_key: row.idempotency_key,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
@Injectable()
export class InvoiceTemplatesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly invoices: InvoicesService,
  ) {
    this.requiredFields = new RequiredFieldsStore(database);
  }
  private readonly requiredFields: RequiredFieldsStore;
  private async load(
    id: string,
    tx: DbExecutor = this.database.db,
    lock = false,
  ) {
    const result = await tx.execute(
      sql`SELECT * FROM invoice_templates WHERE tenant_id=${tenantId()} AND id=${uuid(id)} ${lock ? sql`FOR UPDATE` : sql``}`,
    );
    const row = result.rows[0] as TemplateRow | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    return row;
  }
  async get(id: string) {
    return {
      ...shape(await this.load(id)),
      ...(await readWorkflowRemoval(this.database.db, 'invoice_template', id)),
    };
  }
  async remove(id: string, actor: string) {
    return this.database.transaction((tx) =>
      removeWorkflowRecord(tx, 'invoice_template', uuid(id), actor),
    );
  }
  async list(query: Record<string, string | undefined>) {
    const { page, limit } = pagination(query);
    const conditions = [
      sql`tenant_id=${tenantId()}`,
      workflowRecordFilter(
        'invoice_template',
        sql`invoice_templates.id`,
        query.archived === 'true',
      ),
    ];
    if (query.search)
      conditions.push(sql`name ILIKE ${'%' + query.search + '%'}`);
    if (query.contact_id)
      conditions.push(sql`contact_id=${uuid(query.contact_id)}`);
    const where = sql.join(conditions, sql` AND `);
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
      const count = await tx.execute(
        sql`SELECT count(*)::integer total FROM invoice_templates WHERE ${where}`,
      );
      const rows = await tx.execute(
        sql`SELECT * FROM invoice_templates WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      );
      return {
        data: await Promise.all(
          (rows.rows as TemplateRow[]).map(async (row) => ({
            ...shape(row),
            ...(await readWorkflowRemoval(tx, 'invoice_template', row.id)),
          })),
        ),
        total: (count.rows[0] as { total: number }).total,
        page,
        limit,
      };
    });
  }
  async create(dto: CreateInvoiceTemplateDto, actor: string) {
    const saved = await this.requiredFields.createTemplate({ ...dto }, actor);
    return this.get(String(saved.id));
  }
  async update(id: string, dto: UpdateInvoiceTemplateDto, actor: string) {
    const saved = await this.requiredFields.updateTemplate(
      id,
      { ...dto },
      actor,
    );
    return this.get(String(saved.id));
  }
  async drafts(id: string, query: Record<string, string | undefined>) {
    await this.load(id);
    const { page, limit } = pagination(query);
    const active = workflowRecordFilter(
      'invoice',
      sql`invoices.id`,
      query.archived === 'true',
    );
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
      const count = await tx.execute(
        sql`SELECT count(*)::integer total FROM invoices WHERE tenant_id=${tenantId()} AND source_template_id=${id} AND ${active}`,
      );
      const rows = await tx.execute(
        sql`SELECT id FROM invoices WHERE tenant_id=${tenantId()} AND source_template_id=${id} AND ${active} ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      );
      const data = [];
      for (const row of rows.rows as { id: string }[])
        data.push(await this.invoices.get(row.id, tx));
      return {
        data,
        total: (count.rows[0] as { total: number }).total,
        page,
        limit,
      };
    });
  }
  async createDraft(id: string, dto: CreateTemplateDraftDto, actor: string) {
    const saved = await this.requiredFields.copyTemplate(id, { ...dto }, actor);
    return this.invoices.get(String(saved.id));
  }
}
