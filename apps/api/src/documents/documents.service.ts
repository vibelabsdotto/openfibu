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
import { putDocumentOriginal, readDocumentOriginal } from './document-storage';
import { addBookingEvidence } from '../common/booking-evidence';
import {
  documentDeleteBlockSql,
  documentDeleteDatabaseBlock,
  type DocumentDeleteBlockReason,
} from './document-deletion';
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
import { writeAudit } from '../common/audit';
import type { CreateDocumentDto, UpdateDocumentDto } from './dto';
import { analyzeUpload } from './invoice-format';
import { extractPdfInvoiceXml, validateInvoiceXml } from './invoice-validation';
import { assertQuota, assertUploadAllowed, sha256Hex } from './upload-rules';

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
  /** Dateigröße in Bytes (Migration 0012, Quota-Basis). */
  bytes: number;
  /** Erkanntes Format (Migration 0012, P1-05) oder null. */
  original_format: string | null;
  /** SHA-256 über die Originalbytes (Migration 0012, P1-05) oder null. */
  content_sha256: string | null;
  /** Extrahierte BT-Grundfelder (XRechnung/CII) oder null. */
  extracted: unknown;
  links: DocumentLink[];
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
  bytes: string | number | bigint | null;
  original_format: string | null;
  extracted_json: unknown;
  content_sha256: string | null;
  links?: DocumentLink[];
  delete_block_reason?: DocumentDeleteBlockReason | null;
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

const documentColumns = sql`id, kind, number, date, filename, path, info, bytes,
  original_format, extracted_json, content_sha256, created_at, updated_at`;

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
    bytes: r.bytes === null || r.bytes === undefined ? 0 : Number(r.bytes),
    original_format: r.original_format ?? null,
    content_sha256: r.content_sha256 ?? null,
    extracted: publicExtracted,
    links: r.links ?? [],
    can_delete: r.delete_block_reason === null,
    delete_block_reason:
      r.delete_block_reason === undefined
        ? 'document_referenced'
        : r.delete_block_reason,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

function formatReceiptNumber(
  range: { prefix: string; letter: string; year: number | null },
  seq: number,
  now = new Date(),
): string {
  const fullYear = range.year ?? now.getFullYear();
  const yy = String(fullYear % 100).padStart(2, '0');
  return `${yy}${range.letter}${range.prefix}${String(seq).padStart(3, '0')}`;
}

/**
 * Belege-CRUD (CONTRACT §2/`documents`, §4 `/v1/documents`).
 * Uploads landen unter `/data/uploads` (Serve mit Auth via
 * `GET :id/file`). Fehlt `number`, wird sie atomar aus dem
 * Nummernkreis `receipt` vergeben (Transaktion + Row-Lock);
 * manuelle Nummern bleiben uebersteuerbar.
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
      !['camt', 'mt940'].includes(input.format) ||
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
    const filename = `${id}.${format === 'camt' ? 'xml' : 'mt940'}`;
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
    const original = await this.verifyBankSourceOriginal(tx, id, hash);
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
    return original;
  }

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
      !['camt', 'mt940'].includes(row.original_format ?? '') ||
      !/^[a-f0-9]{64}$/.test(expectedSha256) ||
      row.content_sha256 !== expectedSha256 ||
      !Number.isSafeInteger(Number(row.bytes)) ||
      Number(row.bytes) < 1 ||
      Number(row.bytes) > BANK_SOURCE_MAX_BYTES
    )
      throw new ConflictException({ error: 'document_integrity_failed' });

    const bytes = await readDocumentOriginal(
      row.path ?? '',
      tenantId(),
      BANK_SOURCE_MAX_BYTES,
    ).catch(() => {
      throw new ConflictException({ error: 'document_original_missing' });
    });
    if (
      bytes.length !== Number(row.bytes) ||
      sha256Hex(bytes) !== expectedSha256
    )
      throw new ConflictException({ error: 'document_integrity_failed' });
    const format = row.original_format as BankSourceDocument['format'];
    const mediaType = await validateBankSourceContent(bytes, format);
    if (row.extracted_json?.media_type !== mediaType)
      throw new ConflictException({ error: 'document_integrity_failed' });
    return {
      document_id: row.id,
      path: row.path!,
      sha256: expectedSha256,
      bytes: bytes.length,
      format,
      media_type: mediaType,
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
    await this.verifyBankSourceOriginal(tx, documentId, expectedSha256);
  }

  private assertBankSourceOwner(): void {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
  }

  private async readDocuments(
    id?: string,
    kind?: 'invoice_attachment',
    exec: RawDb = this.db,
  ): Promise<DocumentShape[]> {
    // Resolve request identity before any catalog or tenant-data access.
    const tenant = tenantId();
    // Advisory metadata only. DELETE repeats the same checks under write locks.
    const deleteBlock = await documentDeleteBlockSql(exec);
    // Batch direct relationships in one snapshot, without parent/hash inference.
    const result = await exec.execute(sql`
      with selected_documents as (
        select * from documents
        where tenant_id = ${tenant} ${id !== undefined ? sql`and id = ${id}` : kind === 'invoice_attachment' ? sql`and kind='invoice_attachment'` : sql`and kind<>'invoice_attachment'`}
      ), linked_targets as (
        select d.id as document_id, 'booking' as type, b.type as booking_type, b.id,
          coalesce(b.document_number, '') as number, to_char(b.booking_date, 'YYYY-MM-DD') as date,
          left(coalesce(nullif(btrim(b.notes), ''),
            case when b.type = 'bank' then 'Banktransaktion' else 'Buchung' end), 120) as label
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
      )
      select d.*, coalesce(l.links, '[]'::jsonb) as links, ${deleteBlock} as delete_block_reason
      from selected_documents d left join document_links l on l.document_id = d.id
      order by d.date desc, d.created_at desc`);
    return (result.rows as DocumentRow[]).map(mapRow);
  }

  async list(kind?: 'invoice_attachment'): Promise<DocumentShape[]> {
    return this.readDocuments(undefined, kind);
  }

  async get(id: string): Promise<DocumentShape> {
    const [first] = await this.readDocuments(id);
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return first;
  }

  /** Dateipfad fuer den authed Download (`GET :id/file`). */
  async filePath(id: string): Promise<{
    path: string;
    filename: string;
    bytes: Buffer;
    media_type?: BankSourceDocument['media_type'];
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
    const media = assertUploadAllowed(bytes, file.originalname);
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
    const result = await this.get(id);
    await this.filePath(id);
    return result;
  }

  async create(
    dto: CreateDocumentDto,
    file?: { filename: string; path: string; bytes?: number },
    meta?: {
      original_format?: string | null;
      extracted_json?: unknown;
      content_sha256?: string | null;
    },
  ): Promise<DocumentShape> {
    // Actual bytes are authoritative, never caller-supplied byte counts/hashes.
    const bytes = file ? await readDocumentOriginal(file.path) : null;
    const incomingBytes = bytes?.length ?? 0;
    const hash = bytes ? sha256Hex(bytes) : null;
    const inspection =
      file && bytes ? await this.inspectFile(file, bytes) : null;

    void meta; // Client/caller claims are never validator or hash evidence.
    return this.databaseService.transaction(async (tx) => {
      // Serialize quota and manual/automatic receipt identity per tenant.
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
        dto.number ??
        (await this.allocateReceiptNumber(tx, Number(dto.date.slice(0, 4))));
      const duplicate = await tx.execute(
        sql`select id from documents where tenant_id = ${tenantId()} and number = ${number}`,
      );
      if (duplicate.rows.length)
        throw new ConflictException({ error: 'document_number_conflict' });
      const id = randomUUID();
      const extractedJson = inspection
        ? JSON.stringify(inspection.extracted)
        : null;
      const inserted =
        await tx.execute(sql`insert into documents (id, tenant_id, number, date, filename, path, info,
        bytes, original_format, extracted_json, content_sha256)
        values (${id}, ${tenantId()}, ${number}, ${dto.date}, ${file?.filename ?? ''},
          ${file?.path ?? ''}, ${dto.info ?? ''}, ${incomingBytes},
          ${inspection?.format ?? null}, ${extractedJson}::jsonb, ${hash}) returning ${documentColumns}`);
      const created = mapRow(inserted.rows[0] as DocumentRow);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'create',
        entity: 'document',
        entityId: id,
        after: created,
      });
      return (await this.readDocuments(id, undefined, tx))[0];
    });
  }

  private async inspectFile(
    file: { path: string; filename: string },
    bytes: Buffer,
  ) {
    const hints = await analyzeUpload(file);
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
      const result =
        await tx.execute(sql`update documents set info = ${dto.info ?? current.info}, updated_at = now()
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
      return (await this.readDocuments(id, undefined, tx))[0];
    });
  }

  async remove(id: string): Promise<{ ok: true; id: string; deleted: true }> {
    try {
      return await this.databaseService.transaction(async (tx) => {
        // Match booking/evidence writers: tenant journal before document row.
        // READ COMMITTED takes a fresh snapshot after either lock has waited.
        await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
        // Hold DELETE's table lock before catalog discovery too: concurrent FK
        // installation must not add a cascading reference after our check.
        await tx.execute(sql`lock table documents in row exclusive mode`);
        const found = await tx.execute(sql`select * from documents
          where id=${id} and tenant_id=${tenantId()} for update`);
        if (!found.rows[0]) throw new NotFoundException({ error: 'not_found' });
        const deleteBlock = await documentDeleteBlockSql(tx);
        const checked = await tx.execute(sql`select ${deleteBlock} as reason
          from documents d where d.id=${id} and d.tenant_id=${tenantId()}`);
        const reason = (
          checked.rows[0] as { reason: DocumentDeleteBlockReason | null }
        ).reason;
        if (reason !== null)
          throw new ConflictException({
            error: 'document_locked',
            delete_block_reason: reason,
          });
        const deleted = await tx.execute(sql`delete from documents
          where id=${id} and tenant_id=${tenantId()} returning id`);
        if (deleted.rows.length !== 1)
          throw new NotFoundException({ error: 'not_found' });
        // Retain the full original row, storage reference and historical metadata.
        // This removes only the unused register entry, never its storage bytes.
        await writeAudit(tx, {
          actor: currentTenant().email,
          action: 'delete',
          entity: 'document',
          entityId: id,
          reason: 'unused_document',
          before: found.rows[0],
          after: { id, deleted: true, original_retained: true },
        });
        return { ok: true as const, id, deleted: true as const };
      });
    } catch (error) {
      const reason = documentDeleteDatabaseBlock(error);
      if (reason)
        throw new ConflictException({
          error: 'document_locked',
          delete_block_reason: reason,
        });
      throw error;
    }
  }

  private async allocateReceiptNumber(
    tx: RawDb,
    documentYear: number,
  ): Promise<string> {
    const locked = await tx.execute(
      sql`select * from number_ranges where kind = 'receipt' and tenant_id = ${tenantId()} and (year = ${documentYear} or year is null) order by year desc nulls last limit 1 for update`,
    );
    const current = (locked.rows as Record<string, unknown>[])[0];
    if (!current) throw new NotFoundException({ error: 'not_found' });
    const seq = Number(current.current ?? 0) + 1;
    await tx.execute(
      sql`update number_ranges set current = ${seq} where id = ${String(current.id)} and tenant_id = ${tenantId()}`,
    );
    const year = current.year == null ? documentYear : Number(current.year);
    return formatReceiptNumber(
      { prefix: str(current.prefix), letter: str(current.letter), year },
      seq,
    );
  }
}
