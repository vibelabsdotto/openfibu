import {
  NO_VAT,
  openTestLedger,
  PAYMENT,
  type TestLedger,
  VAT_19,
} from './ledger.testing';

const run = process.env.VA_ISO_DB ? describe : describe.skip;
const REASON = 'Versehentlich doppelt gebucht';
const CLEARING = {
  tax_category: 'non-taxable-outside-exchange',
  tax_subcase: 'shareholder-clearing',
} as const;

run('changing and reversing bookings', () => {
  jest.setTimeout(120000);
  let t: TestLedger;
  beforeAll(async () => {
    t = await openTestLedger('reversal', [
      '1406',
      '1800',
      '3300',
      '3510',
      '3511',
      '4400',
      '6420',
      '6815',
    ]);
  });
  afterAll(() => t?.close());

  const rows = async () =>
    (
      await t.db.pool.query(
        `select id, booking_date::text, tax_date::text, amount::int, status,
           reversal_of, tax_source_booking_id from bookings order by created_at, id`,
      )
    ).rows as Array<Record<string, unknown>>;
  const report = (drafts: boolean) =>
    t.as(() => t.bilanz.trialBalanceReport('2026-12-31', drafts));

  it('refuses the same accounts when changing as when adding', async () => {
    const wrong = { ...CLEARING, coa_id: t.ids['1800'] };
    expect(await t.code(() => t.add('1800', '3511', '2000', CLEARING))).toBe(
      'invalid_shareholder_clearing',
    );
    const paid = await t.add('1800', '3511', '2000', PAYMENT);
    expect(paid.draft_issues).toEqual([]);
    const change = (dto: object) =>
      t.code(() => t.bookings.update(paid.id, dto, t.actor));
    expect(await change({ ...wrong, posting_kind: 'manual' })).toBe(
      'invalid_shareholder_clearing',
    );
    expect(await change({ counter_coa_id: t.ids['4400'] })).toBe(
      'payment_balance_pair_required',
    );
    expect(await change({ notes: 'Darlehen' })).toBe('ok');
    // The loan has its own account next to the clearing account.
    const moved = await t.add('3510', '3511', '500', CLEARING);
    expect(moved.draft_issues).toEqual([]);
  });

  it('names every draft a trial balance leaves out', async () => {
    const open = await t.add('6815', '3300', '30');
    expect(open.draft_issues.map((issue) => issue.code)).toContain(
      'tax_case_unknown',
    );
    const preview = await report(true);
    expect(preview.excluded_drafts.count).toBe(1);
    expect(preview.excluded_drafts.items[0]).toMatchObject({
      booking_id: open.id,
      amount: 300000,
      reasons: ['tax_case_unknown'],
    });
    // Without drafts all three are missing, each with its reason.
    const posted = await report(false);
    expect(posted.totals).toEqual({ soll: 0, haben: 0 });
    expect(posted.excluded_drafts).toMatchObject({
      count: 3,
      amount_eur: '2530.00',
    });
    expect(posted.excluded_drafts.reasons.map((r) => r.code).sort()).toEqual([
      'not_posted',
      'tax_case_unknown',
    ]);
    expect(posted.excluded_drafts.reasons.every((r) => r.message)).toBe(true);
    await t.as(() => t.bookings.delete(open.id, t.actor));
  });

  it('reverses on the first open day, takes it back and starts again', async () => {
    const booked = await t.add('6815', '3300', '100', {
      ...VAT_19,
      booking_date: '2026-10-07',
      tax_date: '2026-10-06',
    });
    await t.lock('2026-10');
    const before = await rows();
    const reverse = (date?: string) =>
      t.as(() => t.bookings.reverse(booked.id, t.actor, REASON, date));
    expect(await t.code(() => reverse('2026-10-01'))).toBe(
      'reversal_before_original',
    );
    expect(await t.code(() => reverse('2026-10-20'))).toBe('period_locked');
    const first = await reverse();
    expect(first.reversal).toMatchObject({
      date: '2026-11-01',
      basis: 'first_open_month',
    });
    expect(first).toMatchObject({
      booking_date: '2026-11-01',
      tax_date: '2026-11-01',
      can_delete: true,
    });
    expect((await rows()).length).toBe(before.length + 2);
    // Naming its tax leg removes the whole draft, too.
    const leg = (await rows()).find(
      (row) => row.tax_source_booking_id === first.id,
    )!;
    const removed = await t.as(() =>
      t.bookings.delete(String(leg.id), t.actor),
    );
    expect(removed).toMatchObject({ deleted: true });
    expect(await rows()).toEqual(before);

    const second = await reverse('2026-11-15');
    expect(second.reversal).toMatchObject({
      date: '2026-11-15',
      basis: 'requested',
    });
    expect((await t.preview('2026-11')).blocking_issues).toEqual([]);
    await t.lock('2026-11');
    const original = (await rows()).find((row) => row.id === booked.id);
    expect(original!.status).toBe('reversed');
    expect(await t.code(() => t.bookings.delete(second.id, t.actor))).not.toBe(
      'ok',
    );
  });

  it('stays on the day of the booking while its month is open', async () => {
    const booked = await t.add('6420', '3300', '20', {
      ...NO_VAT,
      booking_date: '2026-09-03',
      tax_date: '2026-09-02',
    });
    await t.lock('2026-09');
    await t.db.pool.query(
      `update accounting_periods set locked=false where period='2026-09'`,
    );
    const reversal = await t.as(() =>
      t.bookings.reverse(booked.id, t.actor, REASON),
    );
    expect(reversal.reversal.basis).toBe('original_day');
    expect(reversal).toMatchObject({
      booking_date: '2026-09-03',
      tax_date: '2026-09-02',
    });
  });
});
