import { annualStatements } from '../annual-accounts/statements';
import { findLegalForm } from '../legal-forms/catalogue';
import { taxProperties } from '../legal-forms/profile';
import type { Activity } from '../legal-forms/types';
import { toMinor } from '../money';
import { type ForecastInput, partnerShares, taxForecast } from './forecast';
import { sizeClass, smallBusinessState } from './limits';
import { cashTurnover, type CashRow } from './turnover';
import { vatPeriodCheck } from './vat-period';

const eur = (n: number) => toMinor(n);

describe('VAT return period', () => {
  const check = (
    year: number,
    founded_on: string,
    previous_tax: number | null = null,
  ) => vatPeriodCheck({ year, stored: 'quarterly', founded_on, previous_tax });

  it('keeps founders of 2026 on the tax amount and puts them on months in 2027', () => {
    expect(check(2026, '2026-05-04').required).toBeNull();
    expect(check(2026, '2026-05-04').hint).toBeNull();
    const next = check(2027, '2026-05-04', 100);
    expect(next.required).toBe('monthly');
    expect(next.hint).toContain('Für 2027 gilt die Voranmeldung monatlich');
    // The third year follows the tax amount again.
    expect(check(2028, '2026-05-04', 5_000).required).toBe('quarterly');
  });

  it('converts a partial founding year before 2027', () => {
    // 4,000 in five months are 9,600 a year.
    expect(check(2026, '2025-08-20', 4_000).required).toBe('monthly');
    expect(check(2026, '2020-08-20', 4_000).required).toBe('quarterly');
  });

  it('uses the limits as "more than"', () => {
    expect(check(2027, '2020-01-01', 9_000).required).toBe('quarterly');
    expect(check(2027, '2020-01-01', 9_000.01).required).toBe('monthly');
    expect(check(2027, '2020-01-01', 2_000).exemption_possible).toBe(true);
    expect(check(2027, '2020-01-01', 2_000.01).exemption_possible).toBe(false);
  });
});

describe('small business', () => {
  const state = (turnover: number, previous: number, founded = '2020-01-01') =>
    smallBusinessState(
      { year: 2026, cash_turnover: turnover },
      { cash_turnover: previous },
      founded,
    );

  it('applies up to and including both limits', () => {
    expect(state(100_000, 25_000)).toMatchObject({
      applies: true,
      applies_next_year: false,
    });
    expect(state(100_000.01, 25_000).applies).toBe(false);
    expect(state(10, 25_000.01).applies).toBe(false);
    expect(state(25_000, 0)).toMatchObject({
      applies: true,
      applies_next_year: true,
    });
  });

  it('uses 25,000 in the founding year', () => {
    expect(state(25_000, 0, '2026-02-01').applies).toBe(true);
    expect(state(25_000.01, 0, '2026-02-01').applies).toBe(false);
  });
});

it('counts receipts once and leaves out services abroad and other income', () => {
  const row = (over: Partial<CashRow>): CashRow => ({
    amount: eur(100),
    tax_amount: 0,
    posting_kind: 'manual',
    tax_category: null,
    import_direction: null,
    debit: '1800',
    credit: '4185',
    ...over,
  });
  expect(
    cashTurnover(
      [
        row({}),
        row({
          amount: eur(119),
          tax_amount: eur(19),
          posting_kind: 'invoice-payment',
          credit: '10000',
        }),
        row({ posting_kind: 'invoice-revenue', debit: '10000' }),
        row({
          posting_kind: 'invoice-payment',
          tax_category: 'eu-b2b-service',
        }),
        row({ credit: '4845' }),
        row({ credit: '4090', amount: eur(12_000) }),
        row({ debit: '4185', credit: '1800', amount: eur(30) }),
      ],
      new Set(),
    ),
  ).toBe(eur(170));
});

it('puts size classes on two of three marks', () => {
  expect(sizeClass(450_000, 900_000)).toEqual({
    size: 'micro',
    depends_on_staff: false,
  });
  expect(sizeClass(450_001, 900_000)).toEqual({
    size: 'micro',
    depends_on_staff: true,
  });
  expect(sizeClass(450_001, 900_001).size).toBe('small');
});

describe('tax forecast', () => {
  const forecast = (
    legal_form: string,
    activity: Activity,
    revenue: number,
    over: Partial<ForecastInput> = {},
    booked: Array<[string, number]> = [],
  ) => {
    const form = findLegalForm(legal_form)!;
    return taxForecast({
      year: 2026,
      founding_year: true,
      unclear_drafts: 0,
      profile: {
        activity,
        charitable: false,
        trade_tax_rate: 400,
        profit_method: 'balance',
      },
      form,
      tax: taxProperties({ legal_form, activity })!,
      statements: annualStatements(
        [['4400', -revenue] as [string, number], ...booked].map(
          ([number, amount]) => ({
            number,
            name: number,
            opening: 0,
            closing: eur(amount),
          }),
        ),
      ),
      expected_profit: null,
      corporate_loss_carryforward: null,
      trade_loss_carryforward: null,
      not_deductible: 0,
      partners: [],
      ...over,
    });
  };

  it('taxes the kinds of income of an association like its closing', () => {
    const interest = {
      key: 'income_capital',
      label: '',
      amount: eur(1_400),
      basis: '',
    };
    const run = (business: number) =>
      forecast('ev', 'nonprofit', 99_000, {
        profile: {
          activity: 'nonprofit',
          charitable: false,
          trade_tax_rate: 410,
          profit_method: 'euer',
        },
        separate: {
          business: business > 0,
          statements: {
            income: [],
            totals: { revenue: 0 },
            equity: { net_income: eur(business) },
          },
          other_income: [interest],
          depreciation: 0,
          creditable_tax: null,
          creditable_solidarity: null,
          missing: [],
          assumptions: [],
        },
      });
    const f = run(20_000);
    expect([f.profit, f.corporate_tax, f.solidarity, f.trade_tax]).toEqual([
      eur(21_400),
      eur(2_460),
      eur(135.3),
      eur(2_152.5),
    ]);
    expect(run(0).trade_tax).toBeNull();
    expect(run(0).corporate_tax).toBe(0);
  });

  it('has no trade tax allowance for corporations and one for persons', () => {
    // 50,000: corporate tax 7,500, surcharge 412.50, trade 1,750 x 400 %.
    const gmbh = forecast('gmbh', 'commercial', 50_000);
    expect([gmbh.corporate_tax, gmbh.solidarity, gmbh.trade_tax]).toEqual([
      eur(7_500),
      eur(412.5),
      eur(7_000),
    ]);
    // 50,000 - 24,500 = 25,500 x 3.5 % = 892.50, down to 892, x 400 %.
    const sole = forecast('sole_trader', 'commercial', 50_000);
    expect([sole.corporate_tax, sole.trade_tax]).toEqual([null, eur(3_568)]);
    expect(forecast('sole_trader', 'commercial', 24_500).trade_tax).toBe(0);
    // Association: 5,000 for both taxes, 45,000 remain.
    const ev = forecast('ev', 'commercial', 50_000);
    expect([ev.corporate_tax, ev.trade_tax]).toEqual([eur(6_750), eur(6_300)]);
  });

  it('rounds the trade income before the allowance', () => {
    // 24,699 becomes 24,600, less 24,500: 100 x 3.5 % = 3.50, down to 3, x 400 %.
    expect(forecast('sole_trader', 'commercial', 24_699).trade_tax).toBe(
      eur(12),
    );
  });

  it('computes no trade tax for free professions and farmers', () => {
    for (const [form, activity] of [
      ['freelancer', 'freelance'],
      ['farmer', 'agriculture'],
    ] as const) {
      const f = forecast(form, activity, 90_000);
      expect([f.trade_tax, f.set_aside, f.profit]).toEqual([
        null,
        null,
        eur(90_000),
      ]);
      expect(f.reason).not.toBeNull();
    }
  });

  it('uses the corporate tax rate of the year', () => {
    expect(
      forecast('gmbh', 'commercial', 100_000, { year: 2027 }).corporate_tax,
    ).toBe(eur(15_000));
    expect(
      forecast('gmbh', 'commercial', 100_000, { year: 2028 }).corporate_tax,
    ).toBe(eur(14_000));
  });

  it('raises a lower municipal rate to the legal minimum of the year', () => {
    const low = (year: number) =>
      forecast('gmbh', 'commercial', 10_000, {
        year,
        profile: {
          activity: 'commercial',
          charitable: false,
          trade_tax_rate: 250,
          profit_method: 'balance',
        },
      }).trade_tax;
    // 350 x 250 %, from 2027 on 350 x 280 % (§ 36 Abs. 5b GewStG).
    expect(low(2026)).toBe(eur(875));
    expect(low(2027)).toBe(eur(980));
  });

  it('taxes a GmbH & Co. KG that only manages assets as a trade', () => {
    const trade = (key: string) =>
      forecast(key, 'asset_management', 100_000).trade_tax;
    expect(trade('gmbh_co_kg')).toBe(eur(10_568));
    expect(trade('stiftung_co_kg')).toBeNull();
    expect(trade('kg')).toBeNull();
  });

  it('counts what partners get for their work as trade income', () => {
    const f = forecast('kg', 'commercial', 160_000, {}, [['6028', 60_000]]);
    expect(f.profit).toBe(eur(100_000));
    expect(f.trade_tax).toBe(forecast('kg', 'commercial', 160_000).trade_tax);
  });

  it('adds booked taxes back and sets aside the rest', () => {
    const f = forecast('gmbh', 'commercial', 50_000, {}, [
      ['7600', 2_000],
      ['7610', 1_000],
    ]);
    expect(f.profit).toBe(eur(50_000));
    expect(f.corporate_tax).toBe(eur(7_500));
    expect(f.set_aside).toBe(eur(5_500 + 412.5 + 6_000));
  });

  it('replaces the booked result by the expected one', () => {
    const f = forecast('gmbh', 'commercial', 10_000, {
      expected_profit: eur(50_000),
    });
    expect([f.profit, f.trade_tax]).toEqual([eur(50_000), eur(7_000)]);
  });

  it('leaves the total open while the municipal rate is unknown', () => {
    const f = forecast('gmbh', 'commercial', 10_000, {
      profile: {
        activity: 'commercial',
        charitable: false,
        trade_tax_rate: null,
        profit_method: 'balance',
      },
    });
    expect([f.trade_tax, f.set_aside]).toEqual([null, null]);
    expect(f.missing.map((m) => m.code)).toContain('trade_tax_rate');
  });
});

it('splits the profit by agreed shares, contributions or equally', () => {
  const partner = (
    id: string,
    share_parts: number | null,
    contribution = 0,
    loss_participation = true,
  ) => ({
    id,
    name: id,
    role: 'general_partner' as const,
    share_parts,
    contribution,
    loss_participation,
  });
  const split = (...args: Parameters<typeof partnerShares>) =>
    partnerShares(...args).map((p) => p.amount);
  expect(split(eur(100), [partner('a', 3), partner('b', 1)])).toEqual([
    eur(75),
    eur(25),
  ]);
  expect(
    split(eur(100), [partner('a', null, 10), partner('b', null, 30)]),
  ).toEqual([eur(25), eur(75)]);
  expect(
    split(eur(100), [
      partner('a', null),
      partner('b', null),
      partner('c', null),
    ]),
  ).toEqual([eur(33.34), eur(33.33), eur(33.33)]);
  expect(
    split(eur(-100), [partner('a', 1), partner('b', 1, 0, false)]),
  ).toEqual([eur(-100)]);
});
