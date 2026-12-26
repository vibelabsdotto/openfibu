import {
  BadRequestException,
  PayloadTooLargeException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { isISO8601 } from 'class-validator';
import {
  deleteDocumentOriginal,
  putDocumentOriginal,
  readDocumentOriginal,
} from './document-storage';
import { addBookingEvidence } from '../common/booking-evidence';
import {
  documentDeleteReasonsSql,
  type DocumentDeleteBlockReason,
} from './document-deletion';
import {
  assertWorkflowRecordActive,
  deleteWorkflowRecord,
  workflowRecordFilter,
  type WorkflowDeleteResult,
} from '../common/workflow-removal';
import {
  bankDocumentExecutor,
  BANK_SOURCE_MAX_BYTES,
  validateBankSourceContent,
  type BankDocumentTransaction,
  type BankSourceDocument,
  type StageBankSourceInput,
} from './bank-source';
export type {
  BankDocumentTransaction,
  BankSourceDocument,
  StageBankSourceInput,
  BankSourceFormat,
} from './bank-source';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import { type DbExecutor, writeAudit } from '../common/audit';
import { documentDuplicates, type DuplicateIssue } from '../common/duplicates';
import type { CreateDocumentDto, UpdateDocumentDto } from './dto';
import { analyzeUpload } from './invoice-format';
import { extractPdfInvoiceXml, validateInvoiceXml } from './invoice-validation';
import {
  assertInvoiceAttachmentAllowed,
  assertQuota,
  downloadMediaType,
  sha256Hex,
} from './upload-rules';
import { formatNumber } from '../number-ranges/number-ranges.service';
import { toEur, toMinor } from '../money';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface DocumentLink {
  type: 'booking' | 'invoice';
  booking_type?: string;
  id: string;
  number: string;
  date: string;
  label: string;
}

export interface DocumentShape {
  id: string;
  kind: 'document' | 'bank_source' | 'invoice_attachment';
  number: string | null;
  date: string | null;
  filename: string;
  path: string;
  info: string;
  /** Gegenpartei laut Beleg (Lieferant oder Kunde), '' wenn nicht erfasst. */
  counterparty: string;
  /** Bruttobetrag laut Beleg in Minor-Units (SCALE=4), in `currency`. */
  total_amount: number | null;
  /** Derselbe Betrag als Dezimalstring mit 2 Stellen (Konvention `amount_eur`). */
  total_amount_eur: string | null;
  /** ISO 4217, z. B. EUR. */
  currency: string | null;
  /** Dateigröße in Bytes (Migration 0012, Quota-Basis). */
  bytes: number;
  /** Erkanntes Format (Migration 0012, P1-05) oder null. */
  original_format: string | null;
  /** SHA-256 über die Originalbytes (Migration 0012, P1-05) oder null. */
  content_sha256: string | null;
  /** Extrahierte BT-Grundfelder (XRechnung/CII) oder null. */
  extracted: unknown;
  links: DocumentLink[];
  /** Detail, upload and update: documents that may be the same event. */
  duplicates?: DuplicateIssue[];
  archived: boolean;
  archived_at: string | null;
  can_delete: boolean;
  delete_block_reason: DocumentDeleteBlockReason | null;
  created_at: string;
  updated_at: string;
}

interface DocumentRow {
  id: string;
  kind: 'document' | 'bank_source' | 'invoice_attachment';
  number: string | null;
  date: Date | string | null;
  filename: string | null;
  path: string | null;
  info: string | null;
  counterparty?: string | null;
  total_amount?: string | number | bigint | null;
  currency?: string | null;
  bytes: string | number | bigint | null;
  original_format: string | null;
  extracted_json: unknown;
  content_sha256: string | null;
  links?: DocumentLink[];
  delete_block_reason?: DocumentDeleteBlockReason | null;
  archived?: boolean;
  archived_at?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const str = (v: unknown, fallback = ''): string => {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (
    typeof v === 'number' ||
    typeof v === 'boolean' ||
    typeof v === 'bigint'
  ) {
    return String(v);
  }
  return fallback;
};
const isoDate = (v: Date | string): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
const iso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : String(v);

const documentColumns = sql`id, kind, number, date, filename, path, info,
  counterparty, total_amount, currency, bytes,
  original_format, extracted_json, content_sha256, created_at, updated_at`;

export const MAX_COUNTERPARTY_LENGTH = 200;

interface StructuredFields {
  counterparty: string;
  total_amount: number | null;
  currency: string | null;
}

/**
 * Optional structured receipt fields (Migration 0067). Omitted fields keep
 * the current value; '' or null clears. Only explicit input counts: nothing
 * is derived from `info`, the filename or the original.
 */
export function structuredDocumentFields(
  dto: {
    counterparty?: unknown;
    total_amount_eur?: unknown;
    currency?: unknown;
  },
  current: StructuredFields = {
    counterparty: '',
    total_amount: null,
    currency: null,
  },
): StructuredFields {
  let counterparty = current.counterparty;
  if (dto.counterparty !== undefined) {
    if (typeof dto.counterparty !== 'string')
      throw new BadRequestException({ error: 'document_counterparty_invalid' });
    counterparty = dto.counterparty.replace(/\s+/g, ' ').trim();
    if (
      counterparty.length > MAX_COUNTERPARTY_LENGTH ||
      [...counterparty].some((c) => c.charCodeAt(0) < 32)
    )
      throw new BadRequestException({
        error: 'document_counterparty_invalid',
        message: `Gegenpartei: höchstens ${MAX_COUNTERPARTY_LENGTH} Zeichen.`,
      });
  }
  let total = current.total_amount;
  const amount = dto.total_amount_eur;
  if (amount !== undefined) {
    if (amount === null || (typeof amount === 'string' && !amount.trim()))
      total = null;
    else if (typeof amount !== 'string' && typeof amount !== 'number')
      throw new BadRequestException({ error: 'document_amount_invalid' });
    else
      try {
        total = toMinor(amount);
      } catch {
        throw new BadRequestException({
          error: 'document_amount_invalid',
          message: 'Betrag bitte als Dezimalzahl angeben, z. B. 1.234,56.',
        });
      }
  }
  let currency = current.currency;
  if (dto.currency !== undefined) {
    if (dto.currency === null || dto.currency === '') currency = null;
    else if (
      typeof dto.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(dto.currency.trim().toUpperCase())
    )
      throw new BadRequestException({
        error: 'document_currency_invalid',
        message: 'Währung bitte als ISO-Code angeben, z. B. EUR.',
      });
    else currency = dto.currency.trim().toUpperCase();
  }
  if (total !== null && currency === null)
    throw new BadRequestException({
      error: 'document_currency_required',
      message: 'Zum Betrag fehlt die Währung.',
    });
  return { counterparty, total_amount: total, currency };
}

function mapRow(r: DocumentRow): DocumentShape {
  // Retain historical evidence in storage, but omit retired scan metadata from the API.
  const extracted = r.extracted_json;
  const publicExtracted =
    extracted && typeof extracted === 'object' && !Array.isArray(extracted)
      ? Object.fromEntries(
          Object.entries(extracted).filter(([key]) => key !== 'scan'),
        )
      : (extracted ?? null);
  return {
    id: String(r.id),
    kind: r.kind ?? 'document',
    number: r.number === null ? null : str(r.number),
    date: r.date === null ? null : isoDate(r.date),
    filename: str(r.filename),
    path: str(r.path),
    info: str(r.info),
    counterparty: str(r.counterparty),
    total_amount:
      r.total_amount === null || r.total_amount === undefined
        ? null
        : Number(r.total_amount),
    total_amount_eur:
      r.total_amount === null || r.total_amount === undefined
        ? null
        : toEur(BigInt(r.total_amount)),
    currency: r.currency ?? null,
    bytes: r.bytes === null || r.bytes === undefined ? 0 : Number(r.bytes),
    original_format: r.original_format ?? null,
    content_sha256: r.content_sha256 ?? null,
    extracted: publicExtracted,
    links: r.links ?? [],
    archived: r.archived === true,
    archived_at: r.archived_at ?? null,
    can_delete: r.archived !== true && r.delete_block_reason === null,
    delete_block_reason:
      r.delete_block_reason === undefined
        ? 'document_referenced'
        : r.delete_block_reason,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

function changesStructuredFields(dto: UpdateDocumentDto): boolean {
  return (
    dto.counterparty !== undefined ||
    dto.total_amount_eur !== undefined ||
    dto.currency !== undefined
  );
}

/**
 * Belege-CRUD (CONTRACT §2/`documents`, §4 `/v1/documents`).
 * Uploads landen unter `/data/uploads` (Serve mit Auth via
 * `GET :id/file`). Fehlt `number`, wird sie atomar aus dem
 * Nummernkreis `receipt` vergeben (Transaktion + Row-Lock).
 * Fehlt der Kreis für das Belegjahr, wird der jüngste Jahreskreis mit
 * gleichem Präfix fortgeführt. Gibt es gar keinen receipt-Kreis:
 * BELEG-<Belegdatum>-<vollständige Dokument-ID>.
 * Manuelle Nummern bleiben uebersteuerbar.
 */
@Injectable()
export class DocumentsService {
  constructor(private readonly databaseService: DatabaseService) {}

  private get db(): RawDb {
    return this.databaseService.db;
  }

  /** Bank originals are immutable evidence, never routed through invoice validators. */
  async stageBankSource(
    client: BankDocumentTransaction,
    input: StageBankSourceInput,
  ): Promise<BankSourceDocument> {
    this.assertBankSourceOwner();
    const tx = bankDocumentExecutor(client);
    if (
      !Buffer.isBuffer(input.bytes) ||
      input.bytes.length < 1 ||
      input.bytes.length > BANK_SOURCE_MAX_BYTES ||
      !['camt', 'mt940', 'vivid'].includes(input.format) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(input.date) ||
      !Number.isFinite(Date.parse(input.date + 'T00:00:00Z')) ||
      new Date(input.date + 'T00:00:00Z').toISOString().slice(0, 10) !==
        input.date
    )
      throw new UnprocessableEntityException({ error: 'bank_source_invalid' });
    // Copy before yielding so caller mutation cannot change validation/storage input.
    const bytes = Buffer.from(input.bytes);
    const { format, date } = input;
    const id = randomUUID();
    const filename = `${id}.${{ camt: 'xml', mt940: 'mt940', vivid: 'json' }[format]}`;
    const hash = sha256Hex(bytes);

    const mediaType = await validateBankSourceContent(bytes, format);
    const locked = await tx.execute(
      sql`select id from tenants where id=${tenantId()} for update`,
    );
    if (!locked.rows.length)
      throw new NotFoundException({ error: 'not_found' });
    const used = await tx.execute(
      sql`select coalesce(sum(bytes),0) as total from documents where tenant_id=${tenantId()}`,
    );
    assertQuota(
      Number((used.rows[0] as { total: unknown }).total),
      bytes.length,
    );
    const path = await putDocumentOriginal(bytes).catch(() => {
      throw new ConflictException({ error: 'bank_source_storage_failed' });
    });
    // Opaque bank-only identity does not consume or mutate invoice/receipt ranges.
    const extracted = {
      media_type: mediaType,
      validation: {
        status: 'valid',
        validator: 'bank-source-envelope/1',
        source_sha256: hash,
      },
    };
    await tx.execute(sql`insert into documents(id,tenant_id,number,date,filename,path,info,kind,bytes,original_format,extracted_json,content_sha256)
      values(${id},${tenantId()},${'BANK-' + id},${date},${filename},${path},'Bankoriginal','bank_source',${bytes.length},${format},${JSON.stringify(extracted)}::jsonb,${hash})`);
    await writeAudit(tx, {
      actor: currentTenant().email,
      action: 'create',
      entity: 'document',
      entityId: id,
      after: {
        id,
        kind: 'bank_source',
        format,
        bytes: bytes.length,
        content_sha256: hash,
      },
    });
    return {
      document_id: id,
      path,
      sha256: hash,
      bytes: bytes.length,
      format,
      media_type: mediaType,
    };
  }

  /** The bank document is the one that was staged. Its content was checked when
   * it was uploaded and is checked again on download. */
  async verifyBankSourceOriginal(
    client: BankDocumentTransaction,
    documentId: string,
    expectedSha256: string,
  ): Promise<BankSourceDocument> {
    this.assertBankSourceOwner();
    const tx = bankDocumentExecutor(client);
    const result = await tx.execute(
      sql`select id,path,kind,bytes,original_format,extracted_json,content_sha256 from documents where id=${documentId} and tenant_id=${tenantId()} for share`,
    );
    const row = result.rows[0] as
      | (DocumentRow & {
          kind: string;
          extracted_json: {
            media_type?: string;
          };
        })
      | undefined;
    if (!row) throw new NotFoundException({ error: 'not_found' });
    if (
      row.kind !== 'bank_source' ||
      !['camt', 'mt940', 'vivid'].includes(row.original_format ?? '') ||
      !/^[a-f0-9]{64}$/.test(expectedSha256) ||
      row.content_sha256 !== expectedSha256 ||
      !Number.isSafeInteger(Number(row.bytes)) ||
      Number(row.bytes) < 1 ||
      Number(row.bytes) > BANK_SOURCE_MAX_BYTES
    )
      throw new ConflictException({ error: 'document_integrity_failed' });

    if (!row.path)
      throw new ConflictException({ error: 'document_original_missing' });
    if (!row.extracted_json?.media_type)
      throw new ConflictException({ error: 'document_integrity_failed' });
    return {
      document_id: row.id,
      path: row.path,
      sha256: expectedSha256,
      bytes: Number(row.bytes),
      format: row.original_format as BankSourceDocument['format'],
      media_type: row.extracted_json
        .media_type as BankSourceDocument['media_type'],
    };
  }

  async attachBankSourceEvidence(
    client: BankDocumentTransaction,
    bookingId: string,
    documentId: string,
    expectedSha256: string,
  ): Promise<void> {
    this.assertBankSourceOwner();
    const tx = bankDocumentExecutor(client);
    await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
    const booking =
      await tx.execute(sql`select b.id from bookings b join bank_transactions t on t.tenant_id=b.tenant_id and t.booking_id=b.id
      join bank_sources s on s.tenant_id=t.tenant_id and s.id=t.source_id
      where b.tenant_id=${tenantId()} and b.id=${bookingId} and b.type='bank' and b.status='draft' and s.document_id=${documentId} and s.sha256=${expectedSha256} for update of b`);
    if (!booking.rows.length)
      throw new NotFoundException({ error: 'not_found' });
    await this.verifyBankSourceOriginal(tx, documentId, expectedSha256);
    await addBookingEvidence(tx, bookingId, tenantId(), {
      kind: 'original',
      document_id: documentId,
    });
  }

  private assertBankSourceOwner(): void {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
  }

  private async readDocuments(
    id?: string,
    kind?: 'invoice_attachment',
    exec: RawDb = this.db,
    archived = false,
  ): Promise<DocumentShape[]> {
    // Resolve request identity before any catalog or tenant-data access.
    const tenant = tenantId();
    // Batch direct relationships in one snapshot, without parent/hash inference.
    const result = await exec.execute(sql`
      with selected_documents as (
        select * from documents
        where tenant_id = ${tenant} ${id === undefined ? sql`and ${workflowRecordFilter('document', sql`documents.id`, archived)}` : sql``} ${id !== undefined ? sql`and id = ${id}` : kind === 'invoice_attachment' ? sql`and kind='invoice_attachment'` : sql`and kind<>'invoice_attachment'`}
      ), linked_targets as (
        select d.id as document_id, 'booking' as type, b.type as booking_type, b.id,
          coalesce(b.document_number, '') as number, to_char(b.booking_date, 'YYYY-MM-DD') as date,
          left(coalesce(nullif(btrim(b.notes), ''),
            case when b.type = 'bank' then 'Umsatz' else 'Buchung' end), 120) as label
        from selected_documents d
        join booking_documents bd on bd.document_id = d.id and bd.tenant_id = d.tenant_id
        join bookings b on b.id = bd.booking_id and b.tenant_id = bd.tenant_id
        union all
        select d.id as document_id, 'invoice' as type, null::text as booking_type, i.id,
          coalesce(i.number, '') as number, coalesce(to_char(i.issue_date, 'YYYY-MM-DD'), '') as date,
          left(concat_ws(' · ',
            case when i.document_type = 'quote' then 'Angebot' else 'Rechnung' end,
            coalesce(nullif(btrim(i.buyer_snapshot->>'name'), ''),
              nullif(btrim(i.buyer_snapshot->>'display_name'), ''), nullif(i.number, ''))), 120) as label
        from selected_documents d
        join invoice_attachments ia on ia.document_id = d.id and ia.tenant_id = d.tenant_id
        join invoices i on i.id = ia.invoice_id and i.tenant_id = ia.tenant_id
      ), document_links as (
        select document_id, jsonb_agg(jsonb_build_object(
          'type', type, 'id', id, 'number', number, 'date', date, 'label', label
        ) || case when type='booking' then jsonb_build_object('booking_type',booking_type) else '{}'::jsonb end order by date desc, type, id) as links
        from linked_targets group by document_id
      ), delete_reasons as (
        -- Advisory metadata only, one set-based evaluation for all rows.
        -- DELETE repeats the same checks under write locks.
        ${documentDeleteReasonsSql(tenant, sql`select id from selected_documents`)}
      )
      select d.*, coalesce(l.links, '[]'::jsonb) as links, dr.reason as delete_block_reason,
        va_workflow_is_removed(d.tenant_id,'document',d.id) as archived,
        (select wr.archived_at from workflow_removals wr where wr.tenant_id=d.tenant_id and wr.entity_kind='document' and wr.entity_id=d.id and wr.restored_at is null) as archived_at
      from selected_documents d left join document_links l on l.document_id = d.id
        left join delete_reasons dr on dr.id = d.id
      order by d.date desc, d.created_at desc`);
    return (result.rows as DocumentRow[]).map(mapRow);
  }

  async list(
    kind?: 'invoice_attachment',
    archived = false,
  ): Promise<DocumentShape[]> {
    return this.readDocuments(undefined, kind, this.db, archived);
  }

  async get(id: string): Promise<DocumentShape> {
    const [first] = await this.readDocuments(id);
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return this.withDuplicates(this.db, first);
  }

  private async withDuplicates(
    tx: DbExecutor,
    document: DocumentShape,
  ): Promise<DocumentShape> {
    return document.kind === 'document'
      ? {
          ...document,
          duplicates: await documentDuplicates(tx, tenantId(), document.id),
        }
      : document;
  }

  /** Dateipfad fuer den authed Download (`GET :id/file`). */
  async filePath(id: string): Promise<{
    path: string;
    filename: string;
    bytes: Buffer;
    media_type: string;
  }> {
    const doc = await this.get(id);
    if (doc.path === '') throw new NotFoundException({ error: 'not_found' });

    const bytes = await readDocumentOriginal(doc.path).catch(() => {
      throw new ConflictException({ error: 'document_original_missing' });
    });
    if (
      !doc.content_sha256 ||
      sha256Hex(bytes) !== doc.content_sha256 ||
      bytes.length !== doc.bytes
    ) {
      throw new ConflictException({ error: 'document_integrity_failed' });
    }
    if (doc.kind === 'bank_source') {
      const mediaType = await validateBankSourceContent(
        bytes,
        doc.original_format as BankSourceDocument['format'],
      );
      if (
        (doc.extracted as { media_type?: string } | null)?.media_type !==
        mediaType
      )
        throw new ConflictException({ error: 'document_integrity_failed' });
      return {
        path: doc.path,
        filename: doc.filename || doc.number || doc.id,
        bytes,
        media_type: mediaType,
      };
    }
    return {
      path: doc.path,
      filename: doc.filename || doc.number || doc.id,
      bytes,
      media_type: downloadMediaType(bytes),
    };
  }

  /** Non-receipt original: no number, date, invoice-validation claim or automatic retry. */
  async uploadInvoiceAttachment(file: {
    originalname: string;
    buffer: Buffer;
  }): Promise<DocumentShape> {
    if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length)
      throw new BadRequestException({ error: 'file_required' });
    if (file.buffer.length > 10 * 1024 * 1024)
      throw new PayloadTooLargeException({ error: 'payload_too_large' });
    if (
      !file.originalname ||
      file.originalname.length > 255 ||
      [...file.originalname].some(
        (c) =>
          c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || '/\\"'.includes(c),
      )
    )
      throw new BadRequestException({ error: 'invalid_filename' });
    const bytes = Buffer.from(file.buffer);
    const media = assertInvoiceAttachmentAllowed(bytes, file.originalname);
    const hash = sha256Hex(bytes);
    const id = randomUUID();
    await this.databaseService.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT id FROM tenants WHERE id=${tenantId()} FOR UPDATE`,
      );
      const used = await tx.execute(
        sql`SELECT coalesce(sum(bytes),0) total FROM documents WHERE tenant_id=${tenantId()}`,
      );
      assertQuota(
        Number((used.rows[0] as { total: string }).total),
        bytes.length,
      );
      const path = await putDocumentOriginal(bytes);
      // Preserve bytes if commit outcome is uncertain: a final binding may already exist.
      await tx.execute(sql`INSERT INTO documents(id,tenant_id,kind,number,date,filename,path,info,bytes,original_format,content_sha256,extracted_json)
        VALUES(${id},${tenantId()},'invoice_attachment',NULL,NULL,${file.originalname},${path},'',${bytes.length},${media.format},${hash},${JSON.stringify({ media_type: media.mime })}::jsonb)`);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'create',
        entity: 'document',
        entityId: id,
        after: {
          id,
          kind: 'invoice_attachment',
          number: null,
          date: null,
          filename: file.originalname,
          bytes: bytes.length,
          content_sha256: hash,
        },
      });
    });
    return this.get(id);
  }

  async create(
    dto: CreateDocumentDto,
    file?:
      | { filename: string; path: string; bytes?: number }
      | { filename: string; buffer: Buffer },
    meta?: {
      original_format?: string | null;
      extracted_json?: unknown;
      content_sha256?: string | null;
    },
  ): Promise<DocumentShape> {
    if (typeof dto.date !== 'string' || !isISO8601(dto.date, { strict: true }))
      throw new BadRequestException({ error: 'bad_request' });
    const fields = structuredDocumentFields(dto);
    // Snapshot request bytes before yielding. Legacy callers retain ownership
    // of already stored originals; rollback only removes this request's put.
    const bytes = file
      ? 'buffer' in file
        ? Buffer.from(file.buffer)
        : await readDocumentOriginal(file.path)
      : null;
    const incomingBytes = bytes?.length ?? 0;
    if (incomingBytes > 10 * 1024 * 1024)
      throw new PayloadTooLargeException({ error: 'payload_too_large' });
    const hash = bytes ? sha256Hex(bytes) : null;
    const inspection =
      file && bytes
        ? await this.inspectFile(
            { filename: file.filename, path: 'path' in file ? file.path : '' },
            bytes,
          )
        : null;
    const id = randomUUID();
    let newPath: string | undefined;
    let commitAttempted = false;

    void meta; // Client/caller claims are never validator or hash evidence.
    try {
      return await this.databaseService.transaction(async (tx) => {
        // Same lock order as number-range administration and journal writers.
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        await tx.execute(
          sql`select id from tenants where id = ${tenantId()} for update`,
        );
        if (file) {
          const used = await tx.execute(
            sql`select coalesce(sum(bytes), 0) as total from documents where tenant_id = ${tenantId()}`,
          );
          assertQuota(
            Number((used.rows as Array<{ total: unknown }>)[0]?.total ?? 0),
            incomingBytes,
          );
        }
        const number =
          dto.number ?? (await this.allocateReceiptNumber(tx, dto.date, id));
        const duplicate = await tx.execute(
          sql`select id from documents where tenant_id = ${tenantId()} and number = ${number}`,
        );
        if (duplicate.rows.length)
          throw new ConflictException({ error: 'document_number_conflict' });
        // No durable file exists before validation, quota and number checks.
        if (file && 'buffer' in file && bytes) {
          newPath = await putDocumentOriginal(bytes).catch(() => {
            throw new ConflictException({
              error: 'document_storage_failed',
              document_id: id,
              message:
                'Originalspeicher nicht erreichbar. Speicherzustand vor einem erneuten Upload prüfen.',
            });
          });
        }
        const path = newPath ?? (file && 'path' in file ? file.path : '');
        const extractedJson = inspection
          ? JSON.stringify(inspection.extracted)
          : null;
        const inserted =
          await tx.execute(sql`insert into documents (id, tenant_id, number, date, filename, path, info,
          counterparty, total_amount, currency,
          bytes, original_format, extracted_json, content_sha256)
          values (${id}, ${tenantId()}, ${number}, ${dto.date}, ${file?.filename ?? ''},
            ${path}, ${dto.info ?? ''}, ${fields.counterparty}, ${fields.total_amount}, ${fields.currency},
            ${incomingBytes},
            ${inspection?.format ?? null}, ${extractedJson}::jsonb, ${hash}) returning ${documentColumns}`);
        const created = mapRow(inserted.rows[0] as DocumentRow);
        await writeAudit(tx, {
          actor: currentTenant().email,
          action: 'create',
          entity: 'document',
          entityId: id,
          after: created,
        });
        const [stored] = await this.readDocuments(id, undefined, tx);
        const result = await this.withDuplicates(tx, stored);
        commitAttempted = true;
        return result;
      });
    } catch (error) {
      if (newPath) await this.rollbackUpload(id, newPath, commitAttempted);
      throw error;
    }
  }

  private async rollbackUpload(
    id: string,
    path: string,
    commitAttempted: boolean,
  ): Promise<void> {
    const remove = async () => {
      try {
        await deleteDocumentOriginal(path);
      } catch {
        throw new ConflictException({
          error: 'document_upload_cleanup_failed',
          document_id: id,
          message:
            'Beleg nicht angelegt; das neue Original konnte nicht entfernt werden. Originalspeicher prüfen, nicht automatisch erneut hochladen.',
        });
      }
    };
    if (!commitAttempted) return remove();
    // A lost COMMIT acknowledgement must never delete a recorded original.
    // The same tenant lock fences the original transaction before readback.
    const unknown = () =>
      new ConflictException({
        error: 'document_upload_outcome_unknown',
        document_id: id,
        message:
          'Speicherergebnis unklar. Beleg über seine ID zurücklesen und Original prüfen, nicht automatisch erneut hochladen.',
      });
    await this.databaseService
      .transaction(async (tx) => {
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        const recorded = await tx.execute(
          sql`select id from documents where tenant_id=${tenantId()} and (id=${id} or path=${path})`,
        );
        if (recorded.rows.length) throw unknown();
        await remove();
      })
      .catch((error: unknown) => {
        if (error instanceof ConflictException) throw error;
        throw unknown();
      });
  }

  private async inspectFile(
    file: { path: string; filename: string },
    bytes: Buffer,
  ) {
    const hints = await analyzeUpload(file, bytes);
    if (hints.sha256 !== sha256Hex(bytes))
      throw new ConflictException({ error: 'document_integrity_failed' });

    let validation: unknown = hints.validation;
    let embedded: Awaited<ReturnType<typeof extractPdfInvoiceXml>> = {};
    let format = hints.original_format;
    if (hints.sniffed === 'xml') validation = await validateInvoiceXml(bytes);
    if (hints.sniffed === 'pdf') {
      embedded = await extractPdfInvoiceXml(file.path, bytes);
      if (embedded.embedded_xml) {
        format = 'pdf-with-invoice-xml';
        validation = await validateInvoiceXml(
          Buffer.from(embedded.embedded_xml.base64, 'base64'),
        );
      }
    }
    return {
      format,
      extracted: {
        fields: hints.extracted,
        validation,
        xml_error: hints.xml_error,
        ...embedded,
      },
    };
  }

  async update(id: string, dto: UpdateDocumentDto): Promise<DocumentShape> {
    return this.databaseService.transaction(async (tx) => {
      await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
      await assertWorkflowRecordActive(tx, 'document', id);
      const found = await tx.execute(
        sql`select ${documentColumns} from documents where id = ${id} and tenant_id = ${tenantId()} for update`,
      );
      if (!found.rows[0]) throw new NotFoundException({ error: 'not_found' });
      const current = mapRow(found.rows[0] as DocumentRow);
      if (
        (dto.number !== undefined && dto.number !== current.number) ||
        (dto.date !== undefined && dto.date !== current.date)
      ) {
        throw new ConflictException({ error: 'document_locked' });
      }
      if (current.kind === 'bank_source' && changesStructuredFields(dto))
        throw new ConflictException({ error: 'document_bank_source' });
      const fields = structuredDocumentFields(dto, current);
      const result =
        await tx.execute(sql`update documents set info = ${dto.info ?? current.info},
          counterparty = ${fields.counterparty}, total_amount = ${fields.total_amount},
          currency = ${fields.currency}, updated_at = now()
        where id = ${id} and tenant_id = ${tenantId()} returning ${documentColumns}`);
      const updated = mapRow(result.rows[0] as DocumentRow);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'update',
        entity: 'document',
        entityId: id,
        before: current,
        after: updated,
      });
      return this.withDuplicates(
        tx,
        (await this.readDocuments(id, undefined, tx))[0],
      );
    });
  }

  /**
   * Physische Löschung eines unbenutzten gewöhnlichen Belegs samt
   * Originaldatei. Der Storage-Aufruf läuft nach dem Commit; die verwaiste
   * Datei bleibt andernfalls unbedenklich im Storage liegen.
   */
  async delete(id: string): Promise<WorkflowDeleteResult> {
    const result = await this.databaseService.transaction((tx) =>
      deleteWorkflowRecord(tx, 'document', id, currentTenant().email),
    );
    if (result.path) await deleteDocumentOriginal(result.path);
    return result;
  }

  private async allocateReceiptNumber(
    tx: RawDb,
    documentDate: string,
    documentId: string,
  ): Promise<string> {
    const documentYear = Number(documentDate.slice(0, 4));
    const locked = await tx.execute(
      sql`select * from number_ranges where kind = 'receipt' and tenant_id = ${tenantId()} and ${workflowRecordFilter('number_range', sql`number_ranges.id`)} and (year = ${documentYear} or year is null) order by year desc nulls last, id for update`,
    );
    const rows = locked.rows as Record<string, unknown>[];
    const exact = rows.filter(
      (row) => row.year !== null && Number(row.year) === documentYear,
    );
    const eligible = exact.length ? exact : rows;
    if (eligible.length > 1)
      throw this.receiptConfigurationError(
        'ambiguous_number_range',
        documentYear,
        'Mehrere Belegnummernkreise passen. Bitte nur einen Kreis für dieses Jahr behalten.',
      );
    // No range for this year: continue the latest year-bound range with the
    // same prefix and letter, like invoices do at the turn of the year.
    const current =
      eligible[0] ?? (await this.continueReceiptRange(tx, documentYear));
    // No receipt range at all: date plus the full document identity stays
    // traceable and unique, even after deletion. Existing fallbacks stay.
    if (!current) return `BELEG-${documentDate.slice(0, 10)}-${documentId}`;
    const seq = Number(current.current ?? 0) + 1;
    if (!Number.isSafeInteger(seq) || seq < 1 || seq > 2147483647)
      throw this.receiptConfigurationError(
        'invalid_number_range',
        documentYear,
        'Der Belegnummernkreis ist ausgeschöpft oder ungültig. Bitte die nächste Nummer prüfen.',
      );
    await tx.execute(
      sql`update number_ranges set current = ${seq} where id = ${String(current.id)} and tenant_id = ${tenantId()}`,
    );
    return formatNumber(
      {
        prefix: str(current.prefix),
        letter: str(current.letter),
        year: documentYear,
      },
      seq,
    );
  }

  /**
   * Legt den Belegnummernkreis für ein neues Belegjahr an, wenn es schon
   * einen jahresgebundenen Kreis gibt. Präfix und Buchstabe kommen aus dem
   * jüngsten Kreis; der Zähler beginnt bei 0. Vergebene Nummern und
   * Ersatznummern bleiben unverändert. Ohne Vorlage: null.
   */
  private async continueReceiptRange(
    tx: RawDb,
    documentYear: number,
  ): Promise<Record<string, unknown> | null> {
    const latest = await tx.execute(
      sql`select * from number_ranges where kind = 'receipt' and tenant_id = ${tenantId()} and ${workflowRecordFilter('number_range', sql`number_ranges.id`)} and year is not null order by year desc, id for update`,
    );
    const templates = latest.rows as Record<string, unknown>[];
    if (!templates.length) return null;
    const newestYear = Number(templates[0].year);
    if (templates.filter((row) => Number(row.year) === newestYear).length > 1)
      throw this.receiptConfigurationError(
        'ambiguous_number_range',
        documentYear,
        `Für ${newestYear} gibt es mehrere Belegnummernkreise, deshalb ist unklar, welcher fortgeführt wird. Bitte nur einen Kreis behalten.`,
      );
    const prefix = str(templates[0].prefix),
      letter = str(templates[0].letter);
    // The unique key (tenant, kind, year, letter, prefix) also covers archived
    // ranges. A conflict is either a concurrent upload's new range (reuse it)
    // or an archived range of that year (409, never a raw 500).
    const created = await tx.execute(
      sql`insert into number_ranges (id, tenant_id, kind, prefix, letter, year, current)
        values (${randomUUID()}, ${tenantId()}, 'receipt', ${prefix}, ${letter}, ${documentYear}, 0)
        on conflict do nothing
        returning *`,
    );
    const row = created.rows[0] as Record<string, unknown> | undefined;
    if (row) return row;
    const existing = await tx.execute(
      sql`select * from number_ranges where tenant_id = ${tenantId()} and kind = 'receipt' and year = ${documentYear}
        and letter is not distinct from ${letter} and prefix is not distinct from ${prefix}
        and ${workflowRecordFilter('number_range', sql`number_ranges.id`)} for update`,
    );
    const active = existing.rows[0] as Record<string, unknown> | undefined;
    if (active) return active;
    throw this.receiptConfigurationError(
      'number_range_conflict',
      documentYear,
      `Es gibt einen archivierten Belegnummernkreis für ${documentYear} mit demselben Buchstaben und Präfix. Lege unter Einstellungen einen Belegnummernkreis für ${documentYear} mit anderem Präfix an.`,
    );
  }

  private receiptConfigurationError(
    error: string,
    year: number,
    action: string,
  ): ConflictException {
    return new ConflictException({
      error,
      kind: 'receipt',
      tenant_id: tenantId(),
      year,
      message: `Belegnummer für ${year}: ${action}`,
    });
  }
}
