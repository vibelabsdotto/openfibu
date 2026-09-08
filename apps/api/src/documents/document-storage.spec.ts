import { Readable } from 'node:stream';
import { mkdtemp, readFile, rm, writeFile, symlink } from 'node:fs/promises';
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
  it.each(Object.keys(env).filter((key) => key !== 'DOCUMENT_STORAGE'))(
    'fails closed without %s',
    (key) => {
      delete process.env[key];
      expect(() => storage.validateDocumentStorageConfig()).toThrow();
    },
  );
  it('rejects unknown modes', () => {
    process.env.DOCUMENT_STORAGE = 'other';
    expect(() => storage.validateDocumentStorageConfig()).toThrow();
  });
  it.each([
    `r2://production/${tenant}/${uuid}`,
    `r2://smoke-documents/other/${uuid}`,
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
  it('does not delete after conditional put collision or network failure', async () => {
    send.mockRejectedValue(new Error('PreconditionFailed') as never);
    await expect(
      storage.putDocumentOriginal(Buffer.from('x'), tenant),
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
  });
  it('propagates delete failure without retrying as a local unlink', async () => {
    send.mockRejectedValue(new Error('AccessDenied') as never);
    await expect(storage.deleteDocumentOriginal(ref, tenant)).rejects.toThrow(
      'AccessDenied',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('rejects R2 references when only local storage is configured', async () => {
    process.env.DOCUMENT_STORAGE = 'local';
    await expect(storage.readDocumentOriginal(ref, tenant)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
  it('propagates missing objects with no filesystem fallback', async () => {
    send.mockRejectedValue(new Error('NoSuchKey') as never);
    await expect(storage.readDocumentOriginal(ref, tenant)).rejects.toThrow(
      'NoSuchKey',
    );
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
