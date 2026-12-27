import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { PNG } from 'pngjs';
import { runWithTenant } from '../common/tenant';
import { loadInvoiceLogoOriginal, storeInvoiceLogo } from './invoice-logo';

const png = (shade: number) => {
  const image = new PNG({ width: 2, height: 2 });
  image.data.fill(shade);
  return PNG.sync.write(image);
};
const as = <T>(tenantId: string, run: () => Promise<T>) =>
  runWithTenant({ tenantId, email: 'owner@example.test', role: 'owner' }, run);
const load = (logo_path: string) => loadInvoiceLogoOriginal({ logo_path });

describe('invoice logo references', () => {
  const tenant = randomUUID();
  const before = { ...process.env };
  let dir: string;

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'openfibu-logo-')));
    process.env.DOCUMENT_STORAGE = 'local';
    process.env.UPLOAD_DIR = dir;
  });
  afterEach(async () => {
    process.env = { ...before };
    await rm(dir, { recursive: true });
  });

  it('reads a reference signed with an earlier BETTER_AUTH_SECRET', async () => {
    const bytes = png(120);
    const key = randomUUID();
    await writeFile(join(dir, key), bytes);
    const encoded = Buffer.from(
      JSON.stringify({
        tenant,
        storage: 'local',
        key,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }),
    ).toString('base64url');
    const mac = createHmac('sha256', 'the secret of the server before the move')
      .update(`invoice-logo:v1:${encoded}`)
      .digest('hex');
    const logo = await as(tenant, () =>
      load(`invoice-logo:v1:${encoded}.${mac}`),
    );
    expect(logo?.bytes.equals(bytes)).toBe(true);
  });

  it('rejects a foreign tenant and an exchanged file', async () => {
    const ref = await as(tenant, () => storeInvoiceLogo(png(10), 'image/png'));
    await expect(as(tenant, () => load(ref))).resolves.toMatchObject({
      mime: 'image/png',
    });
    await expect(as(randomUUID(), () => load(ref))).rejects.toMatchObject({
      response: { error: 'invoice_logo_invalid_reference' },
    });
    const { key } = JSON.parse(
      Buffer.from(ref.split(':')[2], 'base64url').toString(),
    ) as { key: string };
    await writeFile(join(dir, key), png(11));
    await expect(as(tenant, () => load(ref))).rejects.toMatchObject({
      response: { error: 'invoice_logo_unavailable' },
    });
  });

  it('keeps a logo in a bucket readable and refuses another bucket', async () => {
    const files = new Map<string, Buffer>();
    const send = jest.spyOn(S3Client.prototype, 'send').mockImplementation(((
      command: PutObjectCommand | GetObjectCommand,
    ) => {
      const key = `${command.input.Bucket}/${command.input.Key}`;
      if (command instanceof PutObjectCommand)
        files.set(key, command.input.Body as Buffer);
      return Promise.resolve({ Body: Readable.from([files.get(key)]) });
    }) as never);
    try {
      Object.assign(process.env, {
        DOCUMENT_STORAGE: 's3',
        S3_ENDPOINT: 'https://fsn1.your-objectstorage.com',
        S3_REGION: 'fsn1',
        S3_BUCKET: 'my.documents',
        S3_ACCESS_KEY_ID: 'key',
        S3_SECRET_ACCESS_KEY: 'secret',
      });
      const bytes = png(40);
      const ref = await as(tenant, () => storeInvoiceLogo(bytes, 'image/png'));
      const logo = await as(tenant, () => load(ref));
      expect(logo?.bytes.equals(bytes)).toBe(true);
      process.env.S3_BUCKET = 'another';
      await expect(as(tenant, () => load(ref))).rejects.toMatchObject({
        response: { error: 'invoice_logo_unavailable' },
      });
    } finally {
      send.mockRestore();
    }
  });
});
