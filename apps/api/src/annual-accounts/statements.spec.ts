import { toMinor } from '../money';
import {
  linesVersion,
  partnerShares,
  splitByPartner,
  type PartnerEntry,
} from './partner-balances';
import {
  annualStatements,
  balanceLayout,
  incomeLayout,
  legalReserveRequired,
  sizeClass,
  type AccountBalance,
} from './statements';

const eur = (value: number) => toMinor(value);
/** Debit positive, EUR. */
const account = (
  number: string,
  closing: number,
  opening = 0,
): AccountBalance => ({
  number,
  name: `Konto ${number}`,
  opening: eur(opening),
  closing: eur(closing),
});
const amounts = (
  lines: ReadonlyArray<{ key: string; amount: number }>,
): Record<string, number> =>
  Object.fromEntries(
    lines.filter((l) => l.amount !== 0).map((l) => [l.key, l.amount / 10_000]),
  );

/** Founding year: capital 1,000 fully paid, revenue 2,000, office 500,
 * laptop 1,200 with 400 depreciation, output tax 380, input tax 323,
 * 100 still owed to the shareholder. */
const FOUNDING = [
  account('2900', -1000),
  account('1800', 1057),
  account('4400', -2000),
  account('3806', -380),
  account('6815', 500),
  account('0650', 800),
  account('6220', 400),
  account('1406', 323),
  account('1200', 400),
  account('3510', -100),
  account('6300', 0),
];

describe('annual statements of a corporation', () => {
  it('builds the founding year in statutory order', () => {
    // Result 2000 - 500 - 400 = 1100. Tax office: 380 - 323 = 57 owed.
    // Assets 800 + 400 + 1057 = 2257 = 1000 + 1100 + 100 + 57.
    const s = annualStatements(FOUNDING);
    expect(s.issues).toEqual([]);
    expect(amounts(s.assets)).toEqual({
      'a.A': 800,
      'a.A.II': 800,
      'a.A.II.3': 800,
      'a.B': 1457,
      'a.B.II': 400,
      'a.B.II.1': 400,
      'a.B.IV': 1057,
    });
    expect(amounts(s.liabilities)).toEqual({
      'l.A': 2100,
      'l.A.I': 1000,
      'l.A.V': 1100,
      'l.C': 157,
      'l.C.8': 157,
    });
    expect(amounts(s.income)).toEqual({
      '1': 2000,
      '7a': 400,
      '8': 500,
      '15': 1100,
      '17': 1100,
    });
    expect(balanceLayout(s.liabilities, 'micro').map((l) => l.key)).toEqual([
      'l.A',
      'l.B',
      'l.C',
      'l.D',
      'l.E',
    ]);
    // § 42 Abs. 3 GmbHG survives the shortened balance sheet.
    expect(
      balanceLayout(s.liabilities, 'micro').find((l) => l.key === 'l.C')!.memos,
    ).toEqual([
      { label: 'davon gegenüber Gesellschaftern', amount: eur(100) },
      { label: 'davon aus Steuern', amount: eur(57) },
    ]);
    expect(amounts(incomeLayout(s.income, 'micro'))).toEqual({
      m1: 2000,
      m5: 400,
      m6: 500,
      m8: 1100,
    });
  });

  it('follows the example of the e-balance manual: reserve 125, balance profit 375', () => {
    // Capital 1,000, loss carried forward 500, result 1,000, bank 1,500.
    const open = [
      account('2900', -1000, -1000),
      account('2978', 500, 500),
      account('1800', 1500, 500),
      account('4400', -1000),
    ];
    const before = annualStatements(open);
    const required = legalReserveRequired(
      before.equity.net_income,
      before.equity.carry_forward,
    );
    expect(required).toBe(eur(125));
    const s = annualStatements([
      ...open,
      account('2930', -125),
      account('7765', 125),
    ]);
    expect(s.issues).toEqual([]);
    expect(s.equity.after_appropriation).toBe(true);
    expect(amounts(s.liabilities)).toEqual({
      'l.A': 1500,
      'l.A.I': 1000,
      'l.A.III': 125,
      'l.A.III.1': 125,
      'l.A.profit': 375,
    });
    expect(s.liabilities.find((l) => l.key === 'l.A.profit')!.memos).toEqual([
      { label: 'davon Verlustvortrag', amount: eur(500) },
    ]);
  });

  it('carries the uncarried result of earlier years into the next year', () => {
    // Year 1 lost 600, nothing was rebooked. Year 2 earns 1,000 - 200 = 800.
    const s = annualStatements([
      account('2900', -500, -500),
      account('1800', 700, -100),
      account('4400', -1000, 0),
      account('6300', 800, 600),
    ]);
    expect(s.equity.carry_forward).toBe(eur(-600));
    expect(s.equity.net_income).toBe(eur(800));
    expect(legalReserveRequired(eur(800), eur(-600))).toBe(eur(50));
    expect(s.totals).toMatchObject({
      assets: eur(700),
      liabilities: eur(700),
    });
  });

  it('shows a deficit on the asset side and leaves it out of the size', () => {
    // Capital 1, loss 501, shareholder loan 520: assets 20, deficit 500.
    const s = annualStatements([
      account('2900', -1),
      account('3510', -520),
      account('6300', 501),
      account('1800', 20),
    ]);
    expect(amounts(s.assets)).toEqual({
      'a.B': 20,
      'a.B.IV': 20,
      'a.deficit': 500,
    });
    expect(s.liabilities.find((l) => l.key === 'l.A')!.amount).toBe(0);
    expect(s.totals).toMatchObject({
      assets: eur(520),
      liabilities: eur(520),
      size_total: eur(20),
    });
  });

  it('never nets accounts on the wrong side and deducts uncalled capital', () => {
    const s = annualStatements([
      account('2900', -1000),
      account('2910', 400),
      account('1298', 100),
      account('1800', -50),
      account('10001', -30),
      account('70001', 80),
      account('1600', 500),
    ]);
    expect(amounts(s.assets)).toEqual({
      'a.B': 680,
      'a.B.II': 180,
      'a.B.II.capital': 100,
      'a.B.II.4': 80,
      'a.B.IV': 500,
    });
    expect(amounts(s.liabilities)).toEqual({
      'l.A': 600,
      'l.A.I': 600,
      'l.C': 80,
      'l.C.2': 50,
      'l.C.8': 30,
    });
    expect(s.equity).toMatchObject({
      subscribed: eur(1000),
      uncalled: eur(400),
    });
  });

  it('names accounts that block the closing instead of dropping them', () => {
    const s = annualStatements([
      account('1800', 60),
      account('1460', 10),
      account('2100', 5),
      account('4405', -20),
      account('8123', -55),
    ]);
    expect(s.issues.map((i) => i.code)).toEqual([
      'transit_open',
      'private_account_used',
      'unearned_revenue_open',
      'account_without_line',
      'balance_mismatch',
    ]);
  });

  it('shows a decrease in inventory as an expense in the short form', () => {
    const s = annualStatements([account('4800', 70), account('4400', -100)]);
    expect(amounts(incomeLayout(s.income, 'micro'))).toEqual({
      m1: 100,
      m6: 70,
      m8: 30,
    });
  });
});

describe('receivables and debts per business partner', () => {
  const entry = (
    number: string,
    amount: number,
    contact: string | null,
    document: string,
    date = '2026-06-01',
  ): PartnerEntry => ({
    account: number,
    date,
    amount: eur(amount),
    contact,
    documents: [document],
    source: `${document}-${amount}`,
  });
  const split = (balances: AccountBalance[], entries: PartnerEntry[]) => {
    const shares = partnerShares(entries, '2026-12-31');
    return {
      ...shares,
      balances: splitByPartner(balances, new Map(), shares.opposite),
    };
  };

  it('shows an overpaid customer as a debt and keeps the account', () => {
    const { balances, unassigned } = split(
      [account('1800', 1000), account('1200', 300), account('2900', -1300)],
      [
        entry('1200', 500, 'a', 're-1'),
        entry('1200', 100, 'b', 're-2'),
        // The payment has no contact, its document belongs to b.
        entry('1200', -300, null, 're-2'),
        entry('1200', -900, 'a', 're-1', '2027-01-05'),
      ],
    );
    expect(unassigned.size).toBe(0);
    const s = annualStatements(balances);
    expect(amounts(s.assets)).toMatchObject({ 'a.B.II.1': 500 });
    expect(amounts(s.liabilities)).toMatchObject({ 'l.C.8': 200 });
    expect(s.totals.assets).toBe(eur(1500));
    expect(balances.filter((b) => b.number === '1200')).toHaveLength(2);
    expect(linesVersion(balances)).not.toBe(linesVersion(FOUNDING));
  });

  it('names a credit without a partner and leaves it netted', () => {
    const { balances, unassigned } = split(
      [account('1800', 900), account('3300', -100), account('2900', -800)],
      [
        entry('3300', -400, 'a', 'er-1'),
        entry('3300', 300, null, 'er-2'),
        // Paid in full, only the payment does not name its document.
        entry('3300', -50, null, 'er-3'),
        entry('3300', 50, null, 'zahlung'),
      ],
    );
    expect(unassigned.get('3300')).toBe(eur(300));
    expect(balances).toHaveLength(3);
  });

  it('looks into the account that every invoice books to', () => {
    const { balances } = split(
      [account('10000', 100), account('2900', -100)],
      [entry('10000', 150, 'a', 're-1'), entry('10000', -50, 'b', 're-2')],
    );
    const s = annualStatements(balances);
    expect(amounts(s.assets)).toMatchObject({ 'a.B.II.1': 150 });
    expect(amounts(s.liabilities)).toMatchObject({ 'l.C.8': 50 });
  });
});

describe('legal reserve and size class', () => {
  it('rounds the reserve up to a cent and ignores a profit carried forward', () => {
    expect(legalReserveRequired(eur(100.01), eur(999))).toBe(eur(25.01));
    expect(legalReserveRequired(eur(100), eur(-100))).toBe(0);
    expect(legalReserveRequired(eur(-5), 0)).toBe(0);
  });

  it('changes the class only after two balance sheet dates', () => {
    const micro = { total: eur(450_000), revenue: eur(900_000), employees: 10 };
    const small = { ...micro, total: eur(450_001), employees: 11 };
    expect(sizeClass(micro, null)).toBe('micro');
    expect(sizeClass(small, null)).toBe('small');
    expect(sizeClass(small, { facts: micro, applied: 'micro' })).toBe('micro');
    expect(sizeClass(small, { facts: small, applied: 'micro' })).toBe('small');
  });
});
