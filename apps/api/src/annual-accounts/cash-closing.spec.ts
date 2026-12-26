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
import type { BodyFacts } from './separate-income';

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
  asset_gaps: [],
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
        receipts: eur(business),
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
    funds_exempt: true,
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

  const bodyFacts = (change: Partial<BodyFacts> = {}): BodyFacts => ({
    members: true,
    registered: true,
    unassigned: 0,
    spheres: [],
    business: false,
    fees: eur(8_000),
    ideal_open: [],
    capital: [],
    rental: [],
    other: [],
    asset_open: [],
    asset_costs: [],
    asset_vat: false,
    taxes: [],
    net_assets: eur(30_000),
    endowment: null,
    exchange_reserve: 0,
    federal_state: 'BY',
    report: { title: '', issuer: '', subtitle: '', sections: [] },
    ...change,
  });
  const no = [
    'body_exempt',
    'body_special_fees',
    'body_abroad',
    'body_restructured',
    'body_farming',
    'body_holdings',
    'capital_special',
    'body_related',
    'several_businesses',
    'bookkeeping_duty',
    'fees_for_service',
    'rental_special',
    'body_tax_requested',
    'endowment_reduced',
  ];
  const bodyAnswers = {
    ...facts().answers,
    ...Object.fromEntries(no.map((key) => [key, false])),
    fees_vat: 'untaxed',
    business_name: 'Vereinsheim',
    corporate_loss_carryforward: 0,
    corporate_donation_carryforward: 0,
    trade_donation_carryforward: 0,
  };
  const part = (c: ReturnType<typeof composeCashClosing>, name: string) =>
    c.forms.flatMap((f) => f.sheets).find((s) => s.part === name);
  const line = (
    c: ReturnType<typeof composeCashClosing>,
    name: string,
    number: string,
  ) => part(c, name)?.lines.find((l) => l.line === number)?.value;

  const association = () =>
    facts({
      ...body,
      euer: euer([acc('4400', 45_000), acc('6310', -25_000)]),
      body: bodyFacts({
        business: true,
        capital: [acc('7100', 2_400)],
        taxes: [acc('7630', 600), acc('7633', 33)],
      }),
      answers: {
        ...bodyAnswers,
        creditable_capital_yields_tax: 600,
        creditable_capital_yields_solidarity: 33,
      },
    });

  it('taxes each kind of income of an association on its own', () => {
    const c = confirmed(association());
    expect(c.taxes?.missing).toEqual([]);
    // 20,000 + (2,400 - 1,000) - 5,000 = 16,400 x 15 %, 5.5 % on it
    expect(c.taxes?.corporate.income).toBe(eur(21_400));
    expect(c.taxes?.corporate.taxable_income).toBe(eur(16_400));
    expect(c.taxes?.corporate.tax).toBe(eur(2_460));
    expect(c.taxes?.solidarity.tax).toBe(eur(135.3));
    // Only the business: 15,000 x 3.5 % x 410 %
    expect(c.taxes?.trade.income).toBe(eur(20_000));
    expect(c.taxes?.trade.tax).toBe(eur(2_152.5));
    expect(line(c, 'Anlage ZVE', '11')).toBe(eur(1_400));
    expect(line(c, 'Anlage GK', '12')).toBe(eur(20_000));
    expect(line(c, 'Anlage WA', '2')).toBe(eur(600));
    expect(c.items.filter((i) => i.status === 'open')).toEqual([]);
    expect(c.packages.map((p) => [p.key, p.needed, p.missing])).toEqual([
      ['assembly', true, []],
      ['euer', true, []],
      ['corporate_tax', true, []],
      ['trade_tax', true, []],
      ['vat', false, []],
    ]);
    expect(c.submission_ready).toBe(true);
  });

  it('proposes the tax the bank kept back until it is booked', () => {
    const f = association();
    const year = (
      booked: number,
      closing_entries: CashFacts['closing_entries'] = [],
      tax = 600,
    ) =>
      confirmed({
        ...f,
        closing_entries,
        body: {
          ...f.body!,
          capital: [acc('7110', 1_767 + booked)],
          taxes: booked ? [acc('7630', 600), acc('7633', 33)] : [],
        },
        answers: {
          ...f.answers,
          interest_net: true,
          creditable_capital_yields_tax: tax,
        },
      });
    const open = year(0);
    expect(
      open.proposals!.map((p) => [p.key, p.debit, p.credit, p.amount]),
    ).toEqual([
      ['kapest', '7630', '7110', eur(600)],
      ['soli', '7633', '7110', eur(33)],
    ]);
    expect(open.items.find((i) => i.key === 'income_kinds')?.status).toBe(
      'open',
    );
    const draft = year(0, [
      {
        id: 'b1',
        status: 'draft',
        amount: eur(600),
        document_number: 'JA2026-KAPEST',
      },
    ]);
    expect(draft.proposals!.map((p) => p.status)).toEqual(['draft', 'open']);
    const done = year(633);
    expect(done.proposals).toEqual([]);
    expect(done.submission_ready).toBe(true);
    // Yes, but nothing entered: the tax is still missing.
    expect(year(0, [], 0).submission_ready).toBe(false);
  });

  it('leaves an association that only has fees without tax', () => {
    const c = confirmed(
      facts({ ...body, euer: null, body: bodyFacts(), answers: bodyAnswers }),
    );
    expect(c.taxes?.corporate.tax).toBe(0);
    expect(c.taxes?.corporate.income).toBe(0);
    expect(c.taxes?.missing).toEqual([]);
    const kst = c.packages.find((p) => p.key === 'corporate_tax')!;
    expect(kst.needed).toBe(false);
    expect(kst.reason).toContain('NV-Bescheinigung');
    expect(c.packages.some((p) => p.key === 'trade_tax')).toBe(false);
    expect(c.submission_ready).toBe(true);
    // The tax office asked: the return stays, whatever the income is.
    expect(
      composeCashClosing(
        facts({
          ...body,
          euer: null,
          body: bodyFacts(),
          answers: { ...bodyAnswers, body_tax_requested: true },
        }),
      ).packages.find((p) => p.key === 'corporate_tax')?.needed,
    ).toBe(true);
  });

  it('taxes interest and rent of a foundation, without trade tax', () => {
    const c = confirmed(
      facts({
        ...body,
        euer: null,
        assets: [
          {
            account: '0240',
            cost: eur(250_000),
            acquired_at: '2020-01-01',
            disposed_at: null,
            depreciation_year: eur(5_000),
            depreciation_total: eur(35_000),
          },
        ],
        body: bodyFacts({
          members: false,
          fees: 0,
          capital: [acc('7100', 3_000)],
          rental: [acc('4860', 24_000)],
          asset_costs: [acc('6350', 6_100)],
        }),
        answers: {
          ...bodyAnswers,
          foundation_kind: 'general',
          interest_net: false,
          rental_costs: 6_000,
          rental_depreciation: 5_000,
          purpose_report: 'Zwei Preise vergeben.',
          endowment_amount: 25_000,
        },
      }),
    );
    // 3,000 - 1,000 and 24,000 - 6,000 - 5,000: 15,000 - 5,000 = 10,000
    expect(c.taxes?.missing).toEqual([]);
    expect(c.taxes?.corporate.income).toBe(eur(15_000));
    expect(c.taxes?.corporate.tax).toBe(eur(1_500));
    expect(c.taxes?.solidarity.tax).toBe(eur(82.5));
    expect(line(c, 'Anlage ZVE', '12')).toBe(eur(13_000));
    expect(part(c, 'Anlage GK')).toBeUndefined();
    expect(c.items.filter((i) => i.status === 'open')).toEqual([]);
    const supervision = c.packages.find((p) => p.key === 'supervision')!;
    expect(supervision.due_on).toBe('2027-09-30');
    expect(c.submission_ready).toBe(true);
    expect(c.signature?.document).toBe('jahresrechnung.pdf');
  });

  it('keeps cases open that the calculation is not built for', () => {
    const f = association();
    const open = (answers: Record<string, unknown>, b?: Partial<BodyFacts>) =>
      confirmed({
        ...f,
        body: { ...f.body!, ...b },
        answers: { ...f.answers, ...answers } as CashFacts['answers'],
      });
    for (const key of ['body_exempt', 'several_businesses', 'body_related']) {
      const c = open({ [key]: true });
      expect(c.items.find((i) => i.key === 'body')?.status).toBe('open');
      expect(c.submission_ready).toBe(false);
    }
    expect(open({}, { unassigned: 2 }).submission_ready).toBe(false);
    expect(open({}, { asset_open: [acc('7000', 500)] }).submission_ready).toBe(
      false,
    );
    // Fees are free only for members, § 8 Abs. 5 KStG.
    expect(
      open({}, { members: false, ideal_open: [acc('4090', 500)] })
        .submission_ready,
    ).toBe(false);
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
