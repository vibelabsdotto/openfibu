import { accountMovements } from '../../appropriations/capital-development';
import { formStatements } from '../../appropriations/form-statements';
import { computeReport } from './compute';
import { formEBilanz } from './from-forms';

type Entry = [date: string, debit: string, credit: string, euros: number];
type Input = Parameters<typeof formEBilanz>[0];
type Owner = Input['owners'][number];

const [from, to] = ['2026-01-01', '2026-12-31'];
const partner = (over: Partial<Owner>): Owner => ({
  id: 'A',
  number: 1,
  role: 'general_partner',
  name: 'Muster',
  account_digit: 0,
  accounts: {},
  share_parts: 1,
  contribution: 0,
  loss_participation: true,
  natural_person: true,
  ...over,
});
const owners = [
  partner({}),
  partner({
    id: 'B',
    number: 2,
    role: 'limited_partner',
    account_digit: 1,
    contribution: 50_000_000,
  }),
];
const traits = {
  capital: 'limited_partners',
  profit_method: 'bilanz',
  activity: 'commercial',
  income_tax: 'transparent',
  trade_tax: 'yes',
  corporate_tax_option: false,
  charitable: false,
  foreign: null,
} as unknown as Input['traits'];

/** Assets and equity with liabilities of the E-Bilanz in EUR. */
function totals(entries: Entry[]) {
  const sums = new Map<string, { opening: number; closing: number }>();
  const postings: Array<
    Parameters<typeof accountMovements>[0]['postings'][number]
  > = [];
  for (const [date, debit, credit, euros] of entries)
    for (const [account, other, soll, haben] of [
      [debit, credit, euros * 10_000, 0],
      [credit, debit, 0, euros * 10_000],
    ] as const) {
      const sum = sums.get(account) ?? { opening: 0, closing: 0 };
      if (date < from) sum.opening += soll - haben;
      sum.closing += soll - haben;
      sums.set(account, sum);
      if (account.startsWith('2'))
        postings.push({
          date,
          account,
          counterparty: other,
          soll,
          haben,
        });
    }
  const balances = [...sums]
    .map(([number, sum]) => ({ number, name: `Konto ${number}`, ...sum }))
    .sort((a, b) => a.number.localeCompare(b.number));
  const { files, report } = formEBilanz({
    opening: false,
    period: { year: 2026, from, to },
    legal_form: 'kg',
    traits,
    taxable: true,
    statements: formStatements(balances, traits, owners),
    previous: null,
    opening_statements: null,
    balances,
    owners,
    movements: accountMovements({
      from,
      to,
      founding: false,
      owners,
      postings,
    }),
    taxes: null,
    deviations: true,
    answers: {},
    mapping: {},
  });
  const { values } = computeReport({
    taxonomy: '6.9',
    form_group: 'partnership',
    kind: 'annual',
    income_format: 'GKV',
    balance_profit: false,
    period: { from, to, previous: null },
    company: { income: 'trade' },
    owners: report.owners,
    positions: files.positions,
    previous_positions: [],
    capital: report.capital,
    asset_schedule: [],
    equity: null,
    tax_adjustments: [],
    transfers: [],
  } as unknown as Parameters<typeof computeReport>[0]);
  return [values.get('bs.ass')! / 100, values.get('bs.eqLiab')! / 100];
}

describe('E-Bilanz of a partnership', () => {
  const start: Entry[] = [
    ['2025-12-31', '1800', '2010', 10_000],
    ['2025-12-31', '1800', '2051', 5_000],
    ['2026-05-01', '1800', '4400', 3_000],
  ];

  it('keeps loans and clearing accounts of the partners', () => {
    expect(totals(start)).toEqual([18_000, 18_000]);
    expect(totals([...start, ['2026-06-01', '1800', '2020', 2_000]])).toEqual([
      20_000, 20_000,
    ]);
    expect(
      totals([
        ...start,
        ['2026-12-31', '7800', '2010', 1_500],
        ['2026-12-31', '7800', '2501', 1_500],
      ]),
    ).toEqual([18_000, 18_000]);
    // A withdrawal is a claim against the partner.
    expect(totals([...start, ['2026-07-01', '2501', '1800', 400]])).toEqual([
      18_000, 18_000,
    ]);
  });
});
