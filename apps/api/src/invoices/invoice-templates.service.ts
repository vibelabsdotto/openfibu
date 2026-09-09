import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { DatabaseService } from '../database/database.service';
import { writeAudit, type DbExecutor } from '../common/audit';
import { tenantId } from '../common/tenant';
import { toEur } from '../money';
import { InvoicesService, assertSnapshots } from './invoices.service';
import { computeTotals } from './invoice-math';
import type {
  CreateInvoiceTemplateDto,
  UpdateInvoiceTemplateDto,
  CreateTemplateDraftDto,
  TemplateFieldsDto,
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
  version: number;
  idempotency_key: string;
  request_hash: string;
  created_at: Date;
  updated_at: Date;
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
const fingerprint = (value: unknown) =>
  createHash('sha256').update(canonical(value)).digest('hex');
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
  ) {}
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
    return shape(await this.load(id));
  }
  async list(query: Record<string, string | undefined>) {
    const { page, limit } = pagination(query);
    const conditions = [sql`tenant_id=${tenantId()}`];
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
        data: (rows.rows as TemplateRow[]).map(shape),
        total: (count.rows[0] as { total: number }).total,
        page,
        limit,
      };
    });
  }
  private async fields(
    dto: TemplateFieldsDto,
    tx: DbExecutor,
    previous?: TemplateRow,
  ) {
    if (
      Object.entries(dto).some(
        ([key, value]) => value === null && key !== 'contact_id',
      )
    )
      throw new BadRequestException({ error: 'bad_request' });
    const name = dto.name ?? previous?.name;
    if (typeof name !== 'string' || !name.trim() || name.length > 200)
      throw new BadRequestException({ error: 'invalid_template_name' });
    const contact_id =
      dto.contact_id === undefined
        ? (previous?.contact_id ?? null)
        : dto.contact_id;
    if (contact_id) await this.invoices.contactSnapshot(uuid(contact_id), tx);
    const buyer_snapshot =
      dto.buyer_snapshot ??
      previous?.buyer_snapshot ??
      (contact_id ? await this.invoices.contactSnapshot(contact_id, tx) : {});
    assertSnapshots({}, buyer_snapshot);
    const notes = dto.notes ?? previous?.notes ?? '';
    if (typeof notes !== 'string' || notes.length > 10000)
      throw new BadRequestException({ error: 'bad_request' });
    const items =
      dto.items === undefined && previous
        ? previous.items
        : this.invoices.normalizeItems(dto.items ?? []).map((it, index) => ({
            ...it,
            id: randomUUID(),
            position: index + 1,
            net_price_eur: toEur(it.net_price),
          }));
    for (const it of items)
      if (it.article_id) {
        const found = await tx.execute(
          sql`SELECT id FROM articles WHERE id=${uuid(it.article_id)} AND tenant_id=${tenantId()}`,
        );
        if (!found.rows.length)
          throw new NotFoundException({ error: 'not_found' });
      }
    // Validate aggregate monetary bounds now, while incomplete party data remains allowed.
    computeTotals(items);
    return { name, contact_id, buyer_snapshot, notes, items };
  }
  async create(dto: CreateInvoiceTemplateDto, actor: string) {
    const key = uuid(dto.idempotency_key),
      hash = fingerprint(dto);
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId() + ':template-create:' + key},0))`,
      );
      const found = (
        await tx.execute(
          sql`SELECT * FROM invoice_templates WHERE tenant_id=${tenantId()} AND idempotency_key=${key}`,
        )
      ).rows[0] as TemplateRow | undefined;
      if (found) {
        if (found.request_hash !== hash)
          throw new ConflictException({ error: 'idempotency_conflict' });
        return shape(found);
      }
      const fields = await this.fields(dto, tx),
        id = randomUUID();
      const rows = await tx.execute(
        sql`INSERT INTO invoice_templates(id,tenant_id,name,contact_id,buyer_snapshot,notes,items,idempotency_key,request_hash) VALUES(${id},${tenantId()},${fields.name},${fields.contact_id},${JSON.stringify(fields.buyer_snapshot)},${fields.notes},${JSON.stringify(fields.items)},${key},${hash}) RETURNING *`,
      );
      const result = shape(rows.rows[0] as TemplateRow);
      await writeAudit(tx, {
        actor,
        action: 'invoice_template.create',
        entity: 'invoice_template',
        entityId: id,
        after: result,
      });
      return result;
    });
  }
  async update(id: string, dto: UpdateInvoiceTemplateDto, actor: string) {
    return this.database.transaction(async (tx) => {
      const previous = await this.load(id, tx, true);
      if (previous.version !== dto.expected_version)
        throw new ConflictException({ error: 'template_version_conflict' });
      const fields = await this.fields(dto, tx, previous);
      const rows = await tx.execute(
        sql`UPDATE invoice_templates SET name=${fields.name},contact_id=${fields.contact_id},buyer_snapshot=${JSON.stringify(fields.buyer_snapshot)},notes=${fields.notes},items=${JSON.stringify(fields.items)},version=version+1,updated_at=now() WHERE id=${id} AND tenant_id=${tenantId()} AND version=${dto.expected_version} RETURNING *`,
      );
      const result = shape(rows.rows[0] as TemplateRow);
      await writeAudit(tx, {
        actor,
        action: 'invoice_template.update',
        entity: 'invoice_template',
        entityId: id,
        before: shape(previous),
        after: result,
      });
      return result;
    });
  }
  async drafts(id: string, query: Record<string, string | undefined>) {
    await this.load(id);
    const { page, limit } = pagination(query);
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
      const count = await tx.execute(
        sql`SELECT count(*)::integer total FROM invoices WHERE tenant_id=${tenantId()} AND source_template_id=${id}`,
      );
      const rows = await tx.execute(
        sql`SELECT id FROM invoices WHERE tenant_id=${tenantId()} AND source_template_id=${id} ORDER BY created_at DESC,id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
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
    id = uuid(id);
    const key = uuid(dto.idempotency_key),
      hash = fingerprint({ ...dto, source_template_id: id });
    for (const date of [dto.issue_date, dto.delivery_date, dto.due_date]) {
      if (
        typeof date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date ||
        date < '0001-01-01'
      )
        throw new BadRequestException({ error: 'invalid_date' });
    }
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(dto.month) || dto.month < '0001-01')
      throw new BadRequestException({ error: 'invalid_month' });
    return this.database.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId() + ':template-draft:' + key},0))`,
      );
      const found = (
        await tx.execute(
          sql`SELECT id,template_request_hash FROM invoices WHERE tenant_id=${tenantId()} AND idempotency_key=${key}`,
        )
      ).rows[0] as { id: string; template_request_hash: string } | undefined;
      if (found) {
        if (found.template_request_hash !== hash)
          throw new ConflictException({ error: 'idempotency_conflict' });
        return this.invoices.get(found.id, tx);
      }
      const template = await this.load(id, tx, true);
      if (template.version !== dto.expected_version)
        throw new ConflictException({ error: 'template_version_conflict' });
      const own = await tx.execute(
        sql`SELECT c.id FROM contacts c JOIN contact_type_links l ON l.contact_id=c.id AND l.tenant_id=c.tenant_id AND l.type='own' WHERE c.tenant_id=${tenantId()} AND c.id=${uuid(dto.seller_contact_id)} AND c.entity_type='company'`,
      );
      if (!own.rows.length) throw new NotFoundException({ error: 'not_found' });
      const seller = await this.invoices.contactSnapshot(
        dto.seller_contact_id,
        tx,
      );
      const month =
        [
          'Januar',
          'Februar',
          'März',
          'April',
          'Mai',
          'Juni',
          'Juli',
          'August',
          'September',
          'Oktober',
          'November',
          'Dezember',
        ][Number(dto.month.slice(5)) - 1] +
        ' ' +
        dto.month.slice(0, 4);
      const replace = (text: string) => text.replaceAll('[MONAT JAHR]', month);
      const items = template.items.map((it) => ({
        ...it,
        description: replace(it.description),
      }));
      const totals = computeTotals(items),
        invoiceId = randomUUID();
      await tx.execute(
        sql`INSERT INTO invoices(id,tenant_id,document_type,number,status,seller_snapshot,buyer_snapshot,contact_id,issue_date,delivery_date,due_date,notes,net_total,tax_total,gross_total,source_template_id,template_month,idempotency_key,template_request_hash) VALUES(${invoiceId},${tenantId()},'invoice',${'DRAFT-' + invoiceId},'draft',${JSON.stringify(seller)},${JSON.stringify(template.buyer_snapshot)},${template.contact_id},${dto.issue_date},${dto.delivery_date},${dto.due_date},${replace(template.notes)},${totals.net_total},${totals.tax_total},${totals.gross_total},${id},${dto.month},${key},${hash})`,
      );
      await this.invoices.insertItems(invoiceId, items, tx);
      const result = await this.invoices.get(invoiceId, tx);
      await writeAudit(tx, {
        actor,
        action: 'invoice_template.draft',
        entity: 'invoice',
        entityId: invoiceId,
        after: {
          template_id: id,
          template_version: template.version,
          invoice: result,
        },
      });
      return result;
    });
  }
}
