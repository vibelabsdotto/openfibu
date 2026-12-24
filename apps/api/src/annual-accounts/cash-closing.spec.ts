import { euerForm } from '../euer/form';
import { toMinor } from '../money';
import {
  cashClosingFacts,
  composeCashClosing,
  type CashFacts,
  type CharityFacts,
} from './cash-closing';
import { assetRegister, cashProfit, partnerResults } from './cash-profit';
import { assetSchedule } from './asset-schedule';

const eur = toMinor;
const NOTHING = { date: null, basis: '' };
const DATES = {
  corporate_tax: NOTHING,
  owner_tax: { date: '2027-08-02', basis: '' },
  profit_assessment: { date: '2027-08-02', basis: '' },
  trade_tax: NOTHING,
  vat: NOTHING,
  publication: NOTHING,
};
const acc = (account: string, amount: number) => ({
  account,
  name: account,
  amount: eur(amount),
});
const euer = (accounts: ReturnType<typeof acc>[]): CashFacts['euer'] => ({
  accounts,
  form: euerForm({
    year: 2026,
    accounts,
    vat_office: {
      refunded: 0,
      paid: -(accounts.find((a) => a.account === '3820')?.amount ?? 0),
    },
    small_business: false,
  }),
  ten_days: [],
});

const facts = (change: Partial<CashFacts> = {}): CashFacts => ({
  period: {
    year: 2026,
    from: '2026-01-01',
    to: '2026-12-31',
    short: false,
    founding_year: false,
  },
  company: {
    name: 'Muster',
    street: 'Testweg 1',
    zip: '10115',
    city: 'Berlin',
    registered_office: 'Berlin',
    register_court: '',
    register_number: '',
    legal_form: 'Einzelunternehmen',
    legal_form_key: 'sole_trader',
    tax_office: 'Berlin',
    municipality: 'Berlin',
    phone: '',
    email: '',
    managers: [],
    management_label: 'Leitung',
    shareholder_label: 'Inhaber',
    assembly: null,
  },
  company_issues: [],
  rules: {
    capital: 'owner',
    activity: 'commercial',
    income_tax: 'owner',
    trade_tax: 'yes',
    allowances: { corporate: 0, trade: eur(24_500) },
  },
  partners: [],
  trade_tax_rate: 410,
  dates: DATES,
  euer: euer([
    acc('4400', 90_000),
    acc('vat-received', 17_100),
    acc('6310', -12_000),
    acc('6640', -700),
    acc('6644', -300),
    acc('1406', -1_900),
  ]),
  overview: null,
  private_use_booked: 0,
  withdrawals: eur(30_000),
  contributions: 0,
  banks: [],
  assets: [],
  asset_names: {},
  asset_issues: [],
  assets_pending: [],
  low_value: [],
  drafts: 0,
  source_issues: [],
  foreign_currency: 0,
  vat_status: 'small_business',
  vat_method: 'ist',
  vat_special_prepayment: false,
  vat: null,
  vat_filed: 0,
  vat_issues: [],
  answers: {
    tax_number: '1121081508150',
    business: 'Handel',
    business_ended: false,
    property_moved: false,
    missing_receipts: false,
    gifts: false,
    artists: false,
    relocation: false,
    tax_statement: false,
    cross_border_arrangement: false,
    trade_tax_requested: false,
    trade_loss_carryforward: 0,
  },
  entries: [],
  partner_amounts: null,
  asset_groups: {},
  charity: null,
  community: null,
  items: [],
  submitted: [],
  ...change,
});

/** Confirms every open judgement with the figures it shows. */
const confirmed = (f: CashFacts) => {
  const { items } = composeCashClosing(f);
  return composeCashClosing({
    ...f,
    items: items.map((i) => ({
      key: i.key,
      status: 'done',
      reason: '',
      confirmed: i.fingerprint,
    })),
  });
};

describe('profit without a balance sheet', () => {
  it('adds what no payment shows on its official line', () => {
    const profit = cashProfit(
      facts().euer!.form!,
      [
        { key: 'private_car', amount: eur(4_800) },
        { key: 'vat_on_private', amount: eur(729.6) },
        { key: 'home_office_days', amount: eur(1_260) },
        { key: 'commute_costs', amount: eur(500) },
        { key: 'commute_allowance', amount: eur(300) },
        { key: 'iab', amount: eur(5_000) },
        { key: 'interest_4a', amount: 0 },
      ],
      false,
    );
    const line = (n: number) => profit.lines.find((l) => l.line === n)?.amount;
    // 90,000 + 17,100 + 4,800 + 729.60
    expect(line(23)).toBe(eur(112_629.6));
    expect(line(17)).toBe(eur(17_829.6));
    // 12,000 + 700 + 1,900 + 1,260 - 500 + 300; 300 of the meals are not
    // deductible.
    expect(line(76)).toBe(eur(15_660));
    expect(line(97)).toBe(0);
    expect(line(98)).toBe(eur(112_629.6 - 15_660 - 5_000));
  });

  it('keeps lines after 76 away from bodies that pay corporate tax', () => {
    const form = facts().euer!.form!;
    expect(cashProfit(form, [], true).lines.at(-1)?.line).toBe(76);
    expect(() => cashProfit(form, [{ key: 'iab', amount: 1 }], true)).toThrow(
      'unknown_euer_entry:iab',
    );
  });

  it('splits advance amounts first and the rest by weight', () => {
    const partner = (id: string, weight: number, loss = true) => ({
      id,
      name: id,
      weight,
      loss,
      joined_on: null,
      left_on: null,
    });
    const partners = [partner('a', 2), partner('b', 1, false)];
    const result = partnerResults(eur(100_000), partners, [
      { partner_id: 'b', prior: eur(10_000), special: eur(-500), share: null },
    ])!;
    expect(result.map((p) => [p.prior, p.share, p.total])).toEqual([
      [0, eur(60_000), eur(60_000)],
      [eur(10_000), eur(30_000), eur(39_500)],
    ]);
    // A loss only goes to those who take part in it.
    expect(
      partnerResults(eur(-900), partners, [])!.map((p) => p.share),
    ).toEqual([eur(-900), 0]);
    expect(
      partnerResults(eur(100), partners, [
        { partner_id: 'a', prior: 0, special: 0, share: eur(10) },
      ]),
    ).toBeNull();
  });

  it('puts assets on the lines of the register', () => {
    const { rows } = assetSchedule(
      [
        {
          account: '520',
          cost: eur(30_000),
          acquired_at: '2025-01-01',
          disposed_at: null,
          depreciation_year: eur(5_000),
          depreciation_total: eur(10_000),
        },
        {
          account: '0280',
          cost: eur(1_000),
          acquired_at: '2026-05-01',
          disposed_at: null,
          depreciation_year: 0,
          depreciation_total: 0,
        },
      ],
      { from: '2026-01-01', to: '2026-12-31' },
      new Map(),
    );
    const register = assetRegister(rows, {});
    expect(register.groups).toEqual([
      {
        group: 'vehicle',
        cost: eur(30_000),
        start: eur(25_000),
        additions: 0,
        depreciation: eur(5_000),
        disposals: 0,
        end: eur(20_000),
      },
    ]);
    expect(register.open.map((a) => a.account)).toEqual(['0280']);
    expect(assetRegister(rows, { '0280': 'building' }).open).toEqual([]);
  });
});

describe('closing without a balance sheet', () => {
  it('reaches the packages of a sole trader with trade tax', () => {
    const c = confirmed(facts());
    expect(c.items.filter((i) => i.status === 'open')).toEqual([]);
    // 107,100 income less 14,600 expenses
    expect(c.profit?.profit).toBe(eur(92_500));
    // Rent: half of 12,000 stays below the allowance for add-backs.
    // 92,500 - 24,500 = 68,000 x 3.5 % = 2,380 x 410 % = 9,758
    expect(c.taxes?.trade.base_amount).toBe(eur(2_380));
    expect(c.taxes?.trade.tax).toBe(eur(9_758));
    expect(c.packages.map((p) => [p.key, p.needed, p.ready])).toEqual([
      ['euer', true, true],
      ['owner_tax', true, true],
      ['trade_tax', true, true],
      ['vat', false, false],
    ]);
    expect(c.signature).toBeNull();
  });

  it('stays open until entries, accounts and private use are clear', () => {
    const c = composeCashClosing(
      facts({
        entries: null,
        private_use_booked: eur(100),
        euer: euer([acc('4400', 100), acc('4200', 50), acc('7310', -2_100)]),
      }),
    );
    const open = (key: string) =>
      c.items.find((i) => i.key === key)?.missing.join(' ');
    expect(open('accounts')).toContain('4200');
    expect(open('euer_lines')).toContain('§ 4 Abs. 4a EStG');
    expect(open('euer_lines')).toContain('private Nutzung');
    expect(c.packages[0].ready).toBe(false);
  });

  it('needs no trade tax return at or below the allowance', () => {
    const at = (income: number) =>
      composeCashClosing(
        facts({ euer: euer([acc('4400', income)]) }),
      ).packages.find((p) => p.key === 'trade_tax')!.needed;
    expect(at(24_500)).toBe(false);
    expect(at(24_501)).toBe(true);
  });

  it('adds income of a partner to the trade tax, not to the EÜR', () => {
    const partner = (id: string) => ({
      id,
      name: id,
      weight: 1,
      loss: true,
      joined_on: null,
      left_on: null,
    });
    const c = composeCashClosing(
      facts({
        rules: {
          capital: 'partners',
          activity: 'commercial',
          income_tax: 'partners',
          trade_tax: 'yes',
          allowances: { corporate: 0, trade: eur(24_500) },
        },
        euer: euer([acc('4400', 60_000)]),
        partners: [partner('a'), partner('b')],
        partner_amounts: [
          {
            partner_id: 'a',
            prior: eur(10_000),
            special: eur(2_000),
            share: null,
          },
        ],
      }),
    );
    expect(c.profit?.profit).toBe(eur(60_000));
    expect(c.partners.map((p) => p.total)).toEqual([eur(37_000), eur(25_000)]);
    // 62,000 - 24,500 = 37,500 x 3.5 % = 1,312.50, rounded down
    expect(c.taxes?.trade.base_amount).toBe(eur(1_312));
    expect(c.taxes?.missing).toEqual([]);
  });

  const charity = (business: number): CharityFacts => ({
    purposes: 'Sport',
    years: [
      {
        year: 2026,
        income: eur(business + 20_000),
        business: eur(business),
        business_expense: eur(10_000),
        purpose: 0,
        unassigned: 0,
      },
    ],
    spheres: [],
    business_limit: eur(50_000),
    reserves: [],
    assets_added: [],
    free_reserve_exceeded: 0,
    overdue_funds: 0,
    overdue_plans: 0,
    report: { title: '', issuer: '', subtitle: '', sections: [] },
  });
  const body = {
    rules: {
      capital: 'association',
      activity: 'nonprofit',
      income_tax: 'corporate',
      trade_tax: 'economic_only',
      allowances: { corporate: eur(5_000), trade: eur(5_000) },
    },
  } satisfies Partial<CashFacts>;

  it('leaves a charitable body below the limit without tax', () => {
    const c = composeCashClosing(
      facts({
        ...body,
        euer: null,
        charity: charity(50_000),
        answers: { ...facts().answers, statute_known: true },
      }),
    );
    expect(c.taxes).toBeNull();
    expect(c.packages.map((p) => p.key)).toEqual([
      'assembly',
      'corporate_tax',
      'vat',
    ]);
    const kst = c.forms.find((f) => f.key === 'corporate_tax')!;
    expect(kst.sheets.map((s) => s.part)).toEqual(['KSt 1', 'Anlage Gem']);
    expect(kst.sheets[1].lines.find((l) => l.line === '6')?.value).toBe('Ja');
    expect(c.signature?.document).toBe('kassenbericht.pdf');
  });

  it('taxes the business of a charitable body above the limit', () => {
    const c = composeCashClosing(
      facts({
        ...body,
        euer: euer([
          acc('4400', 60_000),
          acc('vat-received', 11_400),
          acc('5200', -30_000),
          acc('1406', -5_700),
          acc('3820', -5_700),
        ]),
        charity: charity(71_400),
        answers: {
          ...facts().answers,
          corporate_loss_carryforward: 0,
          corporate_donation_carryforward: 0,
          trade_donation_carryforward: 0,
        },
      }),
    );
    // 71,400 - 30,000 - 5,700 - 5,700
    expect(c.profit?.surplus).toBe(eur(30_000));
    expect(c.taxes?.missing).toEqual([]);
    // § 24 KStG: 25,000 x 15 %, then 5.5 %
    expect(c.taxes?.corporate.tax).toBe(eur(3_750));
    expect(c.taxes?.solidarity.tax).toBe(eur(206.25));
    // 25,000 x 3.5 % x 410 %
    expect(c.taxes?.trade.tax).toBe(eur(3_587.5));
    const kst = c.forms.find((f) => f.key === 'corporate_tax')!;
    expect(kst.sheets.map((sheet) => sheet.part)).toEqual([
      'KSt 1',
      'Anlage Gem',
      'Anlage GK',
      'Anlage ZVE',
    ]);
  });

  it('compares figures, not wording', () => {
    const a = composeCashClosing(facts());
    const b = composeCashClosing(facts({ withdrawals: eur(1) }));
    expect(cashClosingFacts(a)).toEqual(
      cashClosingFacts({
        ...a,
        reports: [],
        items: a.items.map((i) => ({ ...i, title: 'anders' })),
      }),
    );
    expect(cashClosingFacts(a)).not.toEqual(cashClosingFacts(b));
  });
});
