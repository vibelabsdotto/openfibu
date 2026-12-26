import { planWholeCents, type CentRow } from './cents';
import {
  NO_VAT,
  openTestLedger,
  PAYMENT,
  type TestLedger,
  VAT_19,
} from './ledger.testing';

const row = (id: string, amount: number, open = true): CentRow => ({
  id,
  type: 'entry',
  amount,
  tax_amount: 0,
  open,
  tax: { tax_rate_status: 'not-applicable' } as CentRow['tax'],
});

describe('rounding drafts to whole cents', () => {
  it('keeps the sum of a bank transaction split into thirds', () => {
    const rows = [row('a', 333333), row('b', 333333), row('c', 333334)];
    const { amounts, missing } = planWholeCents(rows, [
      { key: 'bank', members: rows.map(({ id }) => ({ id, sign: -1 })) },
    ]);
    const cents = [...amounts.values()].map((a) => a.amount);
    expect(cents.sort()).toEqual([333300, 333300, 333400]);
    expect(missing.size).toBe(0);
  });

  it('lets a debt and its posted payment match again', () => {
    // 100.1250 and 0.3750 against 100.50: both halves would round up.
    const rows = [
      row('debt', 1001250),
      row('difference', 3750),
      row('paid', 1005000, false),
    ];
    const { amounts, missing } = planWholeCents(rows, [
      {
        key: 'document',
        members: [
          { id: 'debt', sign: -1 },
          { id: 'difference', sign: -1 },
          { id: 'paid', sign: 1 },
        ],
      },
    ]);
    expect(
      amounts.get('debt')!.amount + amounts.get('difference')!.amount,
    ).toBe(1005000);
    expect(missing.size).toBe(0);
  });
});

const run = process.env.VA_ISO_DB ? describe : describe.skip;
run('whole cents in the journal', () => {
  jest.setTimeout(120000);
  let t: TestLedger;
  beforeAll(async () => {
    t = await openTestLedger('cents', [
      '1406',
      '1800',
      '3300',
      '6300',
      '6420',
      '6640',
      '6815',
    ]);
    await t.db.pool.query(
      `insert into company_profiles(id,tenant_id,valid_from,legal_form,activity,profit_method,fiscal_year_start_month,vat_status,vat_method,vat_period,created_by,updated_by)
       values(gen_random_uuid(),$1,'2026-01-01','gmbh','commercial','balance',12,'regular','soll','quarterly','test','test')`,
      [t.tenant],
    );
  }, 120000);
  afterAll(async () => t?.close());

  /** As written before amounts had to be whole cents. */
  const old = (id: string, amount: number, tax = 0) =>
    t.db.pool.query(
      `update bookings set amount=$2,tax_amount=$3,tax_context=tax_context-'deduction_rounding' where id=$1`,
      [id, amount, tax],
    );
  const stored = async (id: string) => {
    const { rows } = await t.db.pool.query<{ amount: string; tax: string }>(
      'select amount,tax_amount as tax from bookings where id=$1',
      [id],
    );
    return rows.map((r) => [Number(r.amount), Number(r.tax)])[0];
  };

  it('refuses fractions and rounds its own tax and deductible share', async () => {
    expect(await t.code(() => t.add('6815', '3300', '12.3456', NO_VAT))).toBe(
      'amount_not_in_cents',
    );
    const entry = await t.add('6815', '3300', '10.37', VAT_19);
    expect([entry.amount, entry.tax_amount]).toEqual([103700, 19700]);
    expect(
      await t.code(() =>
        t.bookings.update(entry.id, { tax_amount_eur: '1.9703' }, t.actor),
      ),
    ).toBe('amount_not_in_cents');
    // 1.97 at 70 % is 1.379: 1.38 is deductible, 0.59 is expense.
    const shared = await t.add('6640', '3300', '10.37', {
      ...VAT_19,
      input_tax_deduction: 'to-apportion',
      input_tax_deduction_percent: 70,
      input_tax_deduction_basis: 'Testschlüssel',
      input_tax_deduction_reason: 'Teilweise privat genutzt',
    });
    const plan = await t.db.pool.query<{ amount: number }>(
      `select (c->>'amount')::int as amount from bookings b,
         jsonb_array_elements(booking_tax_component_plan(b)->'components') c where b.id=$1 order by 1`,
      [shared.id],
    );
    expect(plan.rows.map((r) => r.amount)).toEqual([5900, 13800]);
  });

  it('names old drafts in the month and rounds them in one step', async () => {
    const document_id = await t.document('FX-1');
    const debt = await t.add('6815', '3300', '100.12', {
      ...NO_VAT,
      document_id,
    });
    const shared = await t.add('6640', '3300', '10.00', {
      ...VAT_19,
      input_tax_deduction: 'to-apportion',
      input_tax_deduction_percent: 55,
      input_tax_deduction_basis: 'Testschlüssel',
      input_tax_deduction_reason: 'Teilweise privat genutzt',
    });
    await old(debt.id, 1001234);
    await old(shared.id, 100000, 19000);
    const blocked = (await t.preview('2026-10')).blocking_issues
      .filter((issue) => issue.code === 'fraction_of_cent')
      .map((issue) => issue.id);
    expect(blocked.sort()).toEqual([debt.id, shared.id].sort());

    const preview = await t.as(() => t.cents.wholeCents());
    expect(
      preview.items.map((i) => [i.id, i.amount_eur, i.new_amount_eur]).sort(),
    ).toEqual(
      [
        [debt.id, '100.1234', '100.12'],
        [shared.id, '10.00', '10.00'],
      ].sort(),
    );
    expect(
      await t.code(() => t.cents.applyWholeCents('0'.repeat(64), t.actor)),
    ).toBe('whole_cents_changed');
    await t.as(() => t.cents.applyWholeCents(preview.fingerprint, t.actor));
    expect(await stored(debt.id)).toEqual([1001200, 0]);
    expect(
      (await t.preview('2026-10')).blocking_issues.filter(
        (issue) => issue.code === 'fraction_of_cent',
      ),
    ).toEqual([]);
  });

  it('clears posted remainders before the fiscal year ends', async () => {
    const document_id = await t.document();
    const entry = await t.add('6420', '3300', '50.00', {
      ...NO_VAT,
      document_id,
    });
    await t.add('3300', '1800', '50.00', { ...PAYMENT, document_id });
    await t.db.pool.query(
      `update bookings set status='posted',posted_at=now(),amount=500034 where id=$1`,
      [entry.id],
    );
    const issue = (await t.preview('2026-11')).blocking_issues.filter(
      ({ code }) => code === 'posted_fraction_of_cent',
    );
    expect(issue).toHaveLength(1);
    const plan = await t.as(() => t.cents.roundingDifference('2026-11'));
    expect(plan.items.map((i) => [i.account_number, i.difference_eur])).toEqual(
      [
        ['3300', '0.0034'],
        ['6420', '-0.0034'],
      ],
    );
    const booked = await t.as(() =>
      t.cents.bookRoundingDifference(
        { period: '2026-11', expected_fingerprint: plan.fingerprint },
        t.actor,
      ),
    );
    expect(booked.date).toBe('2026-11-30');
    const month = await t.preview('2026-11');
    expect(month.blocking_issues).toEqual([]);
    expect(
      (await t.as(() => t.cents.roundingDifference('2026-11'))).items,
    ).toEqual([]);
  });
});
