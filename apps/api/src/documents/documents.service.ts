import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Inject,
  Optional,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { readDocumentOriginal } from './document-storage';
import { DatabaseService } from '../database/database.service';
import { currentTenant, tenantId } from '../common/tenant';
import { writeAudit } from '../common/audit';
import type { CreateDocumentDto, UpdateDocumentDto } from './dto';
import { ConfiguredAvScanner, scanOriginal } from './av-scanner';
import { analyzeUpload } from './invoice-format';
import { extractPdfInvoiceXml, validateInvoiceXml } from './invoice-validation';
import {
  assertQuota,
  AV_SCANNER,
  sha256Hex,
  type AvScanner,
} from './upload-rules';

/** Minimal structural view on DatabaseService.db (raw SQL via drizzle `sql`). */
interface ExecResult {
  rows: unknown[];
}
interface RawDb {
  execute(query: unknown): Promise<ExecResult>;
}

export interface DocumentShape {
  id: string;
  number: string;
  date: string;
  filename: string;
  path: string;
  info: string;
  /** Dateigröße in Bytes (Migration 0012, Quota-Basis). */
  bytes: number;
  /** true = AV-Scan nicht sauber (Migration 0012, P1-16). */
  quarantined: boolean;
  /** Erkanntes Format (Migration 0012, P1-05) oder null. */
  original_format: string | null;
  /** SHA-256 über die Originalbytes (Migration 0012, P1-05) oder null. */
  content_sha256: string | null;
  /** Extrahierte BT-Grundfelder (XRechnung/CII) oder null. */
  extracted: unknown;
  created_at: string;
  updated_at: string;
}

interface DocumentRow {
  id: string;
  number: string;
  date: Date | string;
  filename: string | null;
  path: string | null;
  info: string | null;
  bytes: string | number | bigint | null;
  quarantined: boolean | null;
  original_format: string | null;
  extracted_json: unknown;
  content_sha256: string | null;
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

function mapRow(r: DocumentRow): DocumentShape {
  return {
    id: String(r.id),
    number: str(r.number),
    date: isoDate(r.date),
    filename: str(r.filename),
    path: str(r.path),
    info: str(r.info),
    bytes: r.bytes === null || r.bytes === undefined ? 0 : Number(r.bytes),
    quarantined: r.quarantined ?? false,
    original_format: r.original_format ?? null,
    content_sha256: r.content_sha256 ?? null,
    extracted: (r as { extracted_json?: unknown }).extracted_json ?? null,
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
  constructor(
    private readonly databaseService: DatabaseService,
    @Optional()
    @Inject(AV_SCANNER)
    private readonly scanner: AvScanner = new ConfiguredAvScanner(),
  ) {}

  private get db(): RawDb {
    return this.databaseService.db;
  }

  async list(): Promise<DocumentShape[]> {
    const result = await this.db.execute(
      sql`select * from documents where tenant_id = ${tenantId()} order by date desc, created_at desc`,
    );
    return (result.rows as DocumentRow[]).map(mapRow);
  }

  async get(id: string): Promise<DocumentShape> {
    const result = await this.db.execute(
      sql`select * from documents where id = ${id} and tenant_id = ${tenantId()}`,
    );
    const first = (result.rows as DocumentRow[])[0];
    if (!first) throw new NotFoundException({ error: 'not_found' });
    return mapRow(first);
  }

  /** Dateipfad fuer den authed Download (`GET :id/file`). */
  async filePath(
    id: string,
  ): Promise<{ path: string; filename: string; bytes: Buffer }> {
    const doc = await this.get(id);
    if (doc.path === '') throw new NotFoundException({ error: 'not_found' });
    if (doc.quarantined)
      throw new ConflictException({ error: 'document_quarantined' });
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
    return { path: doc.path, filename: doc.filename || doc.number, bytes };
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
    const quarantined = inspection
      ? inspection.extracted.scan.status !== 'clean'
      : false;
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
        bytes, quarantined, original_format, extracted_json, content_sha256)
        values (${id}, ${tenantId()}, ${number}, ${dto.date}, ${file?.filename ?? ''},
          ${file?.path ?? ''}, ${dto.info ?? ''}, ${incomingBytes}, ${quarantined},
          ${inspection?.format ?? null}, ${extractedJson}::jsonb, ${hash}) returning *`);
      const created = mapRow(inserted.rows[0] as DocumentRow);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'create',
        entity: 'document',
        entityId: id,
        after: created,
      });
      return created;
    });
  }

  private async inspectFile(
    file: { path: string; filename: string },
    bytes: Buffer,
  ) {
    const hints = await analyzeUpload(file);
    if (hints.sha256 !== sha256Hex(bytes))
      throw new ConflictException({ error: 'document_integrity_failed' });
    const scan = await scanOriginal(this.scanner, {
      filename: file.filename,
      bytes,
    });
    let validation: unknown = hints.validation;
    let embedded: Awaited<ReturnType<typeof extractPdfInvoiceXml>> = {};
    let format = hints.original_format;
    // External PDF/XML parsers only see the bytes after a clean AV response.
    if (scan.status === 'clean') {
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
    }
    return {
      format,
      extracted: {
        fields: hints.extracted,
        validation,
        scan,
        xml_error: hints.xml_error,
        ...embedded,
      },
    };
  }

  /** Owner-only retry. No manual clean flag or force-release exists. */
  async scan(id: string): Promise<DocumentShape> {
    if (currentTenant().role !== 'owner')
      throw new ForbiddenException({ error: 'owner_only' });
    const original = await this.get(id);
    if (!original.path) throw new NotFoundException({ error: 'not_found' });
    const bytes = await readDocumentOriginal(original.path).catch(() => {
      throw new ConflictException({ error: 'document_original_missing' });
    });
    if (
      !original.content_sha256 ||
      sha256Hex(bytes) !== original.content_sha256 ||
      bytes.length !== original.bytes
    )
      throw new ConflictException({ error: 'document_integrity_failed' });
    const inspection = await this.inspectFile(
      { path: original.path, filename: original.filename },
      bytes,
    );
    return this.databaseService.transaction(async (tx) => {
      const locked = await tx.execute(
        sql`select * from documents where id = ${id} and tenant_id = ${tenantId()} for update`,
      );
      if (!locked.rows[0]) throw new NotFoundException({ error: 'not_found' });
      const current = mapRow(locked.rows[0] as DocumentRow);
      if (
        current.path !== original.path ||
        current.content_sha256 !== original.content_sha256 ||
        sha256Hex(await readDocumentOriginal(current.path)) !==
          original.content_sha256
      )
        throw new ConflictException({ error: 'document_integrity_failed' });
      const result =
        await tx.execute(sql`update documents set quarantined = ${inspection.extracted.scan.status !== 'clean'}, original_format = ${inspection.format},
        extracted_json = ${JSON.stringify(inspection.extracted)}::jsonb, updated_at = now() where id = ${id} and tenant_id = ${tenantId()} returning *`);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'scan',
        entity: 'document',
        entityId: id,
        before: {
          quarantined: current.quarantined,
          extracted: current.extracted,
        },
        after: {
          quarantined: inspection.extracted.scan.status !== 'clean',
          ...inspection.extracted,
        },
      });
      return mapRow(result.rows[0] as DocumentRow);
    });
  }

  async update(id: string, dto: UpdateDocumentDto): Promise<DocumentShape> {
    return this.databaseService.transaction(async (tx) => {
      const found = await tx.execute(
        sql`select * from documents where id = ${id} and tenant_id = ${tenantId()} for update`,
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
        where id = ${id} and tenant_id = ${tenantId()} returning *`);
      const updated = mapRow(result.rows[0] as DocumentRow);
      await writeAudit(tx, {
        actor: currentTenant().email,
        action: 'update',
        entity: 'document',
        entityId: id,
        before: current,
        after: updated,
      });
      return updated;
    });
  }

  async remove(id: string): Promise<{ ok: true }> {
    await this.get(id);
    // No retention disposition/legal-hold workflow exists. Fail closed for
    // all recorded documents, including unlinked originals, not just invoices.
    throw new ConflictException({ error: 'document_locked' });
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
