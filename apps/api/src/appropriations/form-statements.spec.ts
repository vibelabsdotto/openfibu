import type { AccountBalance } from '../annual-accounts/statements';
import { toMinor } from '../money';
import { capitalDevelopment, type CapitalPartner } from './capital-development';
import { formLayout, formStatements, type FormFacts } from './form-statements';

const eur = toMinor;
/** Debit positive, EUR. */
const account = (
  number: string,
  closing: number,
  opening = 0,
): AccountBalance => ({
  number,
  name: number,
  opening: eur(opening),
  closing: eur(closing),
});
const form = (values: Partial<FormFacts>): FormFacts => ({
  capital: 'partners',
  reserve: 'none',
  charitable: false,
  no_natural_full_partner: false,
  ...values,
});
const shown = (lines: { key: string; amount: number }[]) =>
  Object.fromEntries(
    lines.filter((l) => l.amount !== 0).map((l) => [l.key, l.amount / 10_000]),
  );
const partner = (
  name: string,
  role: CapitalPartner['role'],
  contribution = 0,
): CapitalPartner => ({
  id: name,
  name,
  role,
  account_digit: 0,
  accounts: {},
  contribution: eur(contribution),
  contribution_paid: null,
  liability_amount: null,
});

describe('equity by legal form', () => {
  it('owner: opening capital, deposits, withdrawals and result', () => {
    // Earlier years: 5,000 deposit, 2,000 profit. This year: 300 deposit,
    // 1,000 withdrawal, 4,000 profit. Bank 7,000 + 3,300 = 10,300.
    const s = formStatements(
      [
        account('1800', 10300, 7000),
        account('2180', -5300, -5000),
        account('2100', 1000),
        account('4400', -6000, -2000),
      ],
      form({ capital: 'owner' }),
    );
    expect(s.issues).toEqual([]);
    expect(shown(s.liabilities)).toEqual({
      'l.A': 10300,
      'l.A.I': 7000,
      'l.A.II': 300,
      'l.A.III': -1000,
      'l.A.V': 4000,
    });
    // Booking the result to the capital account changes nothing on top.
    const booked = formStatements(
      [
        account('1800', 10300, 7000),
        account('2010', -6000, -2000),
        account('7800', 6000, 2000),
        account('2180', -5300, -5000),
        account('2100', 1000),
        account('4400', -6000, -2000),
      ],
      form({ capital: 'owner' }),
    );
    expect(shown(booked.liabilities)).toEqual(shown(s.liabilities));
  });

  // Vera (full) paid 20,000, Kim (limited) 10,000. Loss 40,000, half each.
  const KG = [
    account('1800', -10000),
    account('2010', 0),
    account('2050', -10000),
    account('2060', 20000),
    account('7800', -40000),
    account('6300', 40000),
  ];
  const people = [
    partner('Vera', 'general_partner'),
    partner('Kim', 'limited_partner', 10000),
  ];

  it('KG: keeps the loss beyond the contribution visible', () => {
    const s = formStatements(KG, form({ capital: 'limited_partners' }), people);
    expect(s.issues).toEqual([]);
    expect(s.figures).toEqual({
      result: eur(-40000),
      carry: 0,
      used: eur(-40000),
    });
    expect(s.equity.total).toBe(eur(-10000));
    expect(s.equity.deficit).toBe(eur(10000));
  });

  it('GmbH & Co. KG: moves it to the asset side per kind of partner', () => {
    const s = formStatements(
      KG,
      form({ capital: 'limited_partners', no_natural_full_partner: true }),
      people,
    );
    expect(s.issues).toEqual([]);
    expect(s.assets.filter((l) => l.amount && l.depth === 1)).toMatchObject([
      {
        label:
          'Nicht durch Vermögenseinlagen gedeckter Verlustanteil der Kommanditisten',
        amount: eur(10000),
      },
    ]);
    expect(s.equity.deficit).toBe(0);
  });

  it('eG: shares of members and result reserves, § 337 HGB', () => {
    const s = formStatements(
      [
        account('1800', 13000, 8000),
        account('2901', -7000, -7000),
        account('2902', -1000, -1000),
        account('2930', -1000),
        account('7765', 1000),
        account('4400', -5000),
      ],
      form({ capital: 'cooperative', reserve: 'statute' }),
    );
    expect(s.issues).toEqual([]);
    expect(shown(s.liabilities)).toEqual({
      'l.A': 13000,
      'l.A.I': 8000,
      'l.A.III': 1000,
      'l.A.III.1': 1000,
      'l.A.profit': 4000,
    });
    const micro = formLayout(
      s,
      form({ capital: 'cooperative', reserve: 'statute' }),
      { balance: 'micro', income: 'micro' },
    );
    expect(micro.liabilities.find((l) => l.key === 'l.A')!.memos).toEqual([
      { label: 'davon Geschäftsguthaben der Mitglieder', amount: eur(8000) },
      { label: 'davon gesetzliche Rücklage', amount: eur(1000) },
    ]);
  });

  it('KGaA: general partners stand next to the share capital', () => {
    const s = formStatements(
      [
        account('1800', 65000, 50000),
        account('2900', -50000, -50000),
        account('2010', -5000),
        account('7800', 5000),
        account('4400', -15000),
      ],
      form({ capital: 'share_capital_with_partners', reserve: 'aktg' }),
    );
    expect(s.issues).toEqual([]);
    expect(shown(s.liabilities)).toEqual({
      'l.A': 65000,
      'l.A.I': 50000,
      'l.A.partners': 5000,
      'l.A.V': 10000,
    });
    expect(s.result_use.at(-1)).toMatchObject({ amount: eur(10000) });
  });

  it('Verein: fees are income, the reserve leaves the result', () => {
    const s = formStatements(
      [
        account('1800', 900),
        account('4090', -900),
        account('2036', -300),
        account('7785', 300),
      ],
      form({ capital: 'association' }),
    );
    expect(s.issues).toEqual([]);
    expect(shown(s.income)).toMatchObject({ '4': 900, '17': 900 });
    expect(shown(s.liabilities)).toEqual({
      'l.A': 900,
      'l.A.III': 300,
      'l.A.III.2': 300,
      'l.A.profit': 600,
    });
  });

  it('names accounts that do not belong to the form', () => {
    const s = formStatements(
      [account('1800', 100), account('2100', -100)],
      form({ capital: 'association' }),
    );
    expect(s.issues.map((i) => i.code)).toEqual(['account_without_line']);
    expect(s.totals.assets).toBe(s.totals.liabilities);
  });
});

it('develops the capital accounts and keeps reversals in their column', () => {
  const post = (
    date: string,
    account: string,
    counterparty: string,
    soll: number,
    haben: number,
  ) => ({ date, account, counterparty, soll: eur(soll), haben: eur(haben) });
  const d = capitalDevelopment({
    from: '2026-01-01',
    to: '2026-12-31',
    result: eur(-30000),
    partners: [
      partner('Vera', 'general_partner'),
      partner('Kim', 'limited_partner', 10000),
    ],
    postings: [
      post('2025-05-01', '2180', '1800', 0, 5000),
      post('2026-02-01', '2100', '1800', 800, 0),
      post('2026-03-01', '2100', '1800', -300, 0),
      post('2026-04-01', '2010', '2180', 0, 5000),
      post('2026-04-01', '2180', '2010', 5000, 0),
      post('2026-05-01', '2010', '6028', 0, 1200),
      post('2026-12-31', '2010', '7800', 15000, 0),
      post('2026-02-01', '2050', '1800', 0, 10000),
      post('2026-12-31', '2060', '7800', 15000, 0),
      post('2026-06-01', '2101', '1800', 1, 0),
      post('2027-01-05', '2100', '1800', 9999, 0),
    ],
  });
  expect(d.partners[0].capital).toEqual({
    opening: eur(5000),
    contributions: 0,
    withdrawals: eur(500),
    remuneration: eur(1200),
    result: eur(-15000),
    closing: eur(-9300),
  });
  expect(d.partners[1].capital.closing).toBe(eur(-5000));
  expect(d.partners[1].hints.map((h) => h.code)).toEqual([
    'profit_not_payable',
    'negative_capital',
  ]);
  expect(d.undistributed).toBe(0);
  expect(d.unassigned).toEqual(['2101']);
});
