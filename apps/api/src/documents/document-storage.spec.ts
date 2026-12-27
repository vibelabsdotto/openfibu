import { Readable } from 'node:stream';
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import * as storage from './document-storage';

const tenant = '11111111-1111-4111-8111-111111111111';
const uuid = '22222222-2222-4222-8222-222222222222';
const ref = `r2://smoke-documents/${tenant}/${uuid}`;
const env = {
  DOCUMENT_STORAGE: 'r2',
  R2_ENDPOINT: 'https://abc.r2.cloudflarestorage.com',
  R2_BUCKET: 'smoke-documents',
  R2_ACCESS_KEY_ID: 'test-key',
  R2_SECRET_ACCESS_KEY: 'test-secret',
};

describe('private document storage', () => {
  const previous = { ...process.env };
  const send = jest.spyOn(S3Client.prototype, 'send');
  beforeEach(() => {
    Object.assign(process.env, env);
    send.mockReset();
  });
  afterEach(() => {
    process.env = { ...previous };
  });
  afterAll(() => send.mockRestore());

  const s3 = (bucket: string, more: Record<string, string> = {}) =>
    Object.assign(process.env, {
      DOCUMENT_STORAGE: 's3',
      S3_ENDPOINT: 'https://fsn1.your-objectstorage.com',
      S3_REGION: 'fsn1',
      S3_BUCKET: bucket,
      S3_ACCESS_KEY_ID: 'key',
      S3_SECRET_ACCESS_KEY: 'secret',
      ...more,
    });
  const answer = (httpStatusCode: number, name: string) =>
    Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });

  it('stores at any S3 provider and still reads what the same bucket got as R2', async () => {
    s3('smoke-documents');
    send.mockResolvedValue({} as never);
    const path = await storage.putDocumentOriginal(Buffer.from('x'), tenant);
    expect(path).toMatch(new RegExp(`^s3://smoke-documents/${tenant}/`));
    const { config } = send.mock.contexts[0] as S3Client;
    expect(await config.region()).toBe('fsn1');
    expect(await config.endpoint?.()).toMatchObject({
      hostname: 'fsn1.your-objectstorage.com',
    });
    for (const known of [path, ref]) {
      send.mockResolvedValue({
        Body: Readable.from([Buffer.from('x')]),
      } as never);
      expect(await storage.readDocumentOriginal(known, tenant)).toEqual(
        Buffer.from('x'),
      );
    }
  });
  it.each([
    [{ S3_REGION: '', S3_BUCKET: ' ' }, 'S3_REGION, S3_BUCKET'],
    [{ S3_ENDPOINT: 'https://host.test/bucket' }, 'S3_BUCKET'],
    [{ S3_ENDPOINT: 'host.test' }, 'S3_ENDPOINT'],
    [{ S3_BUCKET: 'Meine Belege' }, 'S3_BUCKET'],
    [{ DOCUMENT_STORAGE: 'minio' }, 'DOCUMENT_STORAGE'],
  ])('names the setting to correct in %o', (wrong, named) => {
    s3('documents', wrong);
    expect(() => storage.validateDocumentStorageConfig()).toThrow(
      storage.DocumentStorageError,
    );
    expect(() => storage.validateDocumentStorageConfig()).toThrow(named);
  });
  it('writes without the condition where the provider refuses it, and remembers', async () => {
    s3('no-conditions');
    send.mockRejectedValueOnce(answer(501, 'NotImplemented') as never);
    send.mockResolvedValue({} as never);
    await storage.putDocumentOriginal(Buffer.from('x'), tenant);
    await storage.putDocumentOriginal(Buffer.from('y'), tenant);
    const inputs = send.mock.calls.map(
      ([command]) => (command as PutObjectCommand).input,
    );
    expect(inputs.map((input) => input.IfNoneMatch)).toEqual([
      '*',
      undefined,
      undefined,
    ]);
    expect(inputs[1].Key).toBe(inputs[0].Key);
  });
  it('never writes over a file the condition has found', async () => {
    s3('taken');
    send.mockRejectedValue(answer(412, 'PreconditionFailed') as never);
    await expect(
      storage.putDocumentOriginal(Buffer.from('x'), tenant),
    ).rejects.toThrow('PreconditionFailed');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([
    [answer(404, 'NoSuchBucket'), false, 'S3_BUCKET'],
    [answer(403, 'SignatureDoesNotMatch'), false, 'S3_SECRET_ACCESS_KEY'],
    // What R2 says to a key for one bucket if the bucket's name is wrong.
    [answer(403, 'AccessDenied'), false, 'S3_BUCKET und S3_ENDPOINT'],
    [answer(301, 'PermanentRedirect'), false, 'S3_REGION'],
    [answer(503, 'SlowDown'), true, 'SlowDown'],
    [
      Object.assign(new Error('x'), { code: 'ENOTFOUND' }),
      true,
      'fsn1.your-objectstorage.com',
    ],
  ])(
    'explains %s before the first document',
    async (error, temporary, named) => {
      s3('checked');
      send.mockRejectedValue(error as never);
      const problem = await storage.checkDocumentStorage().catch((e) => e);
      expect(problem).toBeInstanceOf(storage.DocumentStorageError);
      expect(problem).toMatchObject({
        temporary,
        message: expect.stringContaining(named),
      });
      expect(problem.message).not.toContain('secret');
    },
  );
  it('checks a folder with a file and leaves nothing behind', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'document-check-'));
    try {
      Object.assign(process.env, {
        DOCUMENT_STORAGE: 'local',
        UPLOAD_DIR: dir,
      });
      await storage.checkDocumentStorage();
      expect(await readdir(dir)).toEqual([]);
      await writeFile(join(dir, 'file'), '');
      process.env.UPLOAD_DIR = join(dir, 'file', 'uploads');
      await expect(storage.checkDocumentStorage()).rejects.toMatchObject({
        temporary: false,
        message: expect.stringContaining('DOCUMENTS_DIR'),
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('selects R2 and writes unique tenant keys conditionally, then reads and deletes privately', async () => {
    send.mockResolvedValue({} as never);
    const path = await storage.putDocumentOriginal(
      Buffer.from('original'),
      tenant,
    );
    expect(path).toMatch(
      new RegExp(`^r2://smoke-documents/${tenant}/[a-f0-9-]{36}$`),
    );
    const command = send.mock.calls[0][0] as PutObjectCommand;
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toMatchObject({
      Bucket: 'smoke-documents',
      Key: path.replace('r2://smoke-documents/', ''),
      IfNoneMatch: '*',
      Body: Buffer.from('original'),
    });
    send.mockResolvedValue({
      Body: Readable.from([Buffer.from('original')]),
      ContentLength: 8,
    } as never);
    expect(await storage.readDocumentOriginal(path, tenant)).toEqual(
      Buffer.from('original'),
    );
    expect(send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand);
    send.mockResolvedValue({} as never);
    await storage.deleteDocumentOriginal(path, tenant);
    expect(send.mock.calls[2][0]).toBeInstanceOf(DeleteObjectCommand);
  });
  it.each([
    `r2://smoke-documents/other/${uuid}`,
    `r2://smoke-documents/${uuid}/${uuid}`,
    `r2://smoke-documents/${tenant}/../${uuid}`,
    `r2://smoke-documents/${tenant}/%2e%2e`,
    `${ref}?url=x`,
    'https://evil.test/file',
    'r2:/bad',
    '/tmp/../etc/passwd',
  ])('rejects unsafe reference %s without any request', async (path) => {
    await expect(storage.readDocumentOriginal(path, tenant)).rejects.toThrow();
    await expect(
      storage.deleteDocumentOriginal(path, tenant),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('finds a file by tenant and name, wherever it lies now', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'document-moved-'));
    const moved = `s3://former-bucket/${tenant}/${uuid}`;
    const keys = () =>
      send.mock.calls.map(
        ([command]) => (command as GetObjectCommand).input.Key,
      );
    const inBucket = () =>
      send.mockResolvedValueOnce({
        Body: Readable.from([Buffer.from('bucket')]),
      } as never);
    try {
      process.env.UPLOAD_DIR = dir;
      // Into another bucket, and from the disk into a bucket.
      for (const path of [moved, join(dir, uuid)]) {
        inBucket();
        expect(await storage.readDocumentOriginal(path, tenant)).toEqual(
          Buffer.from('bucket'),
        );
      }
      // DOCUMENT_STORAGE is local again, the former bucket still set.
      process.env.DOCUMENT_STORAGE = 'local';
      inBucket();
      expect(await storage.readDocumentOriginal(moved, tenant)).toEqual(
        Buffer.from('bucket'),
      );
      expect(keys()).toEqual(Array(3).fill(`${tenant}/${uuid}`));
      // The disk holds it now, so the bucket is no longer asked.
      await writeFile(join(dir, uuid), 'disk');
      expect(await storage.readDocumentOriginal(moved, tenant)).toEqual(
        Buffer.from('disk'),
      );
      await rm(join(dir, uuid));
      for (const key of Object.keys(env))
        if (key.startsWith('R2_')) delete process.env[key];
      const gone = await storage
        .readDocumentOriginal(moved, tenant)
        .catch((error: unknown) => error);
      expect(storage.isMissingOriginal(gone)).toBe(true);
      expect(send).toHaveBeenCalledTimes(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('deletes only in the bucket that is set now', async () => {
    await expect(
      storage.deleteDocumentOriginal(
        `r2://production/${tenant}/${uuid}`,
        tenant,
      ),
    ).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('does not delete after conditional put collision or network failure', async () => {
    send.mockRejectedValue(new Error('PreconditionFailed') as never);
    await expect(
      storage.putDocumentOriginal(Buffer.from('x'), tenant),
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
  });
  it('bounds streamed bytes even when content length is dishonest', async () => {
    send.mockResolvedValue({
      Body: Readable.from([Buffer.alloc(4), Buffer.alloc(4)]),
      ContentLength: 1,
    } as never);
    await expect(
      storage.readDocumentOriginal(ref, tenant, 5),
    ).rejects.toBeInstanceOf(RangeError);
  });
  it('rejects symbolic-link originals in local mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'document-symlink-'));
    try {
      process.env.DOCUMENT_STORAGE = 'local';
      await writeFile(join(dir, 'original'), 'bytes');
      await symlink(join(dir, 'original'), join(dir, 'link'));
      await expect(
        storage.readDocumentOriginal(join(dir, 'link'), tenant),
      ).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('retains explicit local writes and legacy reads in R2 mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'document-storage-'));
    try {
      process.env.UPLOAD_DIR = dir;
      process.env.DOCUMENT_STORAGE = 'local';
      const path = await storage.putDocumentOriginal(
        Buffer.from('legacy'),
        tenant,
      );
      expect(await readFile(path)).toEqual(Buffer.from('legacy'));
      process.env.DOCUMENT_STORAGE = 'r2';
      expect(await storage.readDocumentOriginal(path, tenant)).toEqual(
        Buffer.from('legacy'),
      );
      await storage.deleteDocumentOriginal(path, tenant);
      await expect(readFile(path)).rejects.toThrow();
      await writeFile(join(dir, 'large'), Buffer.alloc(8));
      await expect(
        storage.readDocumentOriginal(join(dir, 'large'), tenant, 2),
      ).rejects.toBeInstanceOf(RangeError);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
