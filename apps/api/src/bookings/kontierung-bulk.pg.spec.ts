import { randomUUID } from 'node:crypto';
import type { BulkKontierungPreviewDto } from './dto';
import { openTestLedger, type TestLedger, VAT_19 } from './ledger.testing';

const run = process.env.VA_ISO_DB ? describe : describe.skip;

run('several bank transactions in one booking call', () => {
  jest.setTimeout(120000);
  let t: TestLedger;
  beforeAll(async () => {
    t = await openTestLedger('bulk', ['1406', '1800', '4400', '6600']);
  });
  afterAll(() => t?.close());

  const count = async () =>
    Number(
      (
        await t.db.pool.query(
          `select count(*) n from bookings where type='entry'`,
        )
      ).rows[0].n,
    );
  const preview = (dto: BulkKontierungPreviewDto) =>
    t.as(() => t.bookings.bulkKontierungPreview(dto));

  it('books all of them with one document and the exact sum', async () => {
    const bank_ids = [
      await t.bank('-10.00', '2026-10-05'),
      await t.bank('-20.01', '2026-10-06'),
      await t.bank('-0.10', '2026-10-07'),
    ];
    const document_id = await t.document();
    const dto = { ...VAT_19, bank_ids, account_id: t.ids['6600'], document_id };
    const checked = await preview(dto);
    expect(checked).toMatchObject({
      can_save: true,
      count: 3,
      total_eur: '-30.11',
      first_date: '2026-10-05',
      last_date: '2026-10-07',
    });
    expect(checked.net + checked.tax).toBe(301100);
    expect(await count()).toBe(0);
    const command = {
      ...dto,
      expected_fingerprint: checked.fingerprint,
      idempotency_key: randomUUID(),
    };
    const saved = await t.as(() => t.bookings.bulkKontierung(command, t.actor));
    expect(saved).toMatchObject({ count: 3, replayed: false });
    expect(await count()).toBe(3);
    // The same call again books nothing twice.
    expect(
      await t.as(() => t.bookings.bulkKontierung(command, t.actor)),
    ).toMatchObject({ items: saved.items, replayed: true });
    expect(await count()).toBe(3);
    const left = await t.as(() => t.bookings.bankTransaction(bank_ids[1]));
    expect(left.allocation_status).toBe('complete');
    const linked = await t.db.pool.query(
      'select count(*)::int n from booking_documents where document_id=$1',
      [document_id],
    );
    expect(linked.rows[0].n).toBe(3);
  });

  it('books none when one of them does not fit', async () => {
    const before = await count();
    const bank_ids = [
      await t.bank('-10.00', '2026-10-08'),
      await t.bank('10.00', '2026-10-09'),
    ];
    const dto = { ...VAT_19, bank_ids, account_id: t.ids['6600'] };
    const checked = await preview(dto);
    expect(checked.can_save).toBe(false);
    expect(
      checked.blocking_issues.flatMap((issue) => issue.bank_ids),
    ).not.toContain(bank_ids[0]);
    const save = (expected_fingerprint: string) =>
      t.code(() =>
        t.bookings.bulkKontierung(
          { ...dto, expected_fingerprint, idempotency_key: randomUUID() },
          t.actor,
        ),
      );
    expect(await save(checked.fingerprint)).toBe('kontierung_blocked');
    expect(await save('0'.repeat(64))).toBe('kontierung_changed');
    expect(await count()).toBe(before);
  });
});
