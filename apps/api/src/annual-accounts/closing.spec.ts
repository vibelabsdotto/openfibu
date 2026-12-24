import { fromMinor, toMinor } from '../money';
import {
  closingFacts,
  composeClosing,
  type AnnualClosing,
  type ClosingFacts,
} from './closing';
import type { Answers } from './questions';
import type { AccountBalance } from './statements';
import { firstTraits } from './traits';
import { closingEBilanz, ebilanzXml } from './xbrl';

const eur = (value: number) => toMinor(value);

const DATES = {
  corporate_tax: { date: '2027-08-02', basis: '' },
  trade_tax: { date: '2027-08-02', basis: '' },
  vat: { date: '2027-08-02', basis: '' },
  publication: { date: '2027-12-31', basis: '' },
};
const COMPANY: ClosingFacts['company'] = {
  name: 'Muster UG (haftungsbeschränkt)',
  street: 'Testweg 1',
  zip: '10115',
  city: 'Berlin',
  registered_office: 'Berlin',
  register_court: 'Berlin (Charlottenburg)',
  register_number: 'HRB 1',
  legal_form: 'UG (haftungsbeschränkt)',
  legal_form_key: 'ug',
  tax_office: 'Berlin',
  municipality: 'Berlin',
  phone: '030 1',
  email: 'post@example.org',
  managers: ['Erika Muster'],
  management_label: 'Geschäftsführer',
  shareholder_label: 'Gesellschafter',
  assembly: 'Gesellschafterversammlung',
};
const ANSWERS: Answers = {
  tax_number: '1121081508150',
  tax_office_number: '1121',
  business: 'Entwicklung von Software',
  employees: 0,
  shareholders_changed: false,
  voting_rights_differ: false,
  shareholder_contracts: false,
  hidden_distributions: 0,
  private_on_company: false,
  missing_receipts: false,
  doubtful_receivables: false,
  disputes: false,
  assets_gone: false,
  gifts: false,
  planned_investments: false,
  relocation: false,
  artists: false,
  tax_statement: false,
  cross_border_arrangement: false,
  closing_costs: 100,
  liabilities_for_others: false,
  management_loans: false,
};

/** Books of a year: account -> [before the year, movement], EUR. */
type Books = Record<string, [number, number]>;
const balances = (books: Books): AccountBalance[] =>
  Object.entries(books).map(([number, [opening, movement]]) => ({
    number,
    name: `Konto ${number}`,
    opening: eur(opening),
    closing: eur(opening) + eur(movement),
  }));

const founding = (books: Books): ClosingFacts => ({
  period: {
    year: 2026,
    from: '2026-07-01',
    to: '2026-12-31',
    short: true,
    founding_year: true,
  },
  previous_period: null,
  company: COMPANY,
  company_issues: [],
  partners: [
    {
      name: 'Erika Muster',
      address: 'Testweg 1, 10115 Berlin',
      contribution: eur(1_000),
      share_percent: '100',
      joined_on: '2026-07-01',
    },
  ],
  share_capital: eur(1_000),
  trade_tax_rate: 410,
  allowances: { corporate: 0, trade: 0 },
  traits: firstTraits(true),
  owners: [],
  capital_movements: [],
  unassigned_capital: [],
  reserve_rule: { rate: null, minimum: null, cap_rate: null },
  charity: null,
  dates: DATES,
  stored_size: null,
  balances: balances(books),
  previous_balances: null,
  opening_day: [
    { number: '1800', name: 'Bank', balance: eur(1_000) },
    { number: '2900', name: 'Gezeichnetes Kapital', balance: eur(-1_000) },
  ],
  chart: Object.keys(books),
  assets: [],
  asset_issues: [],
  assets_pending: [],
  drafts: 0,
  source_issues: [],
  foreign_currency: 0,
  vat_status: 'regular',
  vat_method: 'soll',
  vat_special_prepayment: false,
  vat: {
    basis_19: eur(1_200),
    tax_19: eur(228),
    basis_7: 0,
    tax_7: 0,
    eu_b2b_services: 0,
    eu_services_basis: 0,
    eu_services_tax: 0,
    other_reverse_charge_basis: 0,
    other_reverse_charge_tax: 0,
    input_invoices: eur(152),
    input_reverse_charge: 0,
    advance_missing: [],
  },
  vat_filed: eur(76),
  vat_issues: [],
  booked: [],
  locked_periods: [],
  answers: ANSWERS,
  adjustments: [],
  account_positions: {},
  deferrals: [],
  previous_deferrals: [],
  resolution: {
    prepared_on: '2027-03-01',
    adopted_on: '2027-03-15',
    place: 'Berlin',
    other_reserves: 0,
    distribution: 0,
  },
  items: [],
  previous_closing: null,
  submitted: [],
});

/** Books every open proposal and confirms every point a person decides, as a
 * user would, until nothing changes any more. */
function work(facts: ClosingFacts): { facts: ClosingFacts; booked: string[] } {
  const booked: string[] = [];
  let current = facts;
  for (let round = 0; round < 8; round++) {
    const result = composeClosing(current);
    const open = result.proposals.find((p) => p.status === 'open');
    if (open) {
      booked.push(`${open.debit}/${open.credit} ${fromMinor(open.amount)}`);
      const list = current.balances.map((a) => ({ ...a }));
      for (const [number, sign] of [
        [open.debit, 1],
        [open.credit, -1],
      ] as const) {
        let account = list.find((a) => a.number === number);
        if (!account) {
          account = { number, name: number, opening: 0, closing: 0 };
          list.push(account);
        }
        account.closing += sign * open.amount;
      }
      current = {
        ...current,
        balances: list,
        booked: [
          ...current.booked,
          {
            id: open.key,
            status: 'posted',
            amount: open.amount,
            document_number: open.document_number,
          },
        ],
      };
    }
    current = {
      ...current,
      items: composeClosing(current)
        .items.filter((i) => i.check === 'person')
        .map((i) => ({
          key: i.key,
          status: 'done' as const,
          reason: '',
          confirmed: i.fingerprint,
        })),
    };
  }
  return { facts: current, booked };
}
const openItems = (closing: AnnualClosing) =>
  closing.items
    .filter((i) => i.status === 'open')
    .map((i) => ({ key: i.key, missing: i.missing }));
const pack = (closing: AnnualClosing, key: string) =>
  closing.packages.find((p) => p.key === key)!;

/** 1,200 revenue, 800 office costs, both with 19 % VAT. */
const PROFIT: Books = {
  '1800': [0, 1_476],
  '2900': [0, -1_000],
  '4400': [0, -1_200],
  '3806': [0, -228],
  '6815': [0, 800],
  '1406': [0, 152],
};

describe('closing of a founding year', () => {
  it('books costs, taxes and reserve in this order and gets ready', () => {
    // 1,200 - 800 - 100 closing costs = 300 before taxes.
    // Trade tax: 300 x 3.5 % = 10.50, down to 10, x 410 % = 41.
    // Corporate tax 15 % = 45, solidarity 5.5 % = 2.475, cut to 2.47.
    // 300 - 88.47 = 211.53, a quarter is 52.89.
    const { facts, booked } = work(founding(PROFIT));
    expect(booked).toEqual([
      '6827/3095 100',
      '7610/3035 41',
      '7600/3040 45',
      '7608/3040 2.47',
      '7765/2930 52.89',
    ]);
    const result = composeClosing(facts);
    expect(openItems(result)).toEqual([]);
    expect(result.statements.equity).toMatchObject({
      net_income: eur(211.53),
      balance_profit: eur(158.64),
      total: eur(1_211.53),
    });
    expect(result.packages.map((p) => [p.key, p.ready, p.missing])).toEqual([
      ['opening_ebilanz', true, []],
      ['ebilanz', true, []],
      ['corporate_tax', true, []],
      ['trade_tax', true, []],
      ['vat', true, []],
      ['register', true, []],
    ]);
    expect(result.submission_ready).toBe(true);
    // 228 - 152 - 76 declared: nothing left to pay.
    expect(
      result.forms
        .find((f) => f.key === 'vat')!
        .sheets[0].lines.find((l) => l.code === '820')!.value,
    ).toBe(0);
    // 31 July 2027 is a Saturday.
    expect(pack(result, 'corporate_tax').due_on).toBe('2027-08-02');
    expect(pack(result, 'register').due_on).toBe('2027-12-31');
  });

  it('never fills in a missing answer and names what is open', () => {
    const base = founding(PROFIT);
    const { hidden_distributions, ...rest } = base.answers;
    void hidden_distributions;
    const result = composeClosing({
      ...base,
      answers: rest,
      adjustments: null,
      deferrals: null,
      resolution: null,
    });
    expect(result.accounts_ready).toBe(false);
    expect(result.submission_ready).toBe(false);
    expect(openItems(result).map((i) => i.key)).toEqual(
      expect.arrayContaining([
        'bank',
        'deferrals',
        'provisions',
        'shareholder_questions',
        'tax_adjustments',
        'taxes',
        'prepared',
        'adopted',
      ]),
    );
    // Taxes wait for everything before them.
    expect(
      result.proposals.filter((p) => p.item === 'taxes').map((p) => p.status),
    ).toEqual(['waiting', 'waiting', 'waiting']);
    expect(result.packages.some((p) => p.ready)).toBe(false);
  });

  it('withdraws a confirmation when the figures change', () => {
    const { facts } = work(founding(PROFIT));
    const bank = facts.balances.map((a) =>
      a.number === '1800'
        ? { ...a, closing: a.closing - eur(10) }
        : a.number === '6815'
          ? { ...a, closing: a.closing + eur(10) }
          : a,
    );
    const result = composeClosing({ ...facts, balances: bank });
    expect(result.items.find((i) => i.key === 'bank')).toMatchObject({
      status: 'open',
      changed: true,
    });
    expect(result.submission_ready).toBe(false);
  });

  it('keeps a frozen version valid through a new wording, not a new figure', () => {
    const { facts } = work(founding(PROFIT));
    const frozen = composeClosing(facts);
    const worded: AnnualClosing = {
      ...frozen,
      items: frozen.items.map((i) => ({ ...i, title: 'Neu' })),
      forms: [],
    };
    expect(closingFacts(worded)).toEqual(closingFacts(frozen));
    // A version from before the allowances of §§ 24 KStG, 11 GewStG.
    const older = JSON.parse(
      JSON.stringify(frozen, (key, value: unknown) =>
        key === 'allowance' ? undefined : value,
      ),
    ) as AnnualClosing;
    expect(closingFacts(older)).toEqual(closingFacts(frozen));
    const [answered, skipped] = [
      composeClosing({
        ...facts,
        answers: { ...facts.answers, hidden_distributions: 10 },
      }),
      {
        ...frozen,
        packages: frozen.packages.map((p) => ({ ...p, needed: false })),
      },
    ];
    expect(closingFacts(answered)).not.toEqual(closingFacts(frozen));
    expect(closingFacts(skipped)).not.toEqual(closingFacts(frozen));
  });

  it('does not offer the reserve again while the use of the result has a draft', () => {
    const { facts } = work(founding(PROFIT));
    const result = composeClosing({
      ...facts,
      // The posted reserve is taken back, the draft stands elsewhere.
      balances: facts.balances.map((a) =>
        ['7765', '2930'].includes(a.number) ? { ...a, closing: 0 } : a,
      ),
      drafts: 1,
      booked: [
        ...facts.booked.filter((b) => b.id !== 'ruecklage'),
        {
          id: 'elsewhere',
          status: 'draft',
          amount: eur(52.89),
          document_number: `JA${facts.period.year}-RUECKLAGE`,
          elsewhere: true,
        },
      ],
    });
    expect(result.proposals).toEqual([
      expect.objectContaining({
        key: 'ruecklage',
        status: 'draft',
        booking_id: 'elsewhere',
        amount: eur(52.89),
      }),
    ]);
  });

  it('does not hold up a tax because of the draft of another tax', () => {
    const { facts } = work(founding(PROFIT));
    const open = {
      ...facts,
      booked: facts.booked.map((b) =>
        b.document_number.endsWith('-GEWST') ? { ...b, status: 'draft' } : b,
      ),
      balances: facts.balances.filter(
        (a) => !['7600', '7608', '3040', '7765', '2930'].includes(a.number),
      ),
      drafts: 1,
    };
    const status = (drafts: number) =>
      composeClosing({ ...open, drafts }).proposals.find((p) => p.key === 'kst')
        ?.status;
    expect(status(1)).toBe('open');
    expect(status(2)).toBe('waiting');
  });

  it('does not let a person dismiss a difference in the books', () => {
    const { facts } = work(founding(PROFIT));
    const result = composeClosing({
      ...facts,
      share_capital: eur(2_000),
      items: [
        ...facts.items,
        {
          key: 'capital',
          status: 'not_applicable',
          reason: 'passt',
          confirmed: null,
        },
      ],
    });
    expect(result.items.find((i) => i.key === 'capital')!.status).toBe('open');
  });

  it('keeps the tax proposals behind a closed month', () => {
    const base = founding(PROFIT);
    const result = composeClosing({ ...base, locked_periods: ['2026-12'] });
    expect(result.proposals[0]).toMatchObject({
      key: 'rst-abschluss',
      status: 'waiting',
    });
    expect(result.proposals[0].note).toContain('Dezember 2026');
  });
});

describe('E-Bilanz of a closing', () => {
  const value = (closing: AnnualClosing, id: string, which = 'annual') =>
    eur(
      (closingEBilanz(
        closing,
        which as 'annual' | 'opening',
        '2027-05-31',
      )!.computed.values.get(id) ?? Number.NaN) / 100,
    );

  it('states the same figures as the closing and its import file', () => {
    const { facts } = work(founding(PROFIT));
    const result = composeClosing(facts);
    const { equity, totals } = result.statements;
    expect(value(result, 'bs.ass')).toBe(totals.assets);
    expect(value(result, 'is.netIncome')).toBe(equity.net_income);
    expect(value(result, 'bs.eqLiab.equity.profitLoss')).toBe(
      equity.balance_profit,
    );
    expect(value(result, 'bs.ass', 'opening')).toBe(eur(1_000));
    const files = result.ebilanz;
    for (const p of files.positions) expect(value(result, p.id)).toBe(p.amount);
    for (const [, field, amount] of files.ini.matchAll(
      /de-gaap-ci:(BVV\.[\w.]+)="\[(-?[\d,]+)\]"/g,
    ))
      expect(value(result, field)).toBe(eur(Number(amount.replace(',', '.'))));
  });

  it('reads a frozen version without anything new in it', () => {
    const { facts } = work(founding(PROFIT));
    const live = composeClosing(facts);
    const frozen = JSON.parse(JSON.stringify(live)) as AnnualClosing;
    const file = (c: AnnualClosing) =>
      ebilanzXml(closingEBilanz(c, 'annual', '2027-05-31')!);
    expect(file(frozen)).toBe(file(live));
  });

  it('asks for the position of a deviation and then reconciles it', () => {
    const { facts } = work(founding(PROFIT));
    const label = 'Rückstellung';
    const open = composeClosing({
      ...facts,
      adjustments: [{ label, amount: eur(60) }],
    });
    expect(pack(open, 'ebilanz').missing).toEqual(
      expect.arrayContaining([expect.stringContaining(label)]),
    );
    const report = closingEBilanz(
      composeClosing({
        ...facts,
        adjustments: [
          {
            label,
            amount: eur(60),
            position: 'bs.eqLiab.accruals.other.uncertainLiab.other',
          },
        ],
      }),
      'annual',
      '2027-05-31',
    )!;
    expect(report.issues).toEqual([]);
    expect(report.report.standard).toBe('commercial');
    expect(report.computed.transfers).toEqual(
      expect.arrayContaining([
        {
          id: 'bs.eqLiab.accruals.other.uncertainLiab.other',
          current: -6_000,
          earlier: 0,
        },
        { id: 'is.netIncome', current: 6_000, earlier: 0 },
      ]),
    );
  });
});

describe('closing of the year after a loss', () => {
  // First year: 500 loss. Second year: 3,000 revenue, 900 costs.
  const BOOKS: Books = {
    '1800': [500, 2_499],
    '2900': [-1_000, 0],
    '6815': [500, 900],
    '4400': [0, -3_000],
    '3806': [0, -570],
    '1406': [0, 171],
  };
  const later = (): ClosingFacts => ({
    ...founding(BOOKS),
    period: {
      year: 2027,
      from: '2027-01-01',
      to: '2027-12-31',
      short: false,
      founding_year: false,
    },
    previous_period: { from: '2026-07-01', to: '2026-12-31' },
    previous_balances: balances({
      '1800': [0, 500],
      '2900': [0, -1_000],
      '6815': [0, 500],
    }),
    opening_day: null,
    // No official VAT form for this year yet.
    vat: null,
    vat_filed: 0,
    vat_issues: [{ code: 'vat_year_unsupported', message: 'Kein Formular.' }],
    answers: {
      ...ANSWERS,
      loss_lost: 0,
      corporate_loss_carryforward: 500,
      trade_loss_carryforward: 500,
      contribution_account: 0,
      corporate_donation_carryforward: 0,
      trade_donation_carryforward: 0,
    },
    previous_closing: { assets: eur(500), equity: eur(500) },
  });

  it('deducts the loss before tax and before the reserve', () => {
    // 3,000 - 900 - 100 = 2,000, less 500 loss = 1,500.
    // Trade tax: 1,500 x 3.5 % = 52.50, down to 52, x 410 % = 213.20.
    // Corporate tax 225, solidarity 12.375, cut to 12.37.
    // 2,000 - 450.57 = 1,549.43; (1,549.43 - 500) / 4 = 262.3575 -> 262.36.
    const { facts, booked } = work(later());
    expect(booked).toEqual([
      '6827/3095 100',
      '7610/3035 213.2',
      '7600/3040 225',
      '7608/3040 12.37',
      '7765/2930 262.36',
    ]);
    const result = composeClosing(facts);
    expect(openItems(result)).toEqual([]);
    expect(result.accounts_ready).toBe(true);
    // 1,549.43 - 500 - 262.36
    expect(result.statements.equity.balance_profit).toBe(eur(787.07));
    expect(result.taxes.corporate).toMatchObject({ tax: eur(225) });
  });

  it('is not ready while a form does not exist yet, unless it is done elsewhere', () => {
    const { facts } = work(later());
    const blocked = composeClosing(facts);
    expect(blocked.submission_ready).toBe(false);
    expect(pack(blocked, 'vat')).toMatchObject({
      needed: true,
      ready: false,
      can_skip: true,
    });
    // Taxonomy 6.10 is stored; only the import file for myebilanz stays 6.9.
    expect(pack(blocked, 'ebilanz')).toMatchObject({
      ready: true,
      can_skip: false,
      files: [{ name: 'openfibu-ebilanz-2027.xbrl', label: 'E-Bilanz (XBRL)' }],
    });
    const elsewhere = composeClosing({
      ...facts,
      items: [
        ...facts.items,
        ...['vat', 'corporate_tax'].map((key) => ({
          key: `package:${key}`,
          status: 'not_applicable' as const,
          reason: 'Macht die Steuerberatung.',
          confirmed: null,
        })),
      ],
    });
    expect(pack(elsewhere, 'vat').needed).toBe(false);
    // Only what cannot be computed here may be handed over.
    expect(pack(elsewhere, 'corporate_tax').needed).toBe(true);
    expect(elsewhere.submission_ready).toBe(true);
  });
});
