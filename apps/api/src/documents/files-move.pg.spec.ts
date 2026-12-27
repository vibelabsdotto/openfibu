import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import type { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { runWithTenant } from '../common/tenant';
import {
  loadInvoiceLogoOriginal,
  storeInvoiceLogo,
} from '../invoices/invoice-logo';
import { putDocumentOriginal, readDocumentOriginal } from './document-storage';
import { moveFiles } from './files-move';
import { openIssuedFile } from './stored-files';

const run = process.env.VA_ISO_DB ? describe : describe.skip;
const hash = (content: Buffer) =>
  createHash('sha256').update(content).digest('hex');

run('files that move from the database into the document storage', () => {
  jest.setTimeout(120000);
  let db: DatabaseService;
  let close: () => Promise<void>;
  let dir: string;
  const tenant = randomUUID();
  const [booking, document, evidence] = [1, 2, 3].map(() => randomUUID());
  const [invoice, damaged, shared] = [1, 2, 3].map(() => randomUUID());
  const [copied, mismatched] = [1, 2].map(() => randomUUID());
  const receipt = Buffer.from('receipt');
  const pdf = Buffer.from('%PDF-1.7 invoice');
  const both = Buffer.from('%PDF-1.7 issued and uploaded');
  const xml = Buffer.from('<Rechnung>Übung</Rechnung>');

  const query = async <T>(text: string, values: unknown[] = []) =>
    (await db.pool.query(text, values)).rows as T[];
  const state = async () => ({
    evidence: await query('select to_jsonb(e) as r from booking_evidence e'),
    invoices: await query(
      'select to_jsonb(i) as r from invoices i order by id',
    ),
    audit: await query(
      'select to_jsonb(a) as r from audit_events a order by id',
    ),
    files: await readdir(dir),
  });

  beforeAll(async () => {
    ({ db, files: dir, close } = await openTestSchema('files_move'));
    await query('insert into tenants(id,name) values($1,$2)', [tenant, 'Test']);
    await query(
      `insert into bookings(id,tenant_id,type,booking_date,amount,tax_model_version,tax_rule_version) values($1,$2,'entry','2026-01-15',100,'datev-v1','datev-v1-2026.1')`,
      [booking, tenant],
    );
    await query(
      `insert into documents(id,tenant_id,number,date,path,content_sha256,bytes) values($1,$2,'B1','2026-01-15',$3,$4,$5)`,
      [
        document,
        tenant,
        await putDocumentOriginal(receipt, tenant),
        hash(receipt),
        receipt.length,
      ],
    );
    await query(
      'insert into booking_documents(booking_id,document_id,tenant_id) values($1,$2,$3)',
      [booking, document, tenant],
    );
    await query(
      `insert into booking_evidence(id,tenant_id,booking_id,kind,document_id,document_sha256,document_bytes,content_base64,booking_snapshot,reviewed_by)
       select $1,$2,b.id,'original',$4,$5,$6,$7,to_jsonb(b),'test' from bookings b where b.id=$3`,
      [
        evidence,
        tenant,
        booking,
        document,
        hash(receipt),
        receipt.length,
        receipt.toString('base64'),
      ],
    );
    for (const [id, number, content] of [
      [invoice, 'RE-1', pdf],
      [damaged, 'RE-2', Buffer.from('something else')],
    ] as const)
      await query(
        `insert into invoices(id,tenant_id,number,seller_snapshot,buyer_snapshot,finalized_pdf_b64,pdf_sha256,finalized_xml,xml_sha256)
         values($1,$2,$3,'{}','{}',$4,$5,$6,$7)`,
        [
          id,
          tenant,
          number,
          content.toString('base64'),
          hash(pdf),
          xml.toString('utf8'),
          hash(xml),
        ],
      );
    // The same file was uploaded as a document as well.
    await query(
      `insert into invoices(id,tenant_id,number,seller_snapshot,buyer_snapshot,finalized_pdf_b64,pdf_sha256)
       values($1,$2,'RE-3','{}','{}',$3,$4)`,
      [shared, tenant, both.toString('base64'), hash(both)],
    );
    await query(
      `insert into documents(id,tenant_id,number,date,path,content_sha256,bytes) values($1,$2,'B2','2026-01-15',$3,$4,$5)`,
      [
        randomUUID(),
        tenant,
        await putDocumentOriginal(both, tenant),
        hash(both),
        both.length,
      ],
    );
    const image = (content: Buffer) => ({
      id: evidence,
      note: 'stays',
      finalized_xml: null,
      document_sha256: hash(receipt),
      content_base64: content.toString('base64'),
    });
    for (const [id, content] of [
      [copied, receipt],
      [mismatched, pdf],
    ] as const)
      await query(
        `insert into audit_events(id,tenant_id,actor,action,entity,entity_id,reason,after)
         values($1,$2,'someone','booking_evidence.db.insert','booking_evidence',$3,'why',$4)`,
        [id, tenant, evidence, JSON.stringify(image(content))],
      );
  }, 120000);
  afterAll(async () => close?.());

  it('keeps file bytes out of new audit rows', async () => {
    const [{ after }] = await query<{ after: Record<string, unknown> }>(
      `select after from audit_events where id not in ($1,$2) and entity='booking_evidence'`,
      [copied, mismatched],
    );
    expect(after).toMatchObject({
      id: evidence,
      document_sha256: hash(receipt),
    });
    expect(after).not.toHaveProperty('content_base64');
  });

  it('changes nothing in a dry run', async () => {
    const start = await state();
    const report = await moveFiles(db.db, { dryRun: true });
    expect(await state()).toEqual(start);
    expect(report.moved['booking_evidence.content_base64']).toEqual({
      rows: 1,
      bytes: receipt.length,
    });
    expect(report.uploaded).toEqual({
      files: 3,
      bytes: pdf.length + xml.length + both.length,
    });
  });

  it('empties what the storage holds and reports what does not match', async () => {
    const audit = async (id: string) =>
      (
        await query<{ r: { after: Record<string, unknown> } }>(
          'select to_jsonb(a) as r from audit_events a where id=$1',
          [id],
        )
      )[0].r;
    const start = await audit(copied);
    const untouched = await audit(mismatched);
    const problems = [
      {
        table: 'invoices.finalized_pdf_b64',
        id: damaged,
        reason: 'content_differs_from_hash',
      },
      {
        table: 'audit_events',
        id: mismatched,
        reason: 'content_differs_from_hash',
      },
    ];
    const report = await moveFiles(db.db, { dryRun: false });
    expect(report.problems).toEqual(problems);

    const [{ ok }] = await query<{ ok: boolean }>(
      `select content_base64 is null and document_sha256=$1 and booking_evidence_valid(e) as ok from booking_evidence e`,
      [hash(receipt)],
    );
    expect(ok).toBe(true);
    const { content_base64: removed, ...rest } = start.after;
    expect(removed).toBe(receipt.toString('base64'));
    expect(await audit(copied)).toEqual({ ...start, after: rest });
    expect(rest).toHaveProperty('finalized_xml', null);
    expect(await audit(mismatched)).toEqual(untouched);
    const log = await query<{ after: { place: string; rows: number } }>(
      `select after from audit_events where action='files.move'`,
    );
    expect(
      log.map(({ after }) => `${after.place}:${after.rows}`).sort(),
    ).toEqual([
      'audit_events:1',
      'booking_evidence.content_base64:1',
      'invoices.finalized_pdf_b64:2',
      'invoices.finalized_xml:2',
    ]);

    const again = await state();
    expect(await moveFiles(db.db, { dryRun: false })).toMatchObject({
      moved: {},
      uploaded: { files: 0 },
      problems,
    });
    expect(await state()).toEqual(again);
  });

  it('delivers a moved file from the storage and refuses a changed one', async () => {
    await expect(
      openIssuedFile(db.db, 'invoice_pdf', invoice, undefined, tenant),
    ).resolves.toEqual(pdf);
    await expect(
      openIssuedFile(db.db, 'invoice_xml', invoice, undefined, tenant),
    ).resolves.toEqual(xml);
    await expect(
      openIssuedFile(db.db, 'invoice_pdf', shared, undefined, tenant),
    ).resolves.toEqual(both);
    const [{ path }] = await query<{ path: string }>(
      'select path from stored_files where sha256=$1',
      [hash(pdf)],
    );
    await writeFile(path, 'changed');
    await expect(
      openIssuedFile(db.db, 'invoice_pdf', invoice, undefined, tenant),
    ).rejects.toMatchObject({
      response: { error: 'invoice_original_corrupt' },
    });
  });

  describe('from one storage to another', () => {
    const bucket = new Map<string, Buffer>();
    const notFound = () =>
      Object.assign(new Error('NoSuchKey'), {
        name: 'NoSuchKey',
        $metadata: { httpStatusCode: 404 },
      });
    const send = jest.spyOn(S3Client.prototype, 'send');
    const s3 = {
      S3_ENDPOINT: 'https://s3.test',
      S3_REGION: 'test',
      S3_BUCKET: 'belege',
      S3_ACCESS_KEY_ID: 'key',
      S3_SECRET_ACCESS_KEY: 'secret',
    };
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const context = {
      tenantId: tenant,
      email: 'owner@example.test',
      role: 'owner',
    } as const;
    let logo: string;
    const paths = async () =>
      query<{ path: string; hash: string }>(
        `select path,content_sha256 as hash from documents union all select path,sha256 from stored_files order by 1`,
      );
    const allReadable = async () => {
      for (const { path, hash: expected } of await paths())
        expect(hash(await readDocumentOriginal(path, tenant))).toBe(expected);
      const shown = await runWithTenant(context, () =>
        loadInvoiceLogoOriginal({ logo_path: logo }),
      );
      expect(shown?.bytes).toEqual(png);
    };

    beforeAll(async () => {
      // The test before this one changed a file on purpose.
      const [{ path }] = await query<{ path: string }>(
        'select path from stored_files where sha256=$1',
        [hash(pdf)],
      );
      await writeFile(path, pdf);
      logo = await runWithTenant(context, () =>
        storeInvoiceLogo(png, 'image/png'),
      );
      await query(
        `insert into invoices(id,tenant_id,number,seller_snapshot,buyer_snapshot) values($1,$2,'RE-4',$3,'{}')`,
        [randomUUID(), tenant, JSON.stringify({ logo_path: logo })],
      );
      send.mockImplementation(((command: { input: object }) => {
        const { Key, Body } = command.input as { Key: string; Body?: Buffer };
        if (command instanceof PutObjectCommand) bucket.set(Key, Body!);
        else if (command instanceof GetObjectCommand) {
          const content = bucket.get(Key);
          return content
            ? Promise.resolve({ Body: Readable.from([content]) })
            : Promise.reject(notFound());
        } else if (command instanceof HeadObjectCommand) {
          if (!bucket.has(Key)) return Promise.reject(notFound());
        } else bucket.delete(Key);
        return Promise.resolve({});
      }) as never);
      Object.assign(process.env, s3);
    });
    afterAll(() => {
      send.mockRestore();
      for (const key of Object.keys(s3)) delete process.env[key];
      process.env.DOCUMENT_STORAGE = 'local';
    });

    it('copies every file into the bucket and leaves the old ones and all references', async () => {
      process.env.DOCUMENT_STORAGE = 's3';
      const before = await state();
      const preview = await moveFiles(db.db, { dryRun: true });
      expect(bucket.size).toBe(0);
      const report = await moveFiles(db.db, { dryRun: false });
      expect(report.copied).toEqual(preview.copied);
      // Three uploads, three issued files and the logo of an issued invoice.
      expect(report.copied.files).toBe(before.files.length);
      expect([...bucket.keys()].sort()).toEqual(
        before.files.map((name) => `${tenant}/${name}`).sort(),
      );
      expect(await state()).toEqual(before);
      expect(await moveFiles(db.db, { dryRun: false })).toMatchObject({
        copied: { files: 0, bytes: 0 },
        in_place: before.files.length,
      });
      for (const name of before.files) await rm(join(dir, name));
      await allReadable();
    });

    it('brings them back, also what was new in the bucket, and names what is lost', async () => {
      const late = Buffer.from('uploaded while the bucket was in use');
      const path = await putDocumentOriginal(late, tenant);
      const [lost, old] = [randomUUID(), randomUUID()];
      for (const [id, number, place, content] of [
        [randomUUID(), 'B3', path, late],
        [lost, 'B4', `s3://belege/${tenant}/${randomUUID()}`, xml],
        [old, 'B5', path.replace(/[^/]+$/, randomUUID()), late],
      ] as const)
        await query(
          `insert into documents(id,tenant_id,number,date,path,content_sha256,bytes) values($1,$2,$3,'2026-01-15',$4,$5,$6)`,
          [id, tenant, number, place, hash(content), content.length],
        );
      const [{ path: exchanged }] = await query<{ path: string }>(
        'select path from documents where id=$1',
        [old],
      );
      bucket.set(`${tenant}/${basename(exchanged)}`, Buffer.from('exchanged'));

      process.env.DOCUMENT_STORAGE = 'local';
      const report = await moveFiles(db.db, { dryRun: false });
      expect(report.problems).toEqual(
        expect.arrayContaining([
          { table: 'documents', id: lost, reason: 'file_missing' },
          { table: 'documents', id: old, reason: 'content_differs_from_hash' },
        ]),
      );
      expect(await readFile(join(dir, basename(path)))).toEqual(late);
      expect(await readdir(dir)).toHaveLength(report.copied.files);

      // Nothing of the bucket is needed any more.
      for (const key of Object.keys(s3)) delete process.env[key];
      send.mockClear();
      await query('delete from documents where id=any($1)', [[lost, old]]);
      await allReadable();
      expect(send).not.toHaveBeenCalled();
    });

    it('says what is wrong with the bucket it has to read from', async () => {
      Object.assign(process.env, s3, { DOCUMENT_STORAGE: 'local' });
      const id = randomUUID();
      await query(
        `insert into documents(id,tenant_id,number,date,path,content_sha256,bytes) values($1,$2,'B7','2026-01-15',$3,$4,$5)`,
        [id, tenant, `s3://belege/${tenant}/${id}`, hash(xml), xml.length],
      );
      send.mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          name: 'SignatureDoesNotMatch',
          $metadata: { httpStatusCode: 403 },
        }) as never,
      );
      await expect(moveFiles(db.db, { dryRun: false })).rejects.toThrow(
        'S3_SECRET_ACCESS_KEY',
      );
      await query('delete from documents where id=$1', [id]);
    });

    it('reports a name a bucket cannot hold', async () => {
      Object.assign(process.env, s3, { DOCUMENT_STORAGE: 's3' });
      await writeFile(join(dir, 'beleg.pdf'), receipt);
      const id = randomUUID();
      await query(
        `insert into documents(id,tenant_id,number,date,path,content_sha256,bytes) values($1,$2,'B6','2026-01-15',$3,$4,$5)`,
        [id, tenant, join(dir, 'beleg.pdf'), hash(receipt), receipt.length],
      );
      const { problems } = await moveFiles(db.db, { dryRun: true });
      expect(problems).toContainEqual({
        table: 'documents',
        id,
        reason: 'name_not_movable',
      });
    });
  });
});
