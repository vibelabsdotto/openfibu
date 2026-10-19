import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ApiError, UsageError, connect, request, requestBytes, upload } from './client.mjs';

const MAX_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');
const ownCompanyMessage = 'Ein Firmenlogo ist nur für einen Firmenkontakt mit Typ own zulässig.';

/** Bound the read before allocating; the exact checked bytes are uploaded. */
function readLogo(filePath) {
  if (typeof filePath !== 'string' || !filePath) throw new UsageError('--logo-path benötigt einen lokalen PNG- oder JPEG-Dateipfad.');
  let fd;
  let bytes;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new UsageError('Der Logo-Pfad muss auf eine reguläre Datei zeigen.');
    if (stat.size > MAX_BYTES) throw new UsageError('Das Firmenlogo darf höchstens 2 MB haben, also 2097152 Bytes.');
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > MAX_BYTES) throw new UsageError('Das Firmenlogo darf höchstens 2 MB haben, also 2097152 Bytes.');
    bytes = buffer.subarray(0, size);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(error.code === 'ENOENT' ? 'Die Logo-Datei wurde nicht gefunden. Dateipfad prüfen.' : 'Die Logo-Datei kann nicht gelesen werden. Dateipfad und Zugriffsrechte prüfen.');
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  // Full image/decoder validation remains server-owned. Do not trust extensions.
  const mimeType = bytes.subarray(0, 8).equals(PNG_SIGNATURE) ? 'image/png' : bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg' : undefined;
  if (!mimeType) throw new UsageError('Das Firmenlogo muss eine PNG- oder JPEG-Bilddatei sein. Die Dateiendung allein genügt nicht.');
  return { filePath, fileBytes: bytes, mimeType };
}

function contactFrom(data, id) {
  const contact = data?.contact ?? data;
  if (typeof contact?.id !== 'string' || contact.id.toLowerCase() !== id.toLowerCase()) throw new UsageError('Die API-Antwort bestätigt nicht den angeforderten Kontakt.');
  return contact;
}

function isOwnCompany(contact) {
  return contact.entity_type === 'company' && Array.isArray(contact.types) && contact.types.includes('own');
}

function sameDetails(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const key of keys) {
    if (['logo_path', 'contact_id', 'tenant_id'].includes(key)) continue;
    // A first logo may create company_details with previously absent empty fields.
    if (!isDeepStrictEqual(before?.[key] ?? '', after?.[key] ?? '')) return false;
  }
  return true;
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export async function uploadContactLogo(args, id) {
  const file = readLogo(args['logo-path']);
  const { url, key } = connect(args.instance);
  const path = `/v1/contacts/${encodeURIComponent(id)}`;
  const before = contactFrom(await request(url, { path, token: key }), id);
  if (!isOwnCompany(before)) throw new UsageError(ownCompanyMessage);

  let uploaded;
  try {
    uploaded = await upload(url, { path: `${path}/logo`, token: key, ...file });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.body?.error === 'logo_own_company_required') error.message = ownCompanyMessage;
      else if (error.body?.error === 'logo_invalid_image') error.message = 'Die Datei ist kein unterstütztes PNG-/JPEG-Bild oder beschädigt. Bildgrenzen: höchstens 2048 Pixel je Seite und 4000000 Pixel insgesamt; PNG mit 8 Bit, ohne Interlacing oder Animation.';
      else if (['logo_jpeg_too_large', 'logo_dimensions_too_large', 'logo_resize_busy', 'logo_resize_failed'].includes(error.body?.error) && error.body?.message) error.message = error.body.message;
      else if (error.status === 413 || error.body?.error === 'logo_too_large') error.message = 'Das Firmenlogo darf höchstens 2 MB haben, also 2097152 Bytes.';
      // 503 logo_resize_failed stored nothing; the outcome is known.
      if ((error.status === 0 || error.status >= 500 || error.body?.error === 'invalid_response') && error.body?.error !== 'logo_resize_failed') error.message += ` Logo-Upload-Ausgang unklar. contact show --id ${id} --json und die Logo-Bytes zurücklesen; nicht blind erneut hochladen.`;
    }
    throw error;
  }

  try {
    const saved = contactFrom(uploaded, id);
    const data = await request(url, { path, token: key });
    const after = contactFrom(data, id);
    if (!isOwnCompany(after) || typeof after.company_details?.logo_path !== 'string' || !after.company_details.logo_path || after.company_details.logo_path !== saved.company_details?.logo_path) throw new UsageError('Das gespeicherte Firmenlogo wurde nicht unverändert zurückgelesen.');
    if (!sameDetails(before.company_details, after.company_details)) throw new UsageError('Die übrigen Firmendetails haben sich während des Logoauftrags geändert. Keine automatische Wiederherstellung.');
    const bytes = await requestBytes(url, { path: `${path}/logo`, token: key });
    // An oversized PNG is stored as a scaled-down copy; then only the reference is compared.
    if (uploaded?.logo_resized === true) return { ...data, logo_resized: true };
    if (bytes.length !== file.fileBytes.length || digest(bytes) !== digest(file.fileBytes)) throw new UsageError('Die zurückgelesenen Logo-Bytes stimmen nicht mit der Datei überein, SHA-256-Prüfung fehlgeschlagen.');
    return data;
  } catch (error) {
    error.message += ` Der Logoauftrag wurde gesendet, die vollständige Rücklesung ist aber nicht bestätigt. contact show --id ${id} --json prüfen; nicht blind erneut hochladen.`;
    throw error;
  }
}
