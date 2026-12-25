import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { tenantId } from '../common/tenant';
import { putDocumentOriginal, readDocumentOriginal } from './document-storage';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;

interface Executor {
  execute(query: unknown): Promise<{ rows: unknown[] }>;
}
export interface StoredFile {
  sha256: string;
  bytes: number;
  media_type: string;
  path: string;
}

const sha256 = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

/** The document row names a stored file. The file itself was checked when it
 * was written and is checked again when it is delivered, not in between. */
export function documentReady(doc: {
  path?: unknown;
  content_sha256?: unknown;
  bytes?: unknown;
}): boolean {
  const bytes = Number(doc.bytes);
  return (
    typeof doc.path === 'string' &&
    doc.path !== '' &&
    typeof doc.content_sha256 === 'string' &&
    SHA256.test(doc.content_sha256) &&
    Number.isInteger(bytes) &&
    bytes >= 1 &&
    bytes <= MAX_FILE_BYTES
  );
}

/** Puts a file OpenFibu made into the document storage. Start it as soon as the
 * file exists and await it before the commit: if the transaction fails, an
 * object without a row may remain, never a row without its object. */
export function storeFile(
  content: Buffer,
  mediaType: string,
  tenant = tenantId(),
): Promise<StoredFile> {
  const stored = putDocumentOriginal(content, tenant, MAX_FILE_BYTES).then(
    (path) => ({
      sha256: sha256(content),
      bytes: content.length,
      media_type: mediaType,
      path,
    }),
    (cause: unknown) => {
      throw new ServiceUnavailableException(
        {
          error: 'document_storage_failed',
          message:
            'Der Dokumentenspeicher ist nicht erreichbar. Es wurde nichts gespeichert. Bitte noch einmal versuchen.',
        },
        { cause },
      );
    },
  );
  // The caller awaits it later; until then a failure is not unhandled.
  stored.catch(() => undefined);
  return stored;
}

/** Registers uploaded files in the transaction of the rows that name them. */
export async function recordFiles(
  tx: Executor,
  files: readonly StoredFile[],
  tenant = tenantId(),
): Promise<void> {
  if (!files.length) return;
  await tx.execute(sql`insert into stored_files(tenant_id,sha256,bytes,media_type,path)
    values ${sql.join(
      files.map(
        (f) =>
          sql`(${tenant},${f.sha256},${f.bytes},${f.media_type},${f.path})`,
      ),
      sql`, `,
    )} on conflict (tenant_id,sha256) do nothing`);
}

/** The rows that name an issued file, and the copy a row from before 0080 still
 * carries until `files-move` has moved it. */
const ISSUED = {
  invoice_pdf: {
    table: 'invoices',
    hash: 'pdf_sha256',
    inline: sql`decode(t.finalized_pdf_b64,'base64')`,
  },
  invoice_xml: {
    table: 'invoices',
    hash: 'xml_sha256',
    inline: sql`convert_to(t.finalized_xml,'UTF8')`,
  },
  correction_pdf: {
    table: 'invoice_corrections',
    hash: 'pdf_sha256',
    inline: sql`decode(t.finalized_pdf_b64,'base64')`,
  },
  correction_xml: {
    table: 'invoice_corrections',
    hash: 'xml_sha256',
    inline: sql`convert_to(t.finalized_xml,'UTF8')`,
  },
  tax_supplement_pdf: {
    table: 'invoice_tax_supplements',
    hash: 'pdf_sha256',
    inline: sql`decode(t.finalized_pdf_b64,'base64')`,
  },
  donation_receipt_pdf: {
    table: 'donation_receipts',
    hash: 'pdf_sha256',
    inline: sql`decode(t.pdf_b64,'base64')`,
  },
} as const;
export type IssuedFile = keyof typeof ISSUED;

/** Reads an issued file for delivery and compares its hash. */
export async function openIssuedFile(
  db: Executor,
  kind: IssuedFile,
  id: string,
  failed = (reason: 'missing' | 'corrupt'): Error =>
    new ConflictException({ error: `invoice_original_${reason}` }),
  tenant = tenantId(),
): Promise<Buffer> {
  const { table, hash, inline } = ISSUED[kind];
  const column = sql`t.${sql.identifier(hash)}`;
  const found =
    await db.execute(sql`select ${column} as hash,${inline} as inline,f.path
    from ${sql.identifier(table)} t
    left join stored_files f on f.tenant_id=t.tenant_id and f.sha256=${column}
    where t.tenant_id=${tenant} and t.id=${id}`);
  const row = found.rows[0] as
    | { hash: string | null; inline: Buffer | null; path: string | null }
    | undefined;
  if (!row?.hash) throw failed('missing');
  if (row.inline?.length) return verified(row.inline, row.hash, failed);
  return openStoredPath(row.path, row.hash, failed, tenant);
}

/** Reads a stored file or an uploaded document by its path and hash. */
export async function openStoredPath(
  path: string | null,
  hash: string,
  failed: (reason: 'missing' | 'corrupt') => Error,
  tenant = tenantId(),
): Promise<Buffer> {
  if (!path) throw failed('missing');
  const content = await readDocumentOriginal(path, tenant).catch(() => {
    throw failed('missing');
  });
  return verified(content, hash, failed);
}

function verified(
  content: Buffer,
  hash: string,
  failed: (reason: 'corrupt') => Error,
): Buffer {
  if (!content.length || sha256(content) !== hash) throw failed('corrupt');
  return content;
}
