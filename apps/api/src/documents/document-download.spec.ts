import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { DatabaseService } from '../database/database.service';
import { putDocumentOriginal } from './document-storage';
import { DocumentsController } from './documents.controller';
import { DocumentsService, type DocumentShape } from './documents.service';
import {
  assertInvoiceAttachmentAllowed,
  assertUploadAllowed,
  sha256Hex,
} from './upload-rules';

const tenant = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const png = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);
const zip = Buffer.from('PK\u0003\u0004 synthetic archive');

describe('document originals: download media type and invoice attachment formats', () => {
  const previous = { ...process.env };
  let dir: string;
  let app: INestApplication;
  const transaction = jest.fn();
  const service = new DocumentsService({
    transaction,
  } as unknown as DatabaseService);
  const get = jest.spyOn(service, 'get');

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'openfibu-download-')));
    process.env.DOCUMENT_STORAGE = 'local';
    process.env.UPLOAD_DIR = dir;
    const moduleRef = await Test.createTestingModule({
      controllers: [DocumentsController],
      providers: [{ provide: DocumentsService, useValue: service }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    process.env = { ...previous };
  });
  beforeEach(() => {
    get.mockReset();
    transaction.mockReset();
  });

  async function stored(filename: string, bytes: Buffer) {
    const path = await putDocumentOriginal(bytes, tenant);
    get.mockResolvedValue({
      id,
      kind: 'document',
      number: 'B-1',
      filename,
      path,
      bytes: bytes.length,
      content_sha256: sha256Hex(bytes),
    } as DocumentShape);
  }

  it.each([
    [
      'beleg.html',
      Buffer.from('<html><script>alert(1)</script></html>'),
      /^text\/xml\b/,
    ],
    ['beleg.pdf', png, /^image\/png\b/],
    [
      'beleg.pdf',
      Buffer.from([0x00, 0x01, 0x02, 0xff]),
      /^application\/octet-stream\b/,
    ],
  ])(
    'serves %s by its verified bytes, not its extension',
    async (filename, bytes, type) => {
      await stored(filename, bytes);
      const res = await request(app.getHttpServer())
        .get(`/v1/documents/${id}/file`)
        .buffer(true)
        .parse((r, done) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => done(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(type);
      expect(res.headers['content-disposition']).toMatch(
        /^attachment; filename="beleg\./,
      );
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(Buffer.compare(res.body as Buffer, bytes)).toBe(0);
    },
  );

  it.each([
    ['anhang.zip', zip],
    ['anhang.txt', Buffer.from('nur Text')],
  ])(
    'rejects %s as invoice attachment before storage or database writes',
    async (originalname, buffer) => {
      await expect(
        service.uploadInvoiceAttachment({ originalname, buffer }),
      ).rejects.toMatchObject({
        code: 'invoice_attachment_format_rejected',
        status: 400,
      });
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it('keeps ZIP and text receipts admissible outside invoice attachments', () => {
    expect(assertUploadAllowed(zip, 'beleg.zip').format).toBe('zip');
    expect(assertUploadAllowed(Buffer.from('Text'), 'beleg.txt').format).toBe(
      'txt',
    );
    for (const [name, bytes] of [
      ['a.pdf', Buffer.from('%PDF-1.7')],
      ['a.xml', Buffer.from('<Invoice/>')],
      ['a.png', png],
      ['a.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ] as const)
      expect(assertInvoiceAttachmentAllowed(bytes, name).format).toBeDefined();
  });
});
