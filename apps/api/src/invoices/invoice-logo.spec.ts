import { createHmac, randomUUID } from 'node:crypto';
import {
  mkdtemp,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { runWithTenant } from '../common/tenant';
import { logoJpeg, logoPng } from '../contacts/logo-fixtures.testing';
import * as storage from '../documents/document-storage';

type LogoModule = {
  loadInvoiceLogo(
    this: void,
    snapshot: Record<string, unknown>,
  ): Promise<Buffer | undefined>;
  storeInvoiceLogo(this: void, bytes: Buffer, mime: string): Promise<string>;
  validateInvoiceLogo(bytes: Buffer, mime?: string): 'image/png' | 'image/jpeg';
};
const logo = (
  existsSync(join(__dirname, 'invoice-logo.ts'))
    ? jest.requireActual('./invoice-logo')
    : {}
) as LogoModule;
const tenant = randomUUID();
const other = randomUUID();
const asTenant = <T>(fn: () => T, id = tenant) =>
  runWithTenant(
    { tenantId: id, email: 'logo@example.test', role: 'owner' },
    fn,
  );
const secret = 'synthetic-logo-signing-secret-at-least-32-bytes';
function sign(payload: Record<string, unknown>): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `invoice-logo:v1:${encoded}.${createHmac('sha256', secret)
    .update('invoice-logo:v1:' + encoded)
    .digest('hex')}`;
}
function decode(ref: string): Record<string, unknown> {
  return JSON.parse(
    Buffer.from(ref.split(':')[2].split('.')[0], 'base64url').toString(),
  );
}

describe('trusted invoice logo storage and loading', () => {
  let root: string;
  const previous = { ...process.env };
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'invoice-logo-test-'));
    process.env.DOCUMENT_STORAGE = 'local';
    process.env.UPLOAD_DIR = root;
    process.env.BETTER_AUTH_SECRET = secret;
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    process.env = { ...previous };
    await rm(root, { recursive: true, force: true });
  });

  it('exports the asynchronous renderer contract', () => {
    expect(logo.loadInvoiceLogo).toEqual(expect.any(Function));
    expect(logo.storeInvoiceLogo).toEqual(expect.any(Function));
  });
  it.each([{}, { logo_path: null }, { logo_path: '' }, { logo_path: '  ' }])(
    'leaves absent legacy logos optional: %j',
    async (snapshot) => {
      const read = jest.spyOn(storage, 'readDocumentOriginal');
      await expect(logo.loadInvoiceLogo(snapshot)).resolves.toBeUndefined();
      expect(read).not.toHaveBeenCalled();
    },
  );
  it.each([
    'synthetic-logo.png',
    'https://example.test/logo.png',
    'file:///etc/passwd',
    '/etc/passwd',
    'r2://bucket/' + tenant + '/' + randomUUID(),
    'data:image/png;base64,AA==',
  ])('ignores legacy references without storage I/O: %s', async (logo_path) => {
    const read = jest.spyOn(storage, 'readDocumentOriginal');
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path })),
    ).resolves.toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
  it.each([
    [logoPng(), 'image/png'],
    [logoJpeg, 'image/jpeg'],
  ] as const)(
    'stores, verifies and reads immutable image bytes',
    async (bytes, mime) => {
      const ref = await asTenant(() => logo.storeInvoiceLogo(bytes, mime));
      expect(ref).toMatch(/^invoice-logo:v1:/);
      await expect(
        asTenant(() => logo.loadInvoiceLogo({ logo_path: ref })),
      ).resolves.toEqual(bytes);
      expect(await readFile(join(root, String(decode(ref).key)))).toEqual(
        bytes,
      );
    },
  );
  it('denies missing context and other tenants before reads', async () => {
    const ref = await asTenant(() =>
      logo.storeInvoiceLogo(logoPng(), 'image/png'),
    );
    const read = jest.spyOn(storage, 'readDocumentOriginal');
    await expect(
      logo.loadInvoiceLogo({ logo_path: ref }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path: ref }), other),
    ).rejects.toMatchObject({
      response: { error: 'invoice_logo_invalid_reference' },
    });
    expect(read).not.toHaveBeenCalled();
  });
  it('rejects a forged tenant in a copied signature', async () => {
    const ref = await asTenant(() =>
      logo.storeInvoiceLogo(logoPng(), 'image/png'),
    );
    const payload = { ...decode(ref), tenant: other };
    const forged = `invoice-logo:v1:${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${ref.split('.')[1]}`;
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path: forged }), other),
    ).rejects.toMatchObject({
      response: { error: 'invoice_logo_invalid_reference' },
    });
  });
  it('fails explicitly for missing or changed configured originals', async () => {
    const ref = await asTenant(() =>
      logo.storeInvoiceLogo(logoPng(), 'image/png'),
    );
    const path = join(root, String(decode(ref).key));
    await writeFile(path, logoJpeg);
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path: ref })),
    ).rejects.toMatchObject({
      status: 422,
      response: { error: 'invoice_logo_unavailable' },
    });
    await unlink(path);
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path: ref })),
    ).rejects.toMatchObject({
      response: { error: 'invoice_logo_unavailable' },
    });
  });
  it('does not follow local symlinks or accept signed traversal keys', async () => {
    const ref = await asTenant(() =>
      logo.storeInvoiceLogo(logoPng(), 'image/png'),
    );
    const payload = decode(ref);
    const path = join(root, String(payload.key));
    await unlink(path);
    await symlink('/etc/passwd', path);
    const read = jest.spyOn(storage, 'readDocumentOriginal');
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path: ref })),
    ).rejects.toMatchObject({
      response: { error: 'invoice_logo_unavailable' },
    });
    await expect(
      asTenant(() =>
        logo.loadInvoiceLogo({
          logo_path: sign({ ...payload, key: '../outside' }),
        }),
      ),
    ).rejects.toMatchObject({
      response: { error: 'invoice_logo_invalid_reference' },
    });
    expect(read).not.toHaveBeenCalled();
  });
  it('verifies upload readback and reports failed puts without deleting history', async () => {
    const del = jest.spyOn(storage, 'deleteDocumentOriginal');
    jest
      .spyOn(storage, 'putDocumentOriginal')
      .mockRejectedValueOnce(new Error('synthetic storage outage'));
    await expect(
      asTenant(() => logo.storeInvoiceLogo(logoPng(), 'image/png')),
    ).rejects.toMatchObject({
      status: 503,
      response: { error: 'logo_upload_failed' },
    });
    jest.spyOn(storage, 'readDocumentOriginal').mockResolvedValueOnce(logoJpeg);
    await expect(
      asTenant(() => logo.storeInvoiceLogo(logoPng(), 'image/png')),
    ).rejects.toMatchObject({ response: { error: 'logo_upload_failed' } });
    expect(del).not.toHaveBeenCalled();
  });
  it('keeps prior versions readable after replacement', async () => {
    const first = await asTenant(() =>
      logo.storeInvoiceLogo(logoPng(), 'image/png'),
    );
    const next = await asTenant(() =>
      logo.storeInvoiceLogo(logoJpeg, 'image/jpeg'),
    );
    expect(first).not.toBe(next);
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path: first })),
    ).resolves.toEqual(logoPng());
  });
  it('bounds storage reads and rejects a corrupt oversized readback', async () => {
    const ref = await asTenant(() =>
      logo.storeInvoiceLogo(logoPng(), 'image/png'),
    );
    const read = jest
      .spyOn(storage, 'readDocumentOriginal')
      .mockResolvedValue(Buffer.alloc(2 * 1024 * 1024 + 1));
    await expect(
      asTenant(() => logo.loadInvoiceLogo({ logo_path: ref })),
    ).rejects.toMatchObject({
      response: { error: 'invoice_logo_unavailable' },
    });
    expect(read).toHaveBeenCalledWith(
      expect.any(String),
      tenant,
      2 * 1024 * 1024,
    );
  });
  it.each([
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'],
    [logoPng(), 'text/html'],
    [logoPng(), 'image/jpeg'],
    [logoJpeg, 'image/png'],
    [Buffer.from('89504e470d0a1a0a', 'hex'), 'image/png'],
    [Buffer.from('ffd8ffe0ffd9', 'hex'), 'image/jpeg'],
    [logoPng().subarray(0, -5), 'image/png'],
    [logoJpeg.subarray(0, -2), 'image/jpeg'],
    [
      Buffer.concat([logoJpeg, Buffer.from('<script>evil</script>')]),
      'image/jpeg',
    ],
    [logoPng(2049, 1), 'image/png'],
    [logoPng(2001, 2000), 'image/png'],
    [logoPng(2, 2, Buffer.alloc(100000)), 'image/png'],
    [logoPng(2, 2, Buffer.from([5, ...Array(17).fill(0)])), 'image/png'],
    [Buffer.alloc(2 * 1024 * 1024 + 1), 'image/png'],
  ])(
    'rejects malformed, spoofed, oversized or compressed-bomb uploads (%#)',
    async (bytes, mime) => {
      const put = jest.spyOn(storage, 'putDocumentOriginal');
      await expect(
        asTenant(() => logo.storeInvoiceLogo(bytes, mime)),
      ).rejects.toMatchObject({ status: expect.any(Number) });
      expect(put).not.toHaveBeenCalled();
    },
  );
});
