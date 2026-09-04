import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, unlink } from 'node:fs/promises';
import { DatabaseService } from '../database/database.service';
import { tenantId } from '../common/tenant';
import type { CreateDocumentDto, UpdateDocumentDto } from './dto';
import { assertQuota, NullAvScanner, type AvScanner } from './upload-rules';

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
  constructor(private readonly databaseService: DatabaseService) {}

  /**
   * AV-Scanner (P1-16): Default `NullAvScanner` (meldet sauber, kein
   * echter Scanner angebunden). Echter Scanner (clamav) via Provider
   * `AV_SCANNER` registrieren und hier injizieren.
   */
  private readonly scanner: AvScanner = new NullAvScanner();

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
  async filePath(id: string): Promise<{ path: string; filename: string }> {
    const doc = await this.get(id);
    if (doc.path === '') throw new NotFoundException({ error: 'not_found' });
    return { path: doc.path, filename: doc.filename || doc.number };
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
    const incomingBytes = file?.bytes ?? 0;
    // P1-16: Tenant-Quota VOR allem anderen (SUM(bytes), 413 bei
    // Erschöpfung) — abgelehnte Uploads dürfen keinen Nummernkreis
    // verbrauchen (P1-07).
    if (file && incomingBytes > 0) {
      const used = await this.db.execute(
        sql`select coalesce(sum(bytes), 0) as total from documents where tenant_id = ${tenantId()}`,
      );
      const total = Number(
        (used.rows as Array<{ total: unknown }>)[0]?.total ?? 0,
      );
      assertQuota(total, incomingBytes);
    }
    const number = dto.number ?? (await this.allocateReceiptNumber());
    const id = randomUUID();
    // P1-16: AV-Hook — nur wenn die Datei (noch) auf der Platte liegt.
    let quarantined = false;
    if (file?.path && existsSync(file.path)) {
      const buffer = await readFile(file.path);
      quarantined = !(await this.scanner.cleanScan({
        filename: file.filename,
        bytes: buffer,
      }));
    }
    const extractedJson =
      meta?.extracted_json === undefined || meta?.extracted_json === null
        ? null
        : JSON.stringify(meta.extracted_json);
    await this.db.execute(
      sql`insert into documents (id, tenant_id, number, date, filename, path, info,
          bytes, quarantined, original_format, extracted_json, content_sha256)
        values (${id}, ${tenantId()}, ${number}, ${dto.date}, ${file?.filename ?? ''},
          ${file?.path ?? ''}, ${dto.info ?? ''}, ${incomingBytes}, ${quarantined},
          ${meta?.original_format ?? null}, ${extractedJson}::jsonb, ${meta?.content_sha256 ?? null})`,
    );
    return this.get(id);
  }

  async update(id: string, dto: UpdateDocumentDto): Promise<DocumentShape> {
    const current = await this.get(id);
    await this.db.execute(
      sql`update documents set number = ${dto.number ?? current.number},
        date = ${dto.date ?? current.date},
        info = ${dto.info ?? current.info},
        updated_at = now() where id = ${id} and tenant_id = ${tenantId()}`,
    );
    return this.get(id);
  }

  async remove(id: string): Promise<{ ok: true }> {
    const current = await this.get(id);
    // P1-05: Löschsperre — mit finalisierter Rechnung verknüpfte Belege
    // (posted/locked Buchung mit Rechnungsnummer) sind unveränderbar.
    const links = await this.db.execute(
      sql`select b.document_number as invoice_number
        from booking_documents bd
        join bookings b on b.id = bd.booking_id and b.tenant_id = ${tenantId()}
        where bd.document_id = ${id} and bd.tenant_id = ${tenantId()}
          and b.status in ('posted', 'locked')
          and b.document_number <> ''
        limit 1`,
    );
    const locked = str(
      (links.rows as Array<{ invoice_number: unknown }>)[0]?.invoice_number,
    );
    if (locked !== '') {
      throw new ConflictException({ error: 'document_locked' });
    }
    await this.db.execute(
      sql`delete from booking_documents where document_id = ${id} and tenant_id = ${tenantId()}`,
    );
    if (current.path !== '') {
      await unlink(current.path).catch(() => undefined);
    }
    await this.db.execute(
      sql`delete from documents where id = ${id} and tenant_id = ${tenantId()}`,
    );
    return { ok: true };
  }

  /**
   * Atomare Nummernvergabe aus dem Kreis `receipt`
   * (Transaktion + `SELECT ... FOR UPDATE`).
   */
  private async allocateReceiptNumber(): Promise<string> {
    await this.db.execute(sql`begin`);
    try {
      const locked = await this.db.execute(
        sql`select * from number_ranges where kind = 'receipt' and tenant_id = ${tenantId()} order by year desc nulls last limit 1 for update`,
      );
      const current = (locked.rows as Record<string, unknown>[])[0];
      if (!current) throw new NotFoundException({ error: 'not_found' });
      const seq = Number(current.current ?? 0) + 1;
      await this.db.execute(
        sql`update number_ranges set current = ${seq} where id = ${String(current.id)} and tenant_id = ${tenantId()}`,
      );
      await this.db.execute(sql`commit`);
      const year =
        current.year === null || current.year === undefined
          ? null
          : Number(current.year);
      return formatReceiptNumber(
        { prefix: str(current.prefix), letter: str(current.letter), year },
        seq,
      );
    } catch (error) {
      await this.db.execute(sql`rollback`).catch(() => undefined);
      throw error;
    }
  }
}
