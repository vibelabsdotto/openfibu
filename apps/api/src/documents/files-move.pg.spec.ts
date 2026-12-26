import { createHash, randomUUID } from 'node:crypto';
import { readdir, writeFile } from 'node:fs/promises';
import type { DatabaseService } from '../database/database.service';
import { openTestSchema } from '../database/pg-schema.testing';
import { putDocumentOriginal } from './document-storage';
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
});
