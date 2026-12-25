import { ConflictException, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseService } from '../../database/database.service';
import { writeAudit, type DbExecutor } from '../../common/audit';
import { textArray } from '../../common/sql-arrays';
import { tenantId } from '../../common/tenant';
import {
  assertWorkflowRecordActive,
  readWorkflowRemoval,
  workflowRecordFilter,
  type WorkflowEntityKind,
} from '../../common/workflow-removal';
import { invoiceTaxMethod } from '../monthly-lifecycle';
import { withVatProfile } from '../small-business';
import {
  LegalFormsService,
  today,
} from '../../legal-forms/legal-forms.service';
import { explainingProfile } from '../../legal-forms/profile';
import { computeTotals } from '../invoice-math';
import {
  invoiceDocumentIds,
  prepareInvoiceAttachments,
  readInvoiceAttachments,
  replaceInvoiceAttachments,
  verifiedInvoiceAttachments,
  type AttachmentLink,
} from '../invoice-attachments';
import { fail, record, type InvoiceStage } from './errors';
import {
  copyTemplateToDraft,
  mergeDraftUpdate,
  prepareDraft,
  prepareTemplate,
  type CurrentInvoiceContext,
  type PreparedDraft,
  type PreparedTemplate,
  type RequiredItem,
  type DraftItem,
} from './validation';

function uuid(value: unknown, path: string, stage: InvoiceStage): string {
  if (typeof value !== 'string' || !isUUID(value)) fail(stage, path);
  return value.toLowerCase();
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const object = record(value);
  if (object)
    return (
      '{' +
      Object.entries(object)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
/** 409 for a retry whose result was deleted since; the key stays used. */
export function commandResultDeleted(id: string, subject: string) {
  return new ConflictException({
    error: 'command_result_deleted',
    id,
    archived: false,
    deleted: true,
    message: `${subject} zu diesem Schlüssel wurde gelöscht. Für eine neue Anlage einen neuen Schlüssel verwenden.`,
  });
}
/** Optimistic version check shared by invoice drafts, quotes and templates. */
export function expectedVersion(
  actual: unknown,
  requested: unknown,
  stage: InvoiceStage,
) {
  if (
    typeof requested !== 'number' ||
    !Number.isSafeInteger(requested) ||
    requested < 1
  )
    fail(stage, 'expected_version');
  if (actual !== requested)
    throw new ConflictException({
      error:
        stage === 'template'
          ? 'template_version_conflict'
          : 'draft_version_conflict',
    });
}
function templateFields(row: Record<string, unknown>): Record<string, unknown> {
  return {
    name: row.name,
    contact_id: row.contact_id,
    notes: row.notes,
    items: row.items,
    payment_terms: row.payment_terms,
  };
}

/** Operations allowed by the invoice_required_field_requests CHECK. */
export type DraftCommand = 'draft.create' | 'template.copy';

/** Complete transactional write adapter. Register centrally only after DTO/renderer/accounting integration. */
export class RequiredFieldsStore {
  constructor(
    private readonly database: Pick<DatabaseService, 'db' | 'transaction'>,
  ) {}

  private async activeCommandResult(
    tx: DbExecutor,
    kind: WorkflowEntityKind,
    id: string,
  ) {
    if ((await readWorkflowRemoval(tx, kind, id)).archived)
      throw new ConflictException({
        error: 'command_result_deleted',
        id,
        archived: true,
        deleted: true,
      });
    await assertWorkflowRecordActive(tx, kind, id);
  }

  /** The only contact snapshot reader: billing address first, then address ID. */
  async party(
    tx: DbExecutor,
    id: string,
    kind: 'customer' | 'own',
    lock = true,
  ): Promise<Record<string, unknown> | undefined> {
    const result = await tx.execute(sql`
      SELECT c.id,c.entity_type,c.display_name,c.email,c.phone,c.website,
        a.street,a.zip,a.city,a.country,co.legal_name,co.tax_id,co.tax_number,
        co.commercial_register,co.managing_director,co.registered_office,co.logo_path,co.iban,co.bic,
        p.first_name,p.last_name
      FROM contacts c
      JOIN contact_type_links l ON l.tenant_id=c.tenant_id AND l.contact_id=c.id AND l.type=${kind}
      LEFT JOIN LATERAL (SELECT * FROM contact_addresses a WHERE a.tenant_id=c.tenant_id AND a.contact_id=c.id ORDER BY CASE WHEN a.kind='billing' THEN 0 ELSE 1 END,a.id LIMIT 1) a ON true
      LEFT JOIN company_details co ON co.tenant_id=c.tenant_id AND co.contact_id=c.id
      LEFT JOIN person_details p ON p.tenant_id=c.tenant_id AND p.contact_id=c.id
      WHERE c.tenant_id=${tenantId()} AND c.id=${id} AND (${kind}<>'own' OR c.entity_type='company') AND ${workflowRecordFilter('contact', sql`c.id`)}
      ${lock ? sql`FOR SHARE OF c` : sql``}`);
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const personName = [row.first_name, row.last_name]
      .filter((v) => typeof v === 'string' && v.length)
      .join(' ');
    const snapshot: Record<string, unknown> = {
      name: row.legal_name || personName || row.display_name,
    };
    for (const key of [
      'display_name',
      'email',
      'phone',
      'website',
      'street',
      'zip',
      'city',
      'country',
      'tax_id',
      'tax_number',
      'commercial_register',
      'managing_director',
      'registered_office',
      'logo_path',
      'iban',
      'bic',
    ])
      snapshot[key] = row[key] ?? '';
    return snapshot;
  }
  async currentContext(
    tx: DbExecutor,
    contact: unknown,
    selectedSeller?: unknown,
    stage: 'template' | 'draft' = 'draft',
    lock = true,
  ): Promise<CurrentInvoiceContext> {
    const id =
      stage === 'draft' && contact == null
        ? null
        : uuid(contact, 'contact_id', stage);
    const customer = id
      ? await this.party(tx, id, 'customer', lock)
      : undefined;
    if (id && !customer) fail(stage, 'contact_id', 'unavailable');
    if (stage === 'template')
      return { customer_id: contact as string, customer };
    let seller: string;
    if (selectedSeller == null) {
      const own = await tx.execute(
        sql`SELECT c.id FROM contacts c JOIN contact_type_links l ON l.tenant_id=c.tenant_id AND l.contact_id=c.id AND l.type='own' WHERE c.tenant_id=${tenantId()} AND c.entity_type='company' AND ${workflowRecordFilter('contact', sql`c.id`)} ORDER BY c.id LIMIT 2`,
      );
      if (own.rows.length !== 1)
        return { customer_id: id ?? undefined, customer };
      seller = (own.rows[0] as { id: string }).id;
    } else seller = uuid(selectedSeller, 'seller_contact_id', stage);
    const sellerSnapshot = await this.party(tx, seller, 'own', lock);
    if (!sellerSnapshot) fail(stage, 'seller_contact_id', 'unavailable');
    const letterhead = await new LegalFormsService(
      this.database as DatabaseService,
    ).letterhead(sellerSnapshot, today(), tx);
    if (letterhead?.lines.length)
      sellerSnapshot.letterhead = letterhead.lines.join('\n');
    return {
      customer_id: contact as string,
      customer,
      seller_id: selectedSeller == null ? seller : (selectedSeller as string),
      seller: sellerSnapshot,
    };
  }
  private async articles(
    tx: DbExecutor,
    items: (RequiredItem | DraftItem)[],
    stage: InvoiceStage,
  ) {
    for (const [index, item] of items.entries())
      if (item.article_id) {
        const result = await tx.execute(
          sql`SELECT id FROM articles WHERE tenant_id=${tenantId()} AND id=${item.article_id} AND ${workflowRecordFilter('article', sql`articles.id`)}`,
        );
        if (!result.rows.length)
          fail(stage, `items.${index}.article_id`, 'unavailable');
      }
  }
  private async loadTemplate(
    id: string,
    tx: DbExecutor,
    lock = false,
  ): Promise<Record<string, unknown>> {
    const rows = await tx.execute(
      sql`SELECT id,name,contact_id,buyer_snapshot,notes,items,payment_terms,version,idempotency_key,request_hash,created_at,updated_at FROM invoice_templates WHERE tenant_id=${tenantId()} AND id=${uuid(id, 'id', 'template')} ${lock ? sql`FOR UPDATE` : sql``}`,
    );
    if (!rows.rows.length) throw new NotFoundException({ error: 'not_found' });
    return rows.rows[0] as Record<string, unknown>;
  }
  private templateShape(row: Record<string, unknown>) {
    const result = { ...row };
    delete result.request_hash;
    return result;
  }
  async getTemplate(
    id: string,
    tx: DbExecutor = this.database.db,
  ): Promise<Record<string, unknown>> {
    return {
      ...this.templateShape(await this.loadTemplate(id, tx)),
      ...(await readWorkflowRemoval(tx, 'invoice_template', id)),
    };
  }
  // The request owns identity; its creation audit preserves UUID spelling.
  async draftRequestKey(id: string, tx: DbExecutor): Promise<string | null> {
    return (
      (await this.draftRequestKeys([id], tx)).get(id.toLowerCase()) ?? null
    );
  }
  /** `draftRequestKey` for several invoices in one query, keyed by invoice id. */
  async draftRequestKeys(
    ids: readonly string[],
    tx: DbExecutor,
  ): Promise<Map<string, string>> {
    const keys = new Map<string, string>();
    if (ids.length === 0) return keys;
    const result = await tx.execute(sql`
      SELECT DISTINCT ON (r.invoice_id) r.invoice_id::text AS invoice_id, coalesce((
        SELECT a.after->>'idempotency_key' FROM audit_events a
        WHERE a.tenant_id=r.tenant_id AND a.entity='invoice' AND a.entity_id=r.invoice_id
          AND a.action='invoice.required_fields.create'
          AND lower(a.after->>'idempotency_key')=r.idempotency_key::text
        ORDER BY a.occurred_at,a.id LIMIT 1
      ),r.idempotency_key::text) AS idempotency_key
      FROM invoice_required_field_requests r
      WHERE r.tenant_id=${tenantId()} AND r.invoice_id = any(${textArray(ids)}::uuid[])
      ORDER BY r.invoice_id,r.created_at,r.id`);
    for (const row of result.rows as Array<{
      invoice_id: string;
      idempotency_key: string | null;
    }>)
      if (row.idempotency_key !== null)
        keys.set(row.invoice_id, row.idempotency_key);
    return keys;
  }
  async getDraft(
    id: string,
    tx: DbExecutor = this.database.db,
  ): Promise<Record<string, unknown>> {
    const result = await tx.execute(
      sql`SELECT * FROM invoices WHERE tenant_id=${tenantId()} AND id=${uuid(id, 'id', 'draft')}`,
    );
    if (!result.rows.length)
      throw new NotFoundException({ error: 'not_found' });
    const row = { ...(result.rows[0] as Record<string, unknown>) };
    row.idempotency_key =
      (await this.draftRequestKey(id, tx)) ?? row.idempotency_key;
    const items = await tx.execute(
      sql`SELECT * FROM invoice_items WHERE tenant_id=${tenantId()} AND invoice_id=${id} ORDER BY position,id`,
    );
    row.items = (items.rows as Record<string, unknown>[]).map((it) => ({
      ...it,
      net_price: it.net_price === null ? null : Number(it.net_price),
    }));
    for (const key of ['net_total', 'tax_total', 'gross_total'])
      if (row[key] !== null) row[key] = Number(row[key]);
    const attachments = await readInvoiceAttachments(tx, id);
    row.attachments = attachments;
    row.document_ids = attachments.map((attachment) => attachment.document_id);
    delete row.template_request_hash;
    Object.assign(row, await readWorkflowRemoval(tx, 'invoice', id));
    return row;
  }
  async createTemplate(
    input: Record<string, unknown>,
    actor: string,
  ): Promise<Record<string, unknown>> {
    const key = uuid(input.idempotency_key, 'idempotency_key', 'template'),
      hash = fingerprint(input);
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId() + ':template-create:' + key},0))`,
      );
      const prior = await tx.execute(
        sql`SELECT * FROM invoice_templates WHERE tenant_id=${tenantId()} AND idempotency_key=${key}`,
      );
      if (prior.rows.length) {
        const row = prior.rows[0] as Record<string, unknown>;
        if (row.request_hash !== hash)
          throw new ConflictException({ error: 'idempotency_conflict' });
        await this.activeCommandResult(tx, 'invoice_template', String(row.id));
        return this.getTemplate(String(row.id), tx);
      }
      // A deleted template keeps its key only in the delete audit's
      // before-image; a retry must not create a second template.
      const deleted = await tx.execute(
        sql`SELECT entity_id::text AS id FROM audit_events WHERE tenant_id=${tenantId()} AND action='invoice_template.delete' AND lower(before->>'idempotency_key')=lower(${key}) LIMIT 1`,
      );
      const deletedId = (deleted.rows[0] as { id: string } | undefined)?.id;
      if (deletedId) throw commandResultDeleted(deletedId, 'Die Vorlage');
      const context = await this.currentContext(
        tx,
        input.contact_id,
        undefined,
        'template',
      );
      const fields = prepareTemplate(input, context);
      await this.articles(tx, fields.items, 'template');
      const id = randomUUID();
      await tx.execute(
        sql`INSERT INTO invoice_templates(id,tenant_id,name,contact_id,buyer_snapshot,notes,items,payment_terms,idempotency_key,request_hash) VALUES(${id},${tenantId()},${fields.name},${fields.contact_id},${JSON.stringify(fields.buyer_snapshot)},${fields.notes},${JSON.stringify(fields.items)},${JSON.stringify(fields.payment_terms)},${key},${hash})`,
      );
      const result = await this.getTemplate(id, tx);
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
  async updateTemplate(
    id: string,
    input: Record<string, unknown>,
    actor: string,
  ): Promise<Record<string, unknown>> {
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await assertWorkflowRecordActive(tx, 'invoice_template', id);
      const before = await this.loadTemplate(id, tx, true);
      expectedVersion(before.version, input.expected_version, 'template');
      const merged = {
        ...templateFields(before),
        ...Object.fromEntries(
          Object.entries(input).filter(([, v]) => v !== undefined),
        ),
      };
      const context = await this.currentContext(
        tx,
        merged.contact_id,
        undefined,
        'template',
      );
      const fields: PreparedTemplate = prepareTemplate(merged, context);
      await this.articles(tx, fields.items, 'template');
      await tx.execute(
        sql`UPDATE invoice_templates SET name=${fields.name},contact_id=${fields.contact_id},buyer_snapshot=${JSON.stringify(fields.buyer_snapshot)},notes=${fields.notes},items=${JSON.stringify(fields.items)},payment_terms=${JSON.stringify(fields.payment_terms)},version=version+1,updated_at=now() WHERE tenant_id=${tenantId()} AND id=${id}`,
      );
      const after = await this.getTemplate(id, tx);
      await writeAudit(tx, {
        actor,
        action: 'invoice_template.update',
        entity: 'invoice_template',
        entityId: id,
        before: this.templateShape(before),
        after,
      });
      return after;
    });
  }
  /**
   * Replay check for a draft-creating command (invoice draft, quote draft,
   * template copy). The hash covers the complete input, so the same key with
   * other content or another document type is an idempotency_conflict.
   */
  async commandRequest(
    tx: DbExecutor,
    input: Record<string, unknown>,
    operation: DraftCommand,
  ) {
    const key = uuid(input.idempotency_key, 'idempotency_key', 'draft'),
      hash = fingerprint(input);
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId() + ':required-fields-draft:' + key},0))`,
    );
    const prior = await tx.execute(
      sql`SELECT invoice_id,deleted_invoice_id,request_hash,operation FROM invoice_required_field_requests WHERE tenant_id=${tenantId()} AND idempotency_key=${key}`,
    );
    const found = prior.rows[0] as
      | {
          invoice_id: string | null;
          deleted_invoice_id: string | null;
          request_hash: string;
          operation: string;
        }
      | undefined;
    if (found && (found.request_hash !== hash || found.operation !== operation))
      throw new ConflictException({ error: 'idempotency_conflict' });
    // The draft of this key was deleted; the key stays used (no second draft).
    if (found?.deleted_invoice_id)
      throw commandResultDeleted(found.deleted_invoice_id, 'Der Entwurf');
    if (found?.invoice_id)
      await this.activeCommandResult(tx, 'invoice', found.invoice_id);
    return {
      key: input.idempotency_key as string,
      hash,
      existing: found?.invoice_id,
    };
  }
  /** Records the request identity of a newly created draft in the same transaction. */
  async recordCommand(
    tx: DbExecutor,
    request: { key: string; hash: string },
    operation: DraftCommand,
    invoiceId: string,
  ) {
    await tx.execute(
      sql`INSERT INTO invoice_required_field_requests(id,tenant_id,idempotency_key,operation,request_hash,invoice_id) VALUES(${randomUUID()},${tenantId()},${request.key},${operation},${request.hash},${invoiceId})`,
    );
  }
  private async saveItems(tx: DbExecutor, id: string, items: DraftItem[]) {
    for (const [position, item] of items.entries())
      await tx.execute(
        sql`INSERT INTO invoice_items(id,tenant_id,invoice_id,position,article_id,description,name,discount,quantity,unit,net_price,tax_rate,tax_exemption_reason,service_period_start,service_period_end) VALUES(${randomUUID()},${tenantId()},${id},${position + 1},${item.article_id},${item.description},${item.name ?? null},${item.discount ? JSON.stringify(item.discount) : null},${item.quantity},${item.unit},${item.net_price},${item.tax_rate},${item.tax_exemption_reason ?? null},${item.service_period_start ?? null},${item.service_period_end ?? null})`,
      );
  }
  /** New drafts start with the VAT status and method of the company profile;
   * without a profile, and in stored drafts, nothing changes. */
  async withProfile(tx: DbExecutor, fields: PreparedDraft) {
    const profiles = await new LegalFormsService(
      this.database as DatabaseService,
    ).profiles(tx);
    return withVatProfile(
      fields,
      explainingProfile(profiles, fields.issue_date ?? today()),
    );
  }
  private async insertDraft(
    tx: DbExecutor,
    fields: PreparedDraft,
    request: { key: string; hash: string },
    actor: string,
    source?: { id: string; month: string },
    attachments: AttachmentLink[] = [],
  ): Promise<Record<string, unknown>> {
    fields = await this.withProfile(tx, fields);
    if (fields.seller_contact_id)
      fields.seller_snapshot = {
        ...fields.seller_snapshot,
        tax_method: invoiceTaxMethod(fields.seller_snapshot),
      };
    await this.articles(tx, fields.items, 'draft');
    const id = randomUUID();
    // New invoices default to ZUGFeRD; the DB default ('xrechnung') only
    // remains for rows written before this explicit value.
    await tx.execute(
      sql`INSERT INTO invoices(id,tenant_id,document_type,number,status,invoice_format,seller_snapshot,buyer_snapshot,contact_id,seller_contact_id,issue_date,due_date,delivery_date,service_period_start,service_period_end,valid_until,notes,payment_terms,document_settings,recipient,net_total,tax_total,gross_total,source_template_id,template_month,idempotency_key,template_request_hash) VALUES(${id},${tenantId()},'invoice',${'DRAFT-' + id},'draft','zugferd',${JSON.stringify(fields.seller_snapshot)},${JSON.stringify(fields.buyer_snapshot)},${fields.contact_id},${fields.seller_contact_id},${fields.issue_date},${fields.due_date},${fields.delivery_date ?? null},${fields.service_period_start ?? null},${fields.service_period_end ?? null},${fields.valid_until},${fields.notes},${fields.payment_terms ? JSON.stringify(fields.payment_terms) : null},${fields.document_settings ? JSON.stringify(fields.document_settings) : null},${fields.recipient ? JSON.stringify(fields.recipient) : null},${fields.net_total},${fields.tax_total},${fields.gross_total},${source?.id ?? null},${source?.month ?? null},${source ? request.key : null},${source ? request.hash : null})`,
    );
    await this.saveItems(tx, id, fields.items);
    await replaceInvoiceAttachments(tx, id, attachments);
    await this.recordCommand(
      tx,
      request,
      source ? 'template.copy' : 'draft.create',
      id,
    );
    const result = await this.getDraft(id, tx);
    // UUID columns canonicalize case; retain the original key in the atomic audit.
    result.idempotency_key = request.key;
    await writeAudit(tx, {
      actor,
      action: 'invoice.required_fields.create',
      entity: 'invoice',
      entityId: id,
      after: result,
    });
    return result;
  }
  async createDraft(
    input: Record<string, unknown>,
    actor: string,
  ): Promise<Record<string, unknown>> {
    if (input.document_type !== undefined && input.document_type !== 'invoice')
      fail('draft', 'document_type', 'unsupported');
    const ids = invoiceDocumentIds(input.document_ids);
    // Preserve historical request hashes for omission; explicit [] is the same default.
    input = { ...input };
    if (!ids.length) delete input.document_ids;
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      const request = await this.commandRequest(tx, input, 'draft.create');
      if (request.existing) return this.getDraft(request.existing, tx);
      const context = await this.currentContext(
        tx,
        input.contact_id,
        input.seller_contact_id,
      );
      const attachments = await prepareInvoiceAttachments(tx, ids);
      return this.insertDraft(
        tx,
        prepareDraft(input, context),
        request,
        actor,
        undefined,
        attachments,
      );
    });
  }
  /** Read-only preparation, without write locks, request identities or audit. */
  async previewDraft(input: Record<string, unknown>): Promise<PreparedDraft> {
    for (const key of ['idempotency_key', 'expected_version'])
      if (input[key] !== undefined) fail('draft', key, 'forbidden');
    if (input.document_type !== undefined && input.document_type !== 'invoice')
      fail('draft', 'document_type', 'unsupported');
    const previous =
      input.invoice_id === undefined
        ? undefined
        : await this.getDraft(uuid(input.invoice_id, 'invoice_id', 'draft'));
    if (
      previous &&
      (previous.status !== 'draft' || previous.document_type !== 'invoice')
    )
      throw new ConflictException({ error: 'invoice_locked' });
    const context = await this.currentContext(
      this.database.db,
      input.contact_id === undefined ? previous?.contact_id : input.contact_id,
      input.seller_contact_id === undefined
        ? (previous?.seller_contact_id ?? undefined)
        : input.seller_contact_id,
      'draft',
      false,
    );
    // Match PUT: ordinary draft edits refresh current party data and logo.
    // mergeDraftUpdate retains the draft's accounting tax method in both paths.
    const fields = previous
      ? mergeDraftUpdate(previous, input, context)
      : await this.withProfile(this.database.db, prepareDraft(input, context));
    await this.articles(this.database.db, fields.items, 'draft');
    await prepareInvoiceAttachments(
      this.database.db,
      invoiceDocumentIds(
        input.document_ids === undefined
          ? previous?.document_ids
          : input.document_ids,
      ),
      false,
    );
    return fields;
  }
  async copyTemplate(
    id: string,
    input: Record<string, unknown>,
    actor: string,
  ): Promise<Record<string, unknown>> {
    id = uuid(id, 'id', 'template');
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      const request = await this.commandRequest(
        tx,
        { ...input, source_template_id: id },
        'template.copy',
      );
      await assertWorkflowRecordActive(tx, 'invoice_template', id);
      if (request.existing) return this.getDraft(request.existing, tx);
      const template = await this.loadTemplate(id, tx, true);
      expectedVersion(template.version, input.expected_version, 'template');
      const context = await this.currentContext(
        tx,
        template.contact_id,
        input.seller_contact_id,
      );
      let fields = copyTemplateToDraft(
        templateFields(template),
        input,
        context,
      );
      const profiles = await new LegalFormsService(
        this.database as DatabaseService,
      ).profiles(tx);
      // A template from the time of the regular tax carries no VAT any more.
      if (
        explainingProfile(profiles, fields.issue_date ?? today())
          ?.vat_status === 'small_business'
      ) {
        const items = fields.items.map((item) => ({ ...item, tax_rate: '0' }));
        fields = {
          ...fields,
          items,
          ...computeTotals(items, fields.document_settings?.discount),
        };
      }
      return this.insertDraft(tx, fields, request, actor, {
        id,
        month: input.month as string,
      });
    });
  }
  async updateDraft(
    id: string,
    input: Record<string, unknown>,
    actor: string,
  ): Promise<Record<string, unknown>> {
    id = uuid(id, 'id', 'draft');
    return this.database.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await assertWorkflowRecordActive(tx, 'invoice', id);
      const locked = await tx.execute(
        sql`SELECT id,status,document_type,draft_version FROM invoices WHERE tenant_id=${tenantId()} AND id=${id} FOR UPDATE`,
      );
      const header = locked.rows[0] as Record<string, unknown> | undefined;
      if (!header) throw new NotFoundException({ error: 'not_found' });
      if (header.status !== 'draft' || header.document_type !== 'invoice')
        throw new ConflictException({ error: 'invoice_locked' });
      expectedVersion(header.draft_version, input.expected_version, 'draft');
      const before = await this.getDraft(id, tx);
      const contact =
        input.contact_id === undefined ? before.contact_id : input.contact_id;
      const seller =
        input.seller_contact_id === undefined
          ? (before.seller_contact_id ?? undefined)
          : input.seller_contact_id;
      const context = await this.currentContext(tx, contact, seller);
      const fields = mergeDraftUpdate(before, input, context);
      if (fields.seller_contact_id)
        fields.seller_snapshot = {
          ...fields.seller_snapshot,
          tax_method: invoiceTaxMethod(fields.seller_snapshot),
        };
      await this.articles(tx, fields.items, 'draft');
      const attachments =
        input.document_ids === undefined
          ? undefined
          : await prepareInvoiceAttachments(
              tx,
              invoiceDocumentIds(input.document_ids),
            );
      if (attachments === undefined) await verifiedInvoiceAttachments(tx, id);
      await tx.execute(
        sql`UPDATE invoices SET contact_id=${fields.contact_id},seller_contact_id=${fields.seller_contact_id},seller_snapshot=${JSON.stringify(fields.seller_snapshot)},buyer_snapshot=${JSON.stringify(fields.buyer_snapshot)},notes=${fields.notes},issue_date=${fields.issue_date},due_date=${fields.due_date},delivery_date=${fields.delivery_date ?? null},service_period_start=${fields.service_period_start ?? null},service_period_end=${fields.service_period_end ?? null},valid_until=${fields.valid_until},payment_terms=${fields.payment_terms ? JSON.stringify(fields.payment_terms) : null},document_settings=${fields.document_settings ? JSON.stringify(fields.document_settings) : null},recipient=${fields.recipient ? JSON.stringify(fields.recipient) : null},net_total=${fields.net_total},tax_total=${fields.tax_total},gross_total=${fields.gross_total},draft_version=draft_version+1,updated_at=now() WHERE tenant_id=${tenantId()} AND id=${id}`,
      );
      await tx.execute(
        sql`DELETE FROM invoice_items WHERE tenant_id=${tenantId()} AND invoice_id=${id}`,
      );
      await this.saveItems(tx, id, fields.items);
      if (attachments !== undefined)
        await replaceInvoiceAttachments(tx, id, attachments);
      const after = await this.getDraft(id, tx);
      await writeAudit(tx, {
        actor,
        action: 'invoice.required_fields.update',
        entity: 'invoice',
        entityId: id,
        before,
        after,
      });
      return after;
    });
  }
}
