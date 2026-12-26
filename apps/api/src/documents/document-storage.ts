import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, mkdir, unlink, realpath } from 'node:fs/promises';
import { isAbsolute, resolve, relative, sep } from 'node:path';
import { tenantId } from '../common/tenant';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const defaultLimit = 25 * 1024 * 1024;

export function validateDocumentStorageConfig() {
  const mode = process.env.DOCUMENT_STORAGE ?? 'local';
  if (mode !== 'local' && mode !== 'r2')
    throw new Error('Invalid DOCUMENT_STORAGE');
  if (mode === 'local') return { mode } as const;
  const endpoint = process.env.R2_ENDPOINT;
  const bucket = process.env.R2_BUCKET;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId?.trim() || !secretAccessKey?.trim())
    throw new Error('Incomplete R2 document storage configuration');
  const url = new URL(endpoint);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
  )
    throw new Error('Invalid R2 document storage configuration');
  return { mode, endpoint, bucket, accessKeyId, secretAccessKey } as const;
}

/** One client per process: its connections stay open between requests. */
let shared: { key: string; bucket: string; client: S3Client } | undefined;
function r2() {
  const config = validateDocumentStorageConfig();
  if (config.mode !== 'r2')
    throw new Error('R2 document storage is not configured');
  const key = JSON.stringify(config);
  if (shared?.key === key) return shared;
  shared?.client.destroy();
  shared = {
    key,
    bucket: config.bucket,
    client: new S3Client({
      region: 'auto',
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: true,
      maxAttempts: 3,
    }),
  };
  return shared;
}
function keyFor(path: string, bucket: string, tenant: string): string {
  if (!uuid.test(tenant)) throw new Error('Invalid document tenant');
  const prefix = `r2://${bucket}/${tenant}/`;
  if (!path.startsWith(prefix) || !uuid.test(path.slice(prefix.length)))
    throw new Error('Invalid document object reference');
  return `${tenant}/${path.slice(prefix.length)}`;
}
function localPath(path: string): string {
  if (
    !isAbsolute(path) ||
    path.includes('\\') ||
    path.includes('\0') ||
    path.split('/').some((part) => part === '.' || part === '..')
  )
    throw new Error('Invalid document local reference');
  return path;
}
async function legacyPath(path: string): Promise<string> {
  localPath(path);
  const config = validateDocumentStorageConfig();
  // In R2 deployments only the retained upload volume may supply legacy files.
  if (config.mode === 'r2') {
    const root = await realpath(process.env.UPLOAD_DIR ?? '/data/uploads');
    const actual = await realpath(path);
    const suffix = relative(root, actual);
    if (
      !suffix ||
      suffix === '..' ||
      suffix.startsWith(`..${sep}`) ||
      isAbsolute(suffix)
    )
      throw new Error('Invalid legacy document reference');
    return path;
  }
  return path;
}
function checkSize(size: number, max: number) {
  if (size > max) throw new RangeError('document_original_too_large');
}

/** New uploads have opaque immutable keys. Never delete after a failed R2 put:
 * a conditional collision does not establish ownership of that object. */
export async function putDocumentOriginal(
  bytes: Buffer,
  tenant = tenantId(),
  maxBytes = 10 * 1024 * 1024,
): Promise<string> {
  checkSize(bytes.length, maxBytes);
  const config = validateDocumentStorageConfig();
  if (config.mode === 'local') {
    const dir = process.env.UPLOAD_DIR ?? '/data/uploads';
    await mkdir(dir, { recursive: true });
    const path = resolve(dir, randomUUID());
    // Exclusive open proves this request owns the file, even if a later write
    // fails midway. A collision/open failure must never unlink another file.
    const file = await open(path, 'wx', 0o600);
    try {
      try {
        await file.writeFile(bytes);
        await file.datasync();
      } finally {
        await file.close();
      }
    } catch (error) {
      await unlink(path);
      throw error;
    }
    return path;
  }
  const { client, bucket } = r2();
  const path = `r2://${bucket}/${tenant}/${randomUUID()}`;
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: keyFor(path, bucket, tenant),
      Body: bytes,
      IfNoneMatch: '*',
      ContentType: 'application/octet-stream',
    }),
  );
  return path;
}

/** The storage answered that it has no such file, or the reference can never
 * name one. Everything else, such as a refused login, is a failure. */
export function isMissingOriginal(error: unknown): boolean {
  const { code, $metadata } = error as {
    code?: unknown;
    $metadata?: { httpStatusCode?: number };
  };
  if ($metadata) return $metadata.httpStatusCode === 404;
  if (code !== undefined) return code === 'ENOENT' || code === 'ELOOP';
  return error instanceof Error && !/timeout/i.test(error.name);
}

/** Asks the object storage for a file that cannot exist. Throws unless it
 * answers; a local directory needs no question. */
export async function probeDocumentStorage(): Promise<void> {
  if (validateDocumentStorageConfig().mode === 'local') return;
  const { client, bucket } = r2();
  try {
    await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: `probe/${randomUUID()}` }),
    );
  } catch (error) {
    if (!isMissingOriginal(error)) throw error;
  }
}

/** Buffered, bounded original reads. No R2 reference ever falls back to disk. */
export async function readDocumentOriginal(
  path: string,
  tenant?: string,
  maxBytes = defaultLimit,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new RangeError('Invalid original size limit');
  if (!path.startsWith('r2:')) {
    const file = await open(
      await legacyPath(path),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new Error('Document original is not a file');
      checkSize(stat.size, maxBytes);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        const bytes = Buffer.from(chunk as Uint8Array);
        size += bytes.length;
        checkSize(size, maxBytes);
        chunks.push(bytes);
      }
      return Buffer.concat(chunks);
    } finally {
      await file.close();
    }
  }
  const { client, bucket } = r2();
  const result = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: keyFor(path, bucket, tenant ?? tenantId()),
    }),
  );
  if (!result.Body) throw new Error('Document original body missing');
  const body = result.Body as AsyncIterable<Uint8Array> & {
    destroy?: () => void;
  };
  try {
    checkSize(result.ContentLength ?? 0, maxBytes);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of body) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      checkSize(size, maxBytes);
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  } finally {
    body.destroy?.();
  }
}

/** Only used to roll back this request's successfully created, unrecorded object. */
export async function deleteDocumentOriginal(
  path: string,
  tenant = tenantId(),
): Promise<void> {
  if (!path.startsWith('r2:')) {
    await unlink(await legacyPath(path));
    return;
  }
  const { client, bucket } = r2();
  await client.send(
    new DeleteObjectCommand({
      Bucket: bucket,
      Key: keyFor(path, bucket, tenant),
    }),
  );
}
