import {
  BadRequestException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { crc32, inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { tenantId } from '../common/tenant';
import { resize } from '../contacts/logo-scale';
import { LOGO_BOX } from './invoice-pdf';
import {
  putDocumentOriginal,
  readDocumentOriginal,
  validateDocumentStorageConfig,
} from '../documents/document-storage';

export const INVOICE_LOGO_MAX_BYTES = 2 * 1024 * 1024;
const prefix = 'invoice-logo:v1:';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
type ImageMime = 'image/png' | 'image/jpeg';
interface LogoReference {
  tenant: string;
  storage: 'local' | 'r2';
  key: string;
  bucket?: string;
  sha256: string;
}
const hash = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const invalidImage = () =>
  new BadRequestException({ error: 'logo_invalid_image' });
const invalidReference = () =>
  new UnprocessableEntityException({ error: 'invoice_logo_invalid_reference' });
function bounds(width: number, height: number) {
  if (
    !width ||
    !height ||
    width > 2048 ||
    height > 2048 ||
    width * height > 4_000_000
  )
    throw invalidImage();
}

/** Validate actual image structure before any storage write or PDF decoder. */
export function validateInvoiceLogo(bytes: Buffer, mime?: string): ImageMime {
  if (bytes.length > INVOICE_LOGO_MAX_BYTES)
    throw new PayloadTooLargeException({ error: 'logo_too_large' });
  try {
    let actual: ImageMime;
    if (bytes.subarray(0, 8).equals(pngSignature)) {
      validatePng(bytes);
      actual = 'image/png';
    } else if (bytes.readUInt16BE(0) === 0xffd8) {
      validateJpeg(bytes);
      actual = 'image/jpeg';
    } else throw invalidImage();
    if (mime !== undefined && mime !== actual) throw invalidImage();
    return actual;
  } catch {
    throw invalidImage();
  }
}

function validatePng(bytes: Buffer) {
  let offset = 8,
    width = 0,
    height = 0,
    channels = 0;
  let seenHeader = false,
    ended = false,
    seenPalette = false,
    seenTransparency = false;
  let paletteEntries = 0;
  const compressed: Buffer[] = [];
  let color = -1;
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 12 + size;
    if (end > bytes.length) throw invalidImage();
    // ASCII decoding masks high bits; PDFKit does not. Validate original bytes
    // so both parsers recognize exactly the same chunks (reserved bit is zero).
    const kind = bytes.toString('latin1', offset + 4, offset + 8);
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(kind)) throw invalidImage();
    const data = bytes.subarray(offset + 8, end - 4);
    if (
      crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)
    )
      throw invalidImage();
    if (!seenHeader && kind !== 'IHDR') throw invalidImage();
    if (kind === 'IHDR') {
      if (seenHeader || size !== 13) throw invalidImage();
      seenHeader = true;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bounds(width, height);
      color = data[9];
      channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[
        color
      ];
      // Restrict to the non-interlaced 8-bit PNG variants used for logos.
      // This also keeps PDFKit's alpha decoder bounded and deterministic.
      if (!channels || data[8] !== 8 || data[10] || data[11] || data[12])
        throw invalidImage();
    } else if (kind === 'PLTE') {
      if (seenPalette || compressed.length || !size || size % 3 || size > 768)
        throw invalidImage();
      seenPalette = true;
      paletteEntries = size / 3;
    } else if (kind === 'tRNS') {
      if (
        seenTransparency ||
        compressed.length ||
        !(
          (color === 0 && size === 2) ||
          (color === 2 && size === 6) ||
          (color === 3 && seenPalette && size > 0 && size <= paletteEntries)
        )
      )
        throw invalidImage();
      // PNG encodes these samples as 16-bit even for our supported 8-bit images.
      if (color !== 3) {
        for (let i = 0; i < size; i += 2) {
          if (data[i] !== 0) throw invalidImage();
        }
      }
      seenTransparency = true;
    } else if (kind === 'IDAT') {
      if (color === 3 && !seenPalette) throw invalidImage();
      compressed.push(data);
    } else if (kind === 'IEND') {
      if (size || end !== bytes.length) throw invalidImage();
      ended = true;
      break;
    } else if (
      kind === 'acTL' ||
      kind === 'fcTL' ||
      kind === 'fdAT' ||
      /^[A-Z]/.test(kind)
    ) {
      throw invalidImage();
    }
    offset = end;
  }
  if (!ended || !compressed.length) throw invalidImage();
  const rowLength = width * channels + 1;
  const raw = inflateSync(Buffer.concat(compressed), {
    maxOutputLength: rowLength * height,
  });
  if (raw.length !== rowLength * height) throw invalidImage();
  for (let row = 0; row < height; row++) {
    if (raw[row * rowLength] > 4) throw invalidImage();
  }
}

/** A logo prints at 600 dots per inch, more than any office printer shows. A
 * larger image only makes every invoice heavier. */
const LOGO_DOTS_PER_POINT = 600 / 72;

/** The decoder copy of a PNG in the size the invoice prints it. */
function pngForInvoice(bytes: Buffer): Buffer {
  const clean = pngForRendering(bytes);
  const width = clean.readUInt32BE(16);
  const height = clean.readUInt32BE(20);
  const scale = Math.min(
    (LOGO_BOX[0] * LOGO_DOTS_PER_POINT) / width,
    (LOGO_BOX[1] * LOGO_DOTS_PER_POINT) / height,
  );
  if (scale >= 1) return clean;
  const small = resize(
    PNG.sync.read(clean, { checkCRC: true }),
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  );
  let opaque = true;
  for (let i = 3; opaque && i < small.data.length; i += 4)
    opaque = small.data[i] === 255;
  return PNG.sync.write(small as PNG, {
    colorType: opaque ? 2 : 6,
    inputColorType: 6,
    inputHasAlpha: true,
    bitDepth: 8,
  });
}

/** Drop text metadata only from the decoder copy; keep stored originals intact.
 * PDFKit's PNG decoder expands tEXt bytes into call arguments, which can overflow
 * its stack for otherwise valid images. Text metadata does not affect pixels. */
function pngForRendering(bytes: Buffer): Buffer {
  const chunks = [bytes.subarray(0, 8)];
  let hasTransparency = false;
  for (let offset = 8; offset < bytes.length;) {
    const end = offset + 12 + bytes.readUInt32BE(offset);
    const kind = bytes.toString('latin1', offset + 4, offset + 8);
    if (kind === 'tRNS') hasTransparency = true;
    if (kind !== 'tEXt') chunks.push(bytes.subarray(offset, end));
    offset = end;
  }
  const clean = Buffer.concat(chunks);
  if (!hasTransparency) return clean;
  // PNG tRNS uses 16-bit color keys or palette alpha entries. PDFKit's decoder
  // misreads these variants, so give it explicit RGBA instead. Size, dimensions,
  // scanlines and CRCs have already been checked before either decoder runs.
  return PNG.sync.write(PNG.sync.read(clean, { checkCRC: true }), {
    colorType: 6,
    inputColorType: 6,
    inputHasAlpha: true,
    bitDepth: 8,
  });
}

/** JPEG is embedded by PDFKit, not raster-decoded. Check marker lengths,
 * supported SOF dimensions and a complete scan through EOI; reject trailers. */
function validateJpeg(bytes: Buffer) {
  let offset = 2,
    framed = false,
    scanned = false,
    quantized = false,
    huffman = false;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) throw invalidImage();
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      if (
        !framed ||
        !scanned ||
        !quantized ||
        !huffman ||
        offset !== bytes.length
      )
        throw invalidImage();
      return;
    }
    if (marker === 0 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7))
      throw invalidImage();
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) throw invalidImage();
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (framed || length < 11 || bytes[offset + 2] !== 8)
        throw invalidImage();
      bounds(bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3));
      const components = bytes[offset + 7];
      if (![1, 3, 4].includes(components) || length !== 8 + 3 * components)
        throw invalidImage();
      framed = true;
    } else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4].includes(marker)) {
      throw invalidImage();
    }
    if (marker === 0xdb) quantized = length >= 67;
    if (marker === 0xc4) huffman = length >= 19;
    offset += length;
    if (marker === 0xda) {
      if (!framed || length < 8) throw invalidImage();
      const start = offset;
      while (offset < bytes.length) {
        if (bytes[offset] !== 0xff) {
          offset++;
          continue;
        }
        const next = bytes[offset + 1];
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) {
          offset += 2;
          continue;
        }
        break;
      }
      if (offset === start) throw invalidImage();
      scanned = true;
    }
  }
  throw invalidImage();
}

function parseReference(ref: string, tenant: string): LogoReference {
  try {
    if (ref.length > 1024 || !ref.startsWith(prefix)) throw invalidReference();
    // Older references end in an HMAC made with BETTER_AUTH_SECRET. It is not
    // checked: issued invoices must stay readable after that secret changes.
    // Only the upload route assigns references; tenant and SHA-256 below keep
    // out foreign and exchanged files.
    const [encoded, mac, ...rest] = ref.slice(prefix.length).split('.');
    if (
      rest.length ||
      !/^[A-Za-z0-9_-]+$/.test(encoded) ||
      (mac !== undefined && !digest.test(mac))
    )
      throw invalidReference();
    const value = JSON.parse(
      Buffer.from(encoded, 'base64url').toString(),
    ) as LogoReference;
    if (
      !uuid.test(value.tenant) ||
      value.tenant !== tenant ||
      !uuid.test(value.key) ||
      !digest.test(value.sha256) ||
      !['local', 'r2'].includes(value.storage)
    )
      throw invalidReference();
    if (
      value.storage === 'r2' &&
      (typeof value.bucket !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(value.bucket))
    )
      throw invalidReference();
    return value;
  } catch {
    throw invalidReference();
  }
}
async function storagePath(ref: LogoReference): Promise<string> {
  if (ref.storage === 'r2') {
    const config = validateDocumentStorageConfig();
    if (config.mode !== 'r2' || config.bucket !== ref.bucket)
      throw invalidReference();
    return `r2://${ref.bucket}/${ref.tenant}/${ref.key}`;
  }
  // Never accept the upload caller's absolute path. Rebuild from a UUID inside
  // the operator's configured root; realpath rejects escapes, read uses NOFOLLOW.
  const root = await realpath(process.env.UPLOAD_DIR ?? '/data/uploads');
  const path = join(root, ref.key);
  if ((await realpath(path)) !== path) throw invalidReference();
  return path;
}

/** Only trusted uploads produce references. Original bytes and prior versions
 * remain immutable. Failed readback/DB writes may leave an unreferenced object,
 * never delete an existing version that a historical invoice could require. */
export async function storeInvoiceLogo(
  bytes: Buffer,
  mime: string,
): Promise<string> {
  const tenant = tenantId();
  if (!uuid.test(tenant)) throw invalidReference();
  validateInvoiceLogo(bytes, mime);
  try {
    // Prove conversion succeeds before accepting an immutable upload.
    if (mime === 'image/png') pngForRendering(bytes);
  } catch {
    throw invalidImage();
  }
  try {
    const path = await putDocumentOriginal(bytes, tenant);
    const config = validateDocumentStorageConfig();
    const ref: LogoReference = {
      tenant,
      storage: config.mode,
      key: basename(path),
      sha256: hash(bytes),
    };
    if (config.mode === 'r2') {
      ref.bucket = config.bucket;
      if (path !== `r2://${ref.bucket}/${tenant}/${ref.key}`)
        throw invalidReference();
    } else if (
      path !== resolve(process.env.UPLOAD_DIR ?? '/data/uploads', ref.key)
    )
      throw invalidReference();
    if (!uuid.test(ref.key)) throw invalidReference();
    const verified = await readDocumentOriginal(
      await storagePath(ref),
      tenant,
      INVOICE_LOGO_MAX_BYTES,
    );
    if (!verified.equals(bytes)) throw new Error('Logo readback mismatch');
    return prefix + Buffer.from(JSON.stringify(ref)).toString('base64url');
  } catch {
    throw new ServiceUnavailableException({ error: 'logo_upload_failed' });
  }
}

/** Shared original reader for downloads and rendering. Legacy paths/URLs are
 * inert. A configured v1 logo must pass tenant, image and hash checks;
 * return its exact stored bytes, never a decoder-specific representation. */
export async function loadInvoiceLogoOriginal(
  snapshot: Record<string, unknown>,
): Promise<{ bytes: Buffer; mime: ImageMime } | undefined> {
  const path = snapshot.logo_path;
  if (path === undefined || path === null || path === '') return undefined;
  if (typeof path !== 'string') throw invalidReference();
  if (!path.startsWith('invoice-logo:')) return undefined;
  const tenant = tenantId();
  const ref = parseReference(path, tenant);
  try {
    const bytes = await readDocumentOriginal(
      await storagePath(ref),
      tenant,
      INVOICE_LOGO_MAX_BYTES,
    );
    const mime = validateInvoiceLogo(bytes);
    if (hash(bytes) !== ref.sha256) throw invalidReference();
    return { bytes, mime };
  } catch {
    throw new UnprocessableEntityException({
      error: 'invoice_logo_unavailable',
    });
  }
}

/** Print copies of the last used logos. A reference names one tenant and one
 * hash, so what it stands for never changes. */
const printCopies = new Map<string, Buffer>();
const PRINT_COPIES = 50;

/** Decoder transformations belong only to rendering, never original downloads.
 * Invalid configured logos abort generation rather than silently disappearing. */
export async function loadInvoiceLogo(
  snapshot: Record<string, unknown>,
): Promise<Buffer | undefined> {
  const key = `${tenantId()} ${String(snapshot.logo_path)}`;
  const known = printCopies.get(key);
  if (known) return known;
  const original = await loadInvoiceLogoOriginal(snapshot);
  if (!original) return undefined;
  let copy: Buffer;
  try {
    copy =
      original.mime === 'image/png'
        ? pngForInvoice(original.bytes)
        : original.bytes;
  } catch {
    throw new UnprocessableEntityException({
      error: 'invoice_logo_unavailable',
    });
  }
  if (printCopies.size >= PRINT_COPIES) printCopies.clear();
  printCopies.set(key, copy);
  return copy;
}
