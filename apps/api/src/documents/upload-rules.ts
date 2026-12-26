/**
 * Upload-Härtung (P1-16): Magic-Byte-Sniffing + MIME-Whitelist,
 * Tenant-Quota und Originalhash.
 *
 * - sniffMagic(): erkennt PDF (%PDF-), XML (< nach BOM/Whitespace), ZIP (PK),
 *   JPEG (FFD8FF), PNG (89504E47...), fallback TXT (druckbare Zeichen).
 *   Alles andere → null (Ablehnung).
 * - assertUploadAllowed(): wirft UploadRejectionError mit klarem deutschen
 *   Ablehnungsgrund (400), falls Inhalt nicht in der Whitelist ist.
 * - uploadQuotaBytes(): Tenant-Quota in Bytes, konfigurierbar via
 *   UPLOAD_QUOTA_MB (Default 200 MB). Überschreitung → 413.
 */
import { HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export type UploadFormat = 'pdf' | 'xml' | 'zip' | 'jpeg' | 'png' | 'txt';

export interface MagicSniff {
  mime: string;
  format: UploadFormat;
}

/** Erlaubte Inhalte (MIME-Whitelist, CONTRACT §4 Upload). */
export const ALLOWED_MIME: Record<UploadFormat, string> = {
  pdf: 'application/pdf',
  xml: 'text/xml',
  zip: 'application/zip',
  jpeg: 'image/jpeg',
  png: 'image/png',
  txt: 'text/plain',
};

/** The content type of a stored document from its format, without reading it. */
export function storedMediaType(format?: string | null): string | undefined {
  if (!format) return undefined;
  if (format.startsWith('pdf')) return ALLOWED_MIME.pdf;
  if (format === 'camt' || format.endsWith('xml-candidate'))
    return ALLOWED_MIME.xml;
  if (format === 'mt940' || format === 'vivid') return ALLOWED_MIME.txt;
  return ALLOWED_MIME[format as UploadFormat];
}

/**
 * Magic-Byte-Sniffing über die ersten Bytes (plus TXT-Fallback für
 * rein druckbaren Text). Liefert null bei nicht erkennbarem/verbotenem
 * Inhalt.
 */
export function sniffMagic(bytes: Buffer): MagicSniff | null {
  if (!bytes || bytes.length === 0) return null;
  if (
    bytes.length >= 5 &&
    bytes.subarray(0, 5).toString('latin1') === '%PDF-'
  ) {
    return { mime: ALLOWED_MIME.pdf, format: 'pdf' };
  }
  // XML: optionales BOM + Whitespace, dann '<'.
  let i = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3;
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 ||
      bytes[i] === 0x09 ||
      bytes[i] === 0x0a ||
      bytes[i] === 0x0d)
  ) {
    i += 1;
  }
  if (i < bytes.length && bytes[i] === 0x3c) {
    return { mime: ALLOWED_MIME.xml, format: 'xml' };
  }
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return { mime: ALLOWED_MIME.zip, format: 'zip' };
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { mime: ALLOWED_MIME.jpeg, format: 'jpeg' };
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: ALLOWED_MIME.png, format: 'png' };
  }
  // TXT-Fallback: nur druckbare ASCII/UTF-8-Zeichen (inkl. Whitespace),
  // keine Steuerzeichen außer \t \n \r.
  let printable = 0;
  for (const b of bytes.subarray(0, 4096)) {
    if (b === 0x09 || b === 0x0a || b === 0x0d || (b >= 0x20 && b !== 0x7f)) {
      printable += 1;
    } else {
      return null;
    }
  }
  return printable > 0 ? { mime: ALLOWED_MIME.txt, format: 'txt' } : null;
}

/**
 * Ablehnung mit deutschem Grund. 400 (bad_request-Form) für
 * nicht-whitelisted Inhalte, 413 für Quota-Überschreitung.
 */
export class UploadRejectionError extends HttpException {
  readonly code: string;

  constructor(message: string, code = 'upload_rejected', status = 400) {
    super({ error: code, message }, status);
    this.code = code;
  }
}

/** Deutsch formulierter Ablehnungsgrund je Format (oder null). */
function rejectReason(
  sniff: MagicSniff | null,
  filename: string,
): string | null {
  if (sniff) return null;
  return (
    `Datei "${filename}" wurde abgelehnt: Inhalt ist leer oder nicht als ` +
    'unterstützter Beleg erkennbar (PDF, XML, ZIP, JPEG, PNG, Text).'
  );
}

/**
 * Whitelist-Prüfung: wirft UploadRejectionError (400, deutscher Grund),
 * wenn die Bytes keinem erlaubten Format entsprechen.
 */
export function assertUploadAllowed(
  bytes: Buffer,
  filename: string,
): MagicSniff {
  const sniff = sniffMagic(bytes);
  const reason = rejectReason(sniff, filename);
  if (!sniff || reason) {
    throw new UploadRejectionError(
      reason ?? `Datei "${filename}" wurde abgelehnt.`,
    );
  }
  return sniff;
}

/** Rechnungsanhänge gehen per Mail an Kunden: keine Archive oder Rohtexte. */
export const INVOICE_ATTACHMENT_FORMATS: ReadonlySet<UploadFormat> = new Set([
  'pdf',
  'xml',
  'png',
  'jpeg',
]);

/** Belegprüfung plus engere Formatliste für versandfähige Rechnungsanhänge. */
export function assertInvoiceAttachmentAllowed(
  bytes: Buffer,
  filename: string,
): MagicSniff {
  const sniff = assertUploadAllowed(bytes, filename);
  if (!INVOICE_ATTACHMENT_FORMATS.has(sniff.format)) {
    throw new UploadRejectionError(
      `Datei "${filename}" wurde abgelehnt: Rechnungsanhänge müssen PDF, ` +
        'XML, PNG oder JPEG sein.',
      'invoice_attachment_format_rejected',
    );
  }
  return sniff;
}

/**
 * Content-Type beim Download aus den geprüften Originalbytes, nie aus dem
 * vom Uploader gewählten Dateinamen.
 */
export function downloadMediaType(bytes: Buffer): string {
  return sniffMagic(bytes)?.mime ?? 'application/octet-stream';
}

/** Tenant-Quota in Bytes (Env UPLOAD_QUOTA_MB, Default 200 MB). */
export function uploadQuotaBytes(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.UPLOAD_QUOTA_MB;
  const mb = raw === undefined || raw === '' ? NaN : Number(raw);
  const quotaMb = Number.isFinite(mb) && mb > 0 ? mb : 200;
  return Math.floor(quotaMb) * 1024 * 1024;
}

/**
 * Quota-Prüfung: 413 (payload_too_large), wenn die neuen Bytes die
 * Summe über documents.bytes des Mandanten sprengen würden.
 */
export function assertQuota(
  currentBytesSum: number,
  incomingBytes: number,
  env: Record<string, string | undefined> = process.env,
): void {
  const quota = uploadQuotaBytes(env);
  if (currentBytesSum + incomingBytes > quota) {
    throw new UploadRejectionError(
      'Upload abgelehnt: Speicherplatz-Kontingent dieses Mandanten ist ' +
        'erschöpft (413). Bitte die Aufbewahrung beachten und ' +
        'die Quota via UPLOAD_QUOTA_MB erhöhen.',
      'payload_too_large',
      413,
    );
  }
}

/** SHA-256 über die Originalbytes (P1-05 content_sha256). */
export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
