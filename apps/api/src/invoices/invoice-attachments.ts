import { ConflictException, NotFoundException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { sql } from 'drizzle-orm';
import type { DbExecutor } from '../common/audit';
import { textArray } from '../common/sql-arrays';
import { tenantId } from '../common/tenant';
import { workflowRecordFilter } from '../common/workflow-removal';
import { readDocumentOriginal } from '../documents/document-storage';
import {
  sha256Hex,
  sniffMagic,
  storedMediaType,
} from '../documents/upload-rules';
import { fail } from './required-fields/errors';

export const MAX_INVOICE_ATTACHMENTS = 20;
export const MAX_INVOICE_ATTACHMENT_BYTES = 20 * 1024 * 1024;

type Integrity = 'verified' | 'missing' | 'corrupt';
export interface InvoiceAttachment {
  document_id: string;
  position: number;
  filename: string;
  bytes: number;
  content_sha256: string;
  media_type: string;
  integrity: Integrity;
  download_url: string;
}
export interface AttachmentLink {
  document_id: string;
  position: number;
  filename: string;
  document_path: string;
  document_bytes: number;
  document_sha256: string;
  media_type: string;
}
interface DocumentOriginal {
  id: string;
  filename: string;
  path: string;
  bytes: number;
  content_sha256: string | null;
  original_format?: string | null;
}

/** Missing means no attachments on create, not an implicit PUT clear. */
export function invoiceDocumentIds(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_INVOICE_ATTACHMENTS)
    fail('draft', 'document_ids', 'invalid');
  const ids: string[] = [];
  for (const [index, id] of raw.entries()) {
    if (typeof id !== 'string' || !isUUID(id))
      fail('draft', `document_ids.${index}`, 'invalid');
    if (ids.some((known) => known.toLowerCase() === id.toLowerCase()))
      fail('draft', `document_ids.${index}`, 'conflict');
    ids.push(id);
  }
  return ids;
}

export async function loadInvoiceAttachmentLinks(
  tx: DbExecutor,
  invoiceId: string,
): Promise<AttachmentLink[]> {
  const rows = await tx.execute(sql`
    SELECT document_id,position,filename,document_path,document_bytes,document_sha256,media_type
    FROM invoice_attachments WHERE tenant_id=${tenantId()} AND invoice_id=${invoiceId} ORDER BY position`);
  return rows.rows as AttachmentLink[];
}

async function documentOriginal(
  tx: DbExecutor,
  id: string,
  lock: boolean,
  activeOnly = false,
) {
  const rows = await tx.execute(sql`
    SELECT id,filename,path,bytes,content_sha256,original_format
    FROM documents WHERE tenant_id=${tenantId()} AND id=${id} ${activeOnly ? sql`AND ${workflowRecordFilter('document', sql`documents.id`)}` : sql``} ${lock ? sql`FOR SHARE` : sql``}`);
  const row = rows.rows[0] as DocumentOriginal | undefined;
  return row ? { ...row, bytes: Number(row.bytes) } : undefined;
}
function metadataIntegrity(
  doc?: DocumentOriginal,
  link?: AttachmentLink,
): Integrity {
  if (!doc?.path) return 'missing';
  if (
    !doc.content_sha256 ||
    !/^[a-f0-9]{64}$/.test(doc.content_sha256) ||
    !Number.isSafeInteger(doc.bytes) ||
    doc.bytes < 1 ||
    (link &&
      (doc.path !== link.document_path ||
        doc.bytes !== link.document_bytes ||
        doc.content_sha256 !== link.document_sha256))
  )
    return 'corrupt';
  return 'verified';
}
async function inspectOriginal(
  doc?: DocumentOriginal,
  link?: AttachmentLink,
): Promise<{ integrity: Integrity; content?: Buffer; media_type?: string }> {
  const integrity = metadataIntegrity(doc, link);
  if (integrity !== 'verified') return { integrity };
  const content = await readDocumentOriginal(doc!.path).catch(() => null);
  if (!content) return { integrity: 'missing' as const };
  const media = sniffMagic(content);
  if (
    content.length !== doc!.bytes ||
    sha256Hex(content) !== doc!.content_sha256 ||
    !media ||
    (link && media.mime !== link.media_type)
  )
    return { integrity: 'corrupt' as const };
  return { integrity: 'verified' as const, content, media_type: media.mime };
}

/** Used by create, edit and pure preview. Reads existing originals only. */
export async function prepareInvoiceAttachments(
  tx: DbExecutor,
  ids: string[],
  lock = true,
): Promise<AttachmentLink[]> {
  const links: AttachmentLink[] = [];
  let bytes = 0;
  if (lock)
    await tx.execute(sql`select journal_lock_tenant(${tenantId()}::uuid)`);
  for (const [index, id] of ids.entries()) {
    const doc = await documentOriginal(tx, id, lock, true);
    if (
      doc &&
      (doc.bytes > MAX_INVOICE_ATTACHMENT_BYTES ||
        bytes + doc.bytes > MAX_INVOICE_ATTACHMENT_BYTES)
    )
      fail('draft', 'document_ids', 'invalid');
    if (!doc || metadataIntegrity(doc) !== 'verified')
      fail('draft', `document_ids.${index}`, 'unavailable');
    // Only documents from before the stored format need a look into the file.
    const media =
      storedMediaType(doc.original_format) ??
      (await inspectOriginal(doc)).media_type;
    if (!media) fail('draft', `document_ids.${index}`, 'unavailable');
    // The upload filename stays independent from the storage locator.
    if (
      !doc.filename ||
      doc.filename.length > 255 ||
      [...doc.filename].some(
        (char) =>
          char.charCodeAt(0) < 32 ||
          char.charCodeAt(0) === 127 ||
          '/\\"'.includes(char),
      )
    )
      fail('draft', `document_ids.${index}`, 'unsupported');
    bytes += doc.bytes;
    links.push({
      document_id: doc.id,
      position: index + 1,
      filename: doc.filename,
      document_path: doc.path,
      document_sha256: doc.content_sha256!,
      document_bytes: doc.bytes,
      media_type: media,
    });
  }
  return links;
}

export async function replaceInvoiceAttachments(
  tx: DbExecutor,
  invoiceId: string,
  links: AttachmentLink[],
) {
  await tx.execute(
    sql`DELETE FROM invoice_attachments WHERE tenant_id=${tenantId()} AND invoice_id=${invoiceId}`,
  );
  for (const link of links)
    await tx.execute(sql`
    INSERT INTO invoice_attachments(tenant_id,invoice_id,document_id,position,filename,document_path,document_sha256,document_bytes,media_type)
    VALUES(${tenantId()},${invoiceId},${link.document_id},${link.position},${link.filename},${link.document_path},${link.document_sha256},${link.document_bytes},${link.media_type})`);
}
function shape(
  invoiceId: string,
  link: AttachmentLink,
  integrity: Integrity,
): InvoiceAttachment {
  return {
    document_id: link.document_id,
    position: link.position,
    filename: link.filename,
    bytes: link.document_bytes,
    content_sha256: link.document_sha256,
    media_type: link.media_type,
    integrity,
    download_url: `/v1/invoices/${invoiceId}/attachments/${link.document_id}/file`,
  };
}

/** Readback remains repairable when a draft attachment is missing or corrupt. */
export async function readInvoiceAttachments(
  tx: DbExecutor,
  invoiceId: string,
): Promise<InvoiceAttachment[]> {
  return (await readInvoiceAttachmentsFor(tx, [invoiceId])).get(invoiceId)!;
}

/**
 * `readInvoiceAttachments` for several invoices, keyed by the given invoice
 * ids. The verdict compares the link with the document row; download and send
 * read and hash the files themselves.
 */
export async function readInvoiceAttachmentsFor(
  tx: DbExecutor,
  invoiceIds: readonly string[],
): Promise<Map<string, InvoiceAttachment[]>> {
  const rows =
    invoiceIds.length === 0
      ? []
      : ((
          await tx.execute(sql`
    SELECT a.invoice_id::text AS invoice_id,a.document_id,a.position,a.filename,a.document_path,a.document_bytes,a.document_sha256,a.media_type,
      d.id AS doc_id,d.filename AS doc_filename,d.path AS doc_path,d.bytes AS doc_bytes,d.content_sha256 AS doc_content_sha256
    FROM invoice_attachments a
    LEFT JOIN documents d ON d.tenant_id=a.tenant_id AND d.id=a.document_id
    WHERE a.tenant_id=${tenantId()} AND a.invoice_id = any(${textArray(invoiceIds)}::uuid[])
    ORDER BY a.position`)
        ).rows as Array<
          AttachmentLink & {
            invoice_id: string;
            doc_id: string | null;
            doc_filename: string;
            doc_path: string;
            doc_bytes: number | string;
            doc_content_sha256: string | null;
          }
        >);
  const checked = rows.map((row) => {
    const link: AttachmentLink = {
      document_id: row.document_id,
      position: row.position,
      filename: row.filename,
      document_path: row.document_path,
      document_bytes: row.document_bytes,
      document_sha256: row.document_sha256,
      media_type: row.media_type,
    };
    const doc: DocumentOriginal | undefined =
      row.doc_id === null
        ? undefined
        : {
            id: row.doc_id,
            filename: row.doc_filename,
            path: row.doc_path,
            bytes: Number(row.doc_bytes),
            content_sha256: row.doc_content_sha256,
          };
    return {
      invoice: row.invoice_id,
      link,
      integrity: metadataIntegrity(doc, link),
    };
  });
  return new Map(
    invoiceIds.map((id) => [
      id,
      checked
        .filter((entry) => entry.invoice === id.toLowerCase())
        .map((entry) => shape(id, entry.link, entry.integrity)),
    ]),
  );
}

/** The attachments an issued invoice names; every document is still the one
 * that was linked. */
export async function checkedInvoiceAttachments(
  tx: DbExecutor,
  invoiceId: string,
): Promise<InvoiceAttachment[]> {
  const result: InvoiceAttachment[] = [];
  for (const link of await loadInvoiceAttachmentLinks(tx, invoiceId)) {
    const integrity = metadataIntegrity(
      await documentOriginal(tx, link.document_id, true),
      link,
    );
    if (integrity !== 'verified')
      throw new ConflictException({
        error: 'invoice_attachment_integrity_failed',
        document_id: link.document_id,
        integrity,
      });
    result.push(shape(invoiceId, link, integrity));
  }
  return result;
}

/** The files for sending, each compared with its hash, length and type. */
export async function invoiceAttachmentFiles(
  tx: DbExecutor,
  invoiceId: string,
) {
  const links = await loadInvoiceAttachmentLinks(tx, invoiceId);
  const result: Array<{
    metadata: InvoiceAttachment;
    filename: string;
    content: Buffer;
    contentType: string;
  }> = [];
  for (const link of links) {
    const checked = await inspectOriginal(
      await documentOriginal(tx, link.document_id, true),
      link,
    );
    if (checked.integrity !== 'verified' || !checked.content)
      throw new ConflictException({
        error: 'invoice_attachment_integrity_failed',
        document_id: link.document_id,
        integrity: checked.integrity,
      });
    result.push({
      metadata: shape(invoiceId, link, 'verified'),
      filename: link.filename,
      content: checked.content,
      contentType: link.media_type,
    });
  }
  return result;
}

export async function invoiceAttachmentFile(
  tx: DbExecutor,
  invoiceId: string,
  documentId: string,
) {
  if (!isUUID(invoiceId) || !isUUID(documentId))
    throw new NotFoundException({ error: 'not_found' });
  const own = await tx.execute(
    sql`SELECT id FROM invoices WHERE tenant_id=${tenantId()} AND id=${invoiceId} FOR SHARE`,
  );
  if (!own.rows.length) throw new NotFoundException({ error: 'not_found' });
  const links = await loadInvoiceAttachmentLinks(tx, invoiceId);
  const link = links.find(
    (row) => row.document_id.toLowerCase() === documentId.toLowerCase(),
  );
  if (!link) throw new NotFoundException({ error: 'not_found' });
  const checked = await inspectOriginal(
    await documentOriginal(tx, link.document_id, true),
    link,
  );
  if (checked.integrity !== 'verified' || !checked.content)
    throw new ConflictException({
      error: 'invoice_attachment_integrity_failed',
      document_id: link.document_id,
      integrity: checked.integrity,
    });
  return {
    filename: link.filename,
    buffer: checked.content,
    media_type: link.media_type,
  };
}
