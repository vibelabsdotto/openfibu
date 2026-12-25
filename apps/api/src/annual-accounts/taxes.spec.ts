import { toMinor } from '../money';
import { annualStatements, type AccountBalance } from './statements';
import { corporateTaxes, corporateTaxRate, lossDeduction } from './taxes';
import type { TaxInputs } from './taxes';

const eur = (value: number) => toMinor(value);
const account = (number: string, movement: number): AccountBalance => ({
  number,
  name: `Konto ${number}`,
  opening: 0,
  closing: eur(movement),
});
const input = (
  balances: AccountBalance[],
  overrides: Partial<TaxInputs> = {},
): TaxInputs => ({
  year: 2026,
  founding_year: true,
  statements: annualStatements(balances),
  trade_tax_rate: 410,
  corporate_tax_allowance: 0,
  trade_tax_allowance: 0,
  corporate_loss_carryforward: null,
  trade_loss_carryforward: null,
  corporate_loss_carryback: null,
  hidden_distributions: 0,
  balance_adjustments: [],
  confirmed_donations: null,
  corporate_donation_carryforward: null,
  trade_donation_carryforward: null,
  creditable_capital_yields_tax: null,
  creditable_capital_yields_solidarity: null,
  ambiguous_accounts: {},
  electric_rent: null,
  own_property_tax: null,
  ...overrides,
});

describe('corporate and trade tax', () => {
  it('reports a carryback above the loss instead of failing', () => {
    const run = (loss: number, corporate_loss_carryback: number) =>
      corporateTaxes(
        input([account('6815', loss)], {
          founding_year: false,
          corporate_loss_carryforward: 0,
          corporate_loss_carryback: toMinor(corporate_loss_carryback),
        }),
      );
    const open = (r: ReturnType<typeof run>) =>
      r.missing.some((m) => m.code === 'corporate_loss_carryback');
    expect(open(run(500, 500))).toBe(false);
    expect(open(run(500, 600))).toBe(true);
    expect(run(500, 600).corporate.loss_carryforward).toBe(0);
    // § 10d Abs. 1 EStG: at most 1,000,000.
    const large = run(2_000_000, 1_500_000);
    expect(open(large)).toBe(true);
    expect(large.corporate.loss_carryforward).toBe(toMinor(1_000_000));
  });

  it('computes a founding year with add-backs by hand', () => {
    // Revenue 20,000; costs 7,000; meals 70 + 30; prepaid corporate tax 500,
    // surcharge 27.50, trade tax 600. Result 11,772.50.
    // Income: 11,772.50 + 500 + 27.50 + 600 + 30 = 12,930.
    // Corporate tax 15 % = 1,939.50, rounded to 1,939. Surcharge 106.645,
    // cut to 106.64. Trade tax: 12,900 x 3.5 % = 451.50, rounded down to 451,
    // x 410 % = 1,849.10.
    const result = corporateTaxes(
      input([
        account('4400', -20_000),
        account('6300', 7_000),
        account('6640', 70),
        account('6644', 30),
        account('7600', 500),
        account('7608', 27.5),
        account('7610', 600),
      ]),
    );
    expect(result.missing).toEqual([]);
    expect(result.corporate.income).toBe(eur(12_930));
    expect(result.corporate.tax).toBe(eur(1_939));
    expect(result.solidarity.tax).toBe(eur(106.64));
    expect(result.trade.taxable_income).toBe(eur(12_900));
    expect(result.trade.base_amount).toBe(eur(451));
    expect(result.trade.tax).toBe(eur(1_849.1));
    expect(result.to_book).toEqual({
      corporate: eur(1_439),
      solidarity: eur(79.14),
      trade: eur(1_249.1),
    });
  });

  it('keeps the unrounded base amount of years before 2026', () => {
    const accounts = [account('4400', -20_000), account('6300', 7_100)];
    const of = (year: number) =>
      corporateTaxes({ ...input(accounts), year }).trade;
    expect(of(2025)).toMatchObject({ base_amount: eur(451.5) });
    expect(of(2025).tax).toBe(eur(1_851.15));
    expect(of(2026)).toMatchObject({ base_amount: eur(451) });
    expect(of(2026).tax).toBe(eur(1_849.1));
  });

  it('does not change once the taxes are booked', () => {
    const result = corporateTaxes(
      input([
        account('4400', -10_000),
        account('7600', 1_500),
        account('7608', 82.5),
        account('7610', 1_435),
      ]),
    );
    expect(result.to_book).toEqual({ corporate: 0, solidarity: 0, trade: 0 });
  });

  it('uses separate losses per tax in the following year', () => {
    // Income 5,000. Corporate loss 3,000, trade loss 2,350.
    // Corporate: 2,000 x 15 % = 300, surcharge 16.50.
    // Trade: 2,650, rounded to 2,600 x 3.5 % = 91 x 400 % = 364.
    const result = corporateTaxes(
      input([account('4400', -5_000)], {
        founding_year: false,
        trade_tax_rate: 400,
        corporate_loss_carryforward: eur(3_000),
        trade_loss_carryforward: eur(2_350),
        corporate_donation_carryforward: 0,
        trade_donation_carryforward: 0,
      }),
    );
    expect(result.missing).toEqual([]);
    expect(result.corporate).toMatchObject({
      loss_used: eur(3_000),
      loss_carryforward: 0,
      taxable_income: eur(2_000),
      tax: eur(300),
    });
    expect(result.solidarity.tax).toBe(eur(16.5));
    expect(result.trade).toMatchObject({
      loss_carryforward: 0,
      taxable_income: eur(2_600),
      tax: eur(364),
    });
  });

  it('reports missing facts instead of assuming zero', () => {
    const result = corporateTaxes(
      input([account('4400', -5_000), account('6640', 100)], {
        founding_year: false,
        trade_tax_rate: null,
        hidden_distributions: null,
        balance_adjustments: null,
      }),
    );
    expect(result.missing.map((m) => m.code)).toEqual([
      'entertainment_split',
      'balance_adjustments',
      'hidden_distributions',
      'corporate_donation_carryforward',
      'corporate_loss_carryforward',
      'trade_donation_carryforward',
      'trade_loss_carryforward',
      'trade_tax_rate',
    ]);
    expect(result.trade.tax).toBeNull();
    expect(result.corporate.loss_carryforward).toBeNull();
  });

  it('keeps the loss of the first year for both taxes', () => {
    const result = corporateTaxes(input([account('6300', 800)]));
    expect(result.corporate).toMatchObject({
      tax: 0,
      loss_carryforward: eur(800),
    });
    expect(result.trade).toMatchObject({
      tax: 0,
      loss_carryforward: eur(800),
    });
  });

  it('limits donations and adds rents above the allowance', () => {
    // Income before donations 1,000,000. Limit 20 % = 200,000 of 250,000.
    // Rents: 700,000 x 1/2 = 350,000, minus 200,000, a quarter = 37,500.
    const result = corporateTaxes(
      input(
        [
          account('4400', -1_700_000),
          account('6310', 700_000),
          account('6393', 250_000),
        ],
        { confirmed_donations: eur(250_000) },
      ),
    );
    expect(result.corporate).toMatchObject({
      income: eur(1_000_000),
      deductible_donations: eur(200_000),
      donation_carryforward: eur(50_000),
      taxable_income: eur(800_000),
    });
    expect(result.trade).toMatchObject({
      add_back: eur(37_500),
      taxable_income: eur(837_500),
    });
  });

  it('applies the minimum taxation above one million', () => {
    // 1,000,000 + 70 % of 500,000 = 1,350,000; trade tax 60 %: 1,300,000.
    expect(lossDeduction(eur(1_500_000), eur(2_000_000), 70).used).toBe(
      eur(1_350_000),
    );
    expect(lossDeduction(eur(1_500_000), eur(2_000_000), 60).used).toBe(
      eur(1_300_000),
    );
  });

  it('follows the rates of § 23 KStG', () => {
    expect([2026, 2027, 2028, 2031, 2032, 2040].map(corporateTaxRate)).toEqual([
      15, 15, 14, 11, 10, 10,
    ]);
  });
});
