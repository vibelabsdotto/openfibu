import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  open,
  mkdir,
  rename,
  unlink,
  realpath,
} from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  resolve,
  relative,
  sep,
} from 'node:path';
import { tenantId } from '../common/tenant';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const defaultLimit = 25 * 1024 * 1024;
export const uploadDir = () => process.env.UPLOAD_DIR ?? '/data/uploads';

export const bucketName = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** What an operator has to know about the storage, in words for the log. */
export class DocumentStorageError extends Error {
  constructor(
    message: string,
    /** The settings may be right, the storage only does not answer now. */
    readonly temporary = false,
  ) {
    super(message);
  }
}

export function validateDocumentStorageConfig() {
  const mode = process.env.DOCUMENT_STORAGE || 'local';
  if (mode === 'local') return { mode } as const;
  if (mode !== 's3' && mode !== 'r2')
    throw new DocumentStorageError(
      'DOCUMENT_STORAGE muss „local“ oder „s3“ sein.',
    );
  return bucketConfig(mode);
}
type ObjectConfig = ReturnType<typeof bucketConfig>;
function bucketConfig(mode: 's3' | 'r2') {
  // R2 is one S3 provider. Its own names are older and stay valid.
  const prefix = mode === 's3' ? 'S3' : 'R2';
  const missing: string[] = [];
  const value = (name: string) => {
    const found = process.env[`${prefix}_${name}`]?.trim();
    if (!found) missing.push(`${prefix}_${name}`);
    return found ?? '';
  };
  const config = {
    mode,
    prefix,
    endpoint: value('ENDPOINT'),
    region: mode === 's3' ? value('REGION') : 'auto',
    bucket: value('BUCKET'),
    accessKeyId: value('ACCESS_KEY_ID'),
    secretAccessKey: value('SECRET_ACCESS_KEY'),
  } as const;
  if (missing.length)
    throw new DocumentStorageError(
      `Für den Belegspeicher fehlt: ${missing.join(', ')}.`,
    );
  const url = URL.canParse(config.endpoint) && new URL(config.endpoint);
  if (
    !url ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new DocumentStorageError(
      `${prefix}_ENDPOINT ist nur die Adresse des Anbieters mit https:// davor. Der Name des Buckets gehört in ${prefix}_BUCKET.`,
    );
  if (!bucketName.test(config.bucket))
    throw new DocumentStorageError(
      `${prefix}_BUCKET ist kein gültiger Name für einen Bucket.`,
    );
  return config;
}
/** The bucket files can lie in. With DOCUMENT_STORAGE=local it is the former
 * one: its files stay readable as long as its values are set. */
function readableBucket(): ObjectConfig | undefined {
  const config = validateDocumentStorageConfig();
  if (config.mode !== 'local') return config;
  const former = (['s3', 'r2'] as const).find((mode) =>
    process.env[`${mode.toUpperCase()}_BUCKET`]?.trim(),
  );
  return former && bucketConfig(former);
}

/** One client per process: its connections stay open between requests. */
let shared:
  | {
      key: string;
      config: ObjectConfig;
      client: S3Client;
      /** Off once the provider has refused to write under a condition. */
      conditional: boolean;
    }
  | undefined;
function objects() {
  const config = readableBucket();
  if (!config) throw new Error('Object storage is not configured');
  const key = JSON.stringify(config);
  if (shared?.key === key) return shared;
  shared?.client.destroy();
  shared = {
    key,
    config,
    conditional: true,
    client: new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: true,
      maxAttempts: 3,
      // The signature already covers the SHA-256 of every upload. The extra
      // CRC32 is an AWS addition that other providers need not know.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    }),
  };
  return shared;
}
const isObject = (path: string) => /^(?:r2|s3):/.test(path);
/** What stays the same when a file moves: its tenant and its name. The bucket
 * in the reference only tells where the file was put first. */
function keyFor(path: string, tenant: string): string {
  if (!uuid.test(tenant)) throw new Error('Invalid document tenant');
  const [bucket, owner, name, ...rest] = path.slice('s3://'.length).split('/');
  if (
    !/^(?:r2|s3):\/\//.test(path) ||
    !bucketName.test(bucket) ||
    owner !== tenant ||
    !uuid.test(name) ||
    rest.length
  )
    throw new Error('Invalid document object reference');
  return `${tenant}/${name}`;
}
/** Where a file lies on disk, if it does. */
const diskPath = (path: string, tenant: () => string) =>
  isObject(path)
    ? resolve(uploadDir(), basename(keyFor(path, tenant())))
    : localPath(path);
/** Files that old versions named themselves have no place in a bucket. */
function objectKey(path: string, tenant: string): string | undefined {
  if (isObject(path)) return keyFor(path, tenant);
  const name = basename(path);
  return uuid.test(tenant) && uuid.test(name) ? `${tenant}/${name}` : undefined;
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
  // With a bucket only the retained upload volume may supply older files.
  if (config.mode !== 'local') {
    const root = await realpath(uploadDir());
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

/** New uploads have opaque immutable keys. Never delete after a failed put:
 * a conditional collision does not establish ownership of that object. */
export async function putDocumentOriginal(
  bytes: Buffer,
  tenant = tenantId(),
  maxBytes = 10 * 1024 * 1024,
): Promise<string> {
  checkSize(bytes.length, maxBytes);
  const config = validateDocumentStorageConfig();
  if (config.mode === 'local') {
    const dir = uploadDir();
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
  const path = `${config.mode}://${config.bucket}/${tenant}/${randomUUID()}`;
  await putObject(keyFor(path, tenant), bytes);
  return path;
}

async function putObject(key: string, bytes: Buffer): Promise<void> {
  const store = objects();
  const input = {
    Bucket: store.config.bucket,
    Key: key,
    Body: bytes,
    ContentType: 'application/octet-stream',
  };
  if (store.conditional)
    try {
      await store.client.send(
        new PutObjectCommand({ ...input, IfNoneMatch: '*' }),
      );
      return;
    } catch (error) {
      if (![400, 501].includes(httpStatus(error) ?? 0)) throw error;
    }
  // Backblaze and versioned buckets at Hetzner refuse the condition itself.
  // The key is a random UUID that is not in use, so nothing gets overwritten.
  await store.client.send(new PutObjectCommand(input));
  store.conditional = false;
}

const httpStatus = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;

/** The storage answered that it has no such file, or the reference can never
 * name one. Everything else, such as a refused login, is a failure. */
export function isMissingOriginal(error: unknown): boolean {
  if (error instanceof DocumentStorageError) return false;
  const { code, name, $metadata } = error as {
    code?: unknown;
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  if ($metadata)
    return $metadata.httpStatusCode === 404 && name !== 'NoSuchBucket';
  if (code !== undefined) return code === 'ENOENT' || code === 'ELOOP';
  return error instanceof Error && !/timeout/i.test(error.name);
}

/** Files of the check lie apart from those of every tenant. */
const CHECK_TENANT = '00000000-0000-0000-0000-000000000000';
const CHECK_MS = 20_000;

/** Writes, reads and deletes a small file the way documents are stored.
 * Throws a DocumentStorageError that says what to correct. */
export async function checkDocumentStorage(): Promise<void> {
  validateDocumentStorageConfig();
  const content = Buffer.from('OpenFibu');
  const roundTrip = async () => {
    const path = await putDocumentOriginal(content, CHECK_TENANT);
    const read = await readDocumentOriginal(path, CHECK_TENANT);
    // A bucket may keep every file for a while. That is no fault.
    await deleteDocumentOriginal(path, CHECK_TENANT).catch(() => undefined);
    return read.equals(content);
  };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error(), { code: 'Timeout' })),
      CHECK_MS,
    );
  });
  try {
    if (await Promise.race([roundTrip(), late])) return;
  } catch (error) {
    throw explainStorageError(error);
  } finally {
    clearTimeout(timer);
  }
  throw new DocumentStorageError(
    'Der Belegspeicher gibt eine Testdatei verändert zurück.',
  );
}

/** Turns a failure of the disk or the bucket into words for the log. */
export function explainStorageError(error: unknown): DocumentStorageError {
  if (error instanceof DocumentStorageError) return error;
  // Only the disk reports errors with a path.
  const bucket = (error as NodeJS.ErrnoException).path
    ? undefined
    : readableBucket();
  return bucket ? bucketError(bucket, error) : folderError(error);
}

function folderError(error: unknown): DocumentStorageError {
  const { code = 'unbekannter Fehler' } = error as NodeJS.ErrnoException;
  return ['EACCES', 'EPERM', 'EROFS', 'ENOTDIR'].includes(code)
    ? new DocumentStorageError(
        `OpenFibu darf im Ordner für Belege nicht schreiben (${code}). Steht in .env DOCUMENTS_DIR, muss dieser Ordner unter Linux dem Benutzer 1000 gehören.`,
      )
    : new DocumentStorageError(
        `Im Ordner für Belege lässt sich gerade nichts speichern (${code}).`,
        true,
      );
}

function bucketError(
  { endpoint, bucket, prefix }: ObjectConfig,
  error: unknown,
): DocumentStorageError {
  const { code, name } = error as { code?: string; name?: string };
  const { host } = new URL(endpoint);
  const reason = code ?? name ?? 'unbekannter Fehler';
  const status = httpStatus(error) ?? 0;
  if (status === 404)
    return new DocumentStorageError(
      `Bei ${host} gibt es keinen Bucket „${bucket}“. Prüfe ${prefix}_BUCKET und ${prefix}_ENDPOINT.`,
    );
  if (status === 401 || status === 403)
    return new DocumentStorageError(
      `${host} lehnt den Zugang zum Bucket „${bucket}“ ab (${reason}). Prüfe ${prefix}_ACCESS_KEY_ID, ${prefix}_SECRET_ACCESS_KEY, ${prefix}_BUCKET und ${prefix}_ENDPOINT. Der Schlüssel muss in diesem Bucket lesen und schreiben dürfen.`,
    );
  if (status >= 300 && status < 500 && status !== 408 && status !== 429)
    return new DocumentStorageError(
      `${host} nimmt für den Bucket „${bucket}“ nichts an (${reason}). Prüfe ${prefix}_ENDPOINT${prefix === 'S3' ? ' und S3_REGION' : ''}.`,
    );
  return new DocumentStorageError(
    `Der Belegspeicher ${host} antwortet gerade nicht (${reason}). Bis er erreichbar ist, lassen sich Belege weder speichern noch öffnen. Bleibt das so, prüfe ${prefix}_ENDPOINT.`,
    true,
  );
}

/** Buffered, bounded original reads: from the disk or, if the file is not
 * there, from the bucket. So every file stays readable before, during and after
 * a move, whatever its reference says. */
export async function readDocumentOriginal(
  path: string,
  tenant?: string,
  maxBytes = defaultLimit,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
    throw new RangeError('Invalid original size limit');
  const owner = () => tenant ?? tenantId();
  try {
    return await readFile(diskPath(path, owner), maxBytes);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ENOENT' && code !== 'ELOOP') throw error;
    const key = readableBucket() && objectKey(path, owner());
    if (!key) throw error;
    return readObject(key, maxBytes);
  }
}

async function readFile(path: string, maxBytes: number): Promise<Buffer> {
  const file = await open(
    await legacyPath(path),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error('Document original is not a file');
    checkSize(stat.size, maxBytes);
    return await collect(file.createReadStream({ autoClose: false }), maxBytes);
  } finally {
    await file.close();
  }
}

async function readObject(key: string, maxBytes: number): Promise<Buffer> {
  const { client, config } = objects();
  const result = await client.send(
    new GetObjectCommand({ Bucket: config.bucket, Key: key }),
  );
  if (!result.Body) throw new Error('Document original body missing');
  const body = result.Body as AsyncIterable<Uint8Array> & {
    destroy?: () => void;
  };
  try {
    checkSize(result.ContentLength ?? 0, maxBytes);
    return await collect(body, maxBytes);
  } finally {
    body.destroy?.();
  }
}

async function collect(
  stream: AsyncIterable<unknown>,
  maxBytes: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    checkSize(size, maxBytes);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

/** The place of one file in the storage that DOCUMENT_STORAGE names now, under
 * the name it already has. Undefined if a bucket cannot hold that name. */
export function currentPlace(path: string, tenant: string) {
  if (validateDocumentStorageConfig().mode === 'local') {
    const file = diskPath(path, () => tenant);
    return {
      exists: () =>
        access(file).then(
          () => true,
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return false;
            throw error;
          },
        ),
      read: () => readFile(file, defaultLimit),
      // The name appears only once the whole file is there. A run that was cut
      // off leaves a partial one behind that the next run replaces.
      write: async (bytes: Buffer) => {
        await mkdir(dirname(file), { recursive: true });
        const partial = await open(`${file}.partial`, 'w', 0o600);
        try {
          await partial.writeFile(bytes);
          await partial.datasync();
        } finally {
          await partial.close();
        }
        await rename(`${file}.partial`, file);
      },
    };
  }
  const key = objectKey(path, tenant);
  if (!key) return undefined;
  const { client, config } = objects();
  return {
    exists: () =>
      client
        .send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }))
        .then(
          () => true,
          (error: unknown) => {
            // AWS answers 403 for a missing file if the key may not list files.
            if ([403, 404].includes(httpStatus(error) ?? 0)) return false;
            throw error;
          },
        ),
    read: () => readObject(key, defaultLimit),
    write: (bytes: Buffer) => putObject(key, bytes),
  };
}

/** Only used to roll back this request's successfully created, unrecorded object. */
export async function deleteDocumentOriginal(
  path: string,
  tenant = tenantId(),
): Promise<void> {
  if (!isObject(path)) {
    await unlink(await legacyPath(path));
    return;
  }
  const {
    client,
    config: { bucket, mode },
  } = objects();
  if (!path.startsWith(`${mode}://${bucket}/`))
    throw new Error('Invalid document object reference');
  await client.send(
    new DeleteObjectCommand({ Bucket: bucket, Key: keyFor(path, tenant) }),
  );
}
