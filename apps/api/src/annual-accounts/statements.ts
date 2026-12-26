import {
  BALANCE_LINES,
  INCOME_LINES,
  MICRO_INCOME_LINES,
  type BalanceSide,
  type IncomeKey,
} from './lines';
import { linesVersion } from './partner-balances';
import {
  lineTarget,
  type AppropriationKind,
  type LineTarget,
  type ZeroReason,
} from './skr04';

/** Annual accounts from booked balances. Pure functions, amounts in minor
 * units. Balances are debit minus credit. */

export interface AccountBalance {
  number: string;
  name: string;
  /** Before the first day of the fiscal year, all years together. */
  opening: number;
  /** At the balance sheet date, all years together. */
  closing: number;
}

export interface AccountShare {
  number: string;
  name: string;
  amount: number;
}

export interface Memo {
  label: string;
  amount: number;
}

export interface StatementLine {
  key: string;
  number: string;
  label: string;
  depth: 1 | 2 | 3;
  amount: number;
  accounts: AccountShare[];
  memos: Memo[];
}

export interface IncomeLine {
  key: string;
  number: string;
  label: string;
  heading?: string;
  sign: 1 | -1;
  amount: number;
  accounts: AccountShare[];
}

export interface StatementIssue {
  code:
    | 'account_without_line'
    | 'transit_open'
    | 'unearned_revenue_open'
    | 'private_account_used'
    | 'carry_account_open'
    | 'cash_accounting_account_used'
    | 'fraction_of_cent'
    | 'balance_mismatch';
  message: string;
  accounts: AccountShare[];
  amount?: number;
}

export type Appropriation = Record<AppropriationKind, number>;

export interface Equity {
  subscribed: number;
  /** Not yet called, deducted openly (§ 272 Abs. 1 Satz 2 HGB). */
  uncalled: number;
  capital_reserve: number;
  legal_reserve: number;
  parent_reserve: number;
  statutory_reserve: number;
  other_reserves: number;
  /** Profit (+) or loss (-) carried forward before this year's result. */
  carry_forward: number;
  net_income: number;
  appropriation: Appropriation;
  /** Bilanzgewinn/Bilanzverlust, § 268 Abs. 1 HGB. */
  balance_profit: number;
  total: number;
  /** Nicht durch Eigenkapital gedeckter Fehlbetrag, § 268 Abs. 3 HGB. */
  deficit: number;
  /** At least one appropriation is booked in this year. */
  after_appropriation: boolean;
}

export interface AnnualStatements {
  lines_version: string;
  assets: StatementLine[];
  liabilities: StatementLine[];
  /** Line 1 to 17, § 275 Abs. 2 HGB. */
  income: IncomeLine[];
  equity: Equity;
  totals: {
    assets: number;
    liabilities: number;
    /** Without the deficit, § 267 Abs. 4a HGB. */
    size_total: number;
    revenue: number;
  };
  issues: StatementIssue[];
}

export type BalanceLayout = 'micro' | 'small' | 'full';
export type IncomeLayout = 'micro' | 'full';

const ZERO_ISSUES: Record<
  ZeroReason,
  { code: StatementIssue['code']; message: string }
> = {
  transit: {
    code: 'transit_open',
    message: 'Verrechnungskonten müssen am Stichtag ausgeglichen sein.',
  },
  unearned_revenue: {
    code: 'unearned_revenue_open',
    message: 'Offene Erlöse sind noch nicht auf ein Erlöskonto gebucht.',
  },
  private: {
    code: 'private_account_used',
    message: 'Privatkonten gibt es bei einer Kapitalgesellschaft nicht.',
  },
  carry_accounts: {
    code: 'carry_account_open',
    message: 'Vortragskonten müssen sich auf null ausgleichen.',
  },
  cash_accounting: {
    code: 'cash_accounting_account_used',
    message: 'Diese Konten gehören zur Einnahmenüberschussrechnung.',
  },
};

const EMPTY_APPROPRIATION: Appropriation = {
  release_capital: 0,
  release_legal: 0,
  release_parent: 0,
  release_statutory: 0,
  release_other: 0,
  add_capital: 0,
  add_legal: 0,
  add_parent: 0,
  add_statutory: 0,
  add_other: 0,
  advance_dividend: 0,
};

const sum = (values: readonly number[]): number => {
  const total = values.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(total)) throw new RangeError('unsafe_money_amount');
  return total;
};

const isResultAccount = (target: LineTarget | undefined): boolean =>
  target?.kind === 'income' || target?.kind === 'appropriation';

export function annualStatements(
  balances: readonly AccountBalance[],
  /** Shows the balance profit like the year beside it, § 265 Abs. 2 HGB. */
  asBalanceProfit = false,
  /** Other legal forms add their own accounts, see legal-forms/statements. */
  targetOf: (number: string) => LineTarget | undefined = lineTarget,
): AnnualStatements {
  const lines = new Map<string, AccountShare[]>();
  const incomeShares = new Map<IncomeKey, AccountShare[]>();
  const issues = new Map<string, StatementIssue>();
  const appropriation = { ...EMPTY_APPROPRIATION };
  const memos = new Map<string, number>();
  const vat: AccountShare[] = [];
  let uncalled = 0;
  let carry = 0;

  const share = (map: Map<string, AccountShare[]>, key: string) => {
    const list = map.get(key) ?? [];
    map.set(key, list);
    return list;
  };
  const issue = (
    code: StatementIssue['code'],
    message: string,
    account: AccountShare,
  ) => {
    const found = issues.get(code) ?? { code, message, accounts: [] };
    found.accounts.push(account);
    issues.set(code, found);
  };
  const addMemo = (line: string, label: string, amount: number) => {
    const key = `${line}|${label}`;
    memos.set(key, (memos.get(key) ?? 0) + amount);
  };

  for (const a of balances) {
    if (a.opening === 0 && a.closing === 0) continue;
    const target = targetOf(a.number);
    const account = { number: a.number, name: a.name };
    const movement = a.closing - a.opening;
    if (a.closing % 100 !== 0)
      issue(
        'fraction_of_cent',
        'Salden mit Bruchteilen eines Cents müssen ausgeglichen werden.',
        { ...account, amount: a.closing },
      );
    if (!target) {
      if (a.closing !== 0 || movement !== 0)
        issue(
          'account_without_line',
          'Diese Konten gehören noch zu keinem Posten der Bilanz oder GuV.',
          { ...account, amount: a.closing },
        );
      continue;
    }
    // Results of earlier years that were never carried forward in the books
    // are the carry forward of this year.
    if (isResultAccount(target)) carry -= a.opening;
    switch (target.kind) {
      case 'balance': {
        const natural = target.line.startsWith('a.') ? a.closing : -a.closing;
        const flipped = natural < 0 && target.opposite !== undefined;
        const line = flipped ? target.opposite! : target.line;
        const amount = flipped ? -natural : natural;
        if (amount === 0) break;
        share(lines, line).push({ ...account, amount });
        if (target.shareholder)
          addMemo(
            line,
            line.startsWith('a.')
              ? 'davon gegen Gesellschafter'
              : 'davon gegenüber Gesellschaftern',
            amount,
          );
        if (line === 'l.C.8' && target.memo)
          addMemo(
            line,
            target.memo === 'tax'
              ? 'davon aus Steuern'
              : 'davon im Rahmen der sozialen Sicherheit',
            amount,
          );
        break;
      }
      case 'vat':
        if (a.closing !== 0) vat.push({ ...account, amount: a.closing });
        break;
      case 'uncalled_capital':
        uncalled += a.closing;
        if (a.closing !== 0)
          share(lines, 'l.A.I').push({ ...account, amount: -a.closing });
        break;
      case 'carry_forward':
        carry -= a.closing;
        break;
      case 'income':
        if (movement !== 0)
          share(incomeShares, target.line).push({
            ...account,
            amount: -movement,
          });
        break;
      case 'appropriation':
        appropriation[target.use] += target.use.startsWith('release_')
          ? -movement
          : movement;
        break;
      case 'must_be_zero':
        if (a.closing !== 0) {
          const { code, message } = ZERO_ISSUES[target.reason];
          issue(code, message, { ...account, amount: a.closing });
        }
        break;
    }
  }

  const vatBalance = sum(vat.map((v) => v.amount));
  if (vatBalance > 0) share(lines, 'a.B.II.4').push(...vat);
  else if (vatBalance < 0) {
    share(lines, 'l.C.8').push(
      ...vat.map((v) => ({ ...v, amount: -v.amount })),
    );
    addMemo('l.C.8', 'davon aus Steuern', -vatBalance);
  }

  // Income statement
  const income: IncomeLine[] = INCOME_LINES.map((definition) => {
    const accounts = (incomeShares.get(definition.key) ?? []).map((s) => ({
      ...s,
      amount: definition.sign * s.amount || 0,
    }));
    return {
      ...definition,
      accounts,
      amount: sum(accounts.map((s) => s.amount)),
    };
  });
  const value = (key: IncomeKey) => income.find((l) => l.key === key)!;
  const signed = (keys: readonly IncomeLine[]) =>
    sum(keys.map((l) => l.sign * l.amount));
  const before = income.slice(
    0,
    income.findIndex((l) => l.key === '15'),
  );
  value('15').amount = signed(before);
  value('17').amount = value('15').amount - value('16').amount;
  const netIncome = value('17').amount;

  // Equity
  const lineAmount = (key: string) =>
    sum((lines.get(key) ?? []).map((s) => s.amount));
  const a = appropriation;
  const balanceProfit =
    netIncome +
    carry +
    a.release_capital +
    a.release_legal +
    a.release_parent +
    a.release_statutory +
    a.release_other -
    a.add_capital -
    a.add_legal -
    a.add_parent -
    a.add_statutory -
    a.add_other -
    a.advance_dividend;
  const equity: Equity = {
    subscribed: lineAmount('l.A.I') + uncalled,
    uncalled,
    capital_reserve: lineAmount('l.A.II'),
    legal_reserve: lineAmount('l.A.III.1'),
    parent_reserve: lineAmount('l.A.III.2'),
    statutory_reserve: lineAmount('l.A.III.3'),
    other_reserves: lineAmount('l.A.III.4'),
    carry_forward: carry || 0,
    net_income: netIncome,
    appropriation,
    balance_profit: balanceProfit,
    total: 0,
    deficit: 0,
    after_appropriation:
      asBalanceProfit || Object.values(appropriation).some((v) => v !== 0),
  };
  equity.total =
    equity.subscribed -
    equity.uncalled +
    equity.capital_reserve +
    equity.legal_reserve +
    equity.parent_reserve +
    equity.statutory_reserve +
    equity.other_reserves +
    equity.balance_profit;
  equity.deficit = Math.max(0, -equity.total);

  const extra = new Map<string, number>(
    equity.after_appropriation
      ? [['l.A.profit', equity.balance_profit]]
      : [
          ['l.A.IV', equity.carry_forward],
          ['l.A.V', equity.net_income],
        ],
  );
  extra.set('a.deficit', equity.deficit);
  // § 268 Abs. 1 Satz 2 HGB.
  if (equity.after_appropriation && equity.carry_forward !== 0)
    addMemo(
      'l.A.profit',
      equity.carry_forward > 0 ? 'davon Gewinnvortrag' : 'davon Verlustvortrag',
      Math.abs(equity.carry_forward),
    );
  if (equity.uncalled !== 0)
    addMemo(
      'l.A.I',
      'nicht eingeforderte ausstehende Einlagen, offen abgesetzt',
      equity.uncalled,
    );

  const build = (side: BalanceSide): StatementLine[] => {
    const definitions = BALANCE_LINES.filter((l) => l.side === side);
    const amounts = new Map<string, number>();
    for (const d of [...definitions].reverse()) {
      const own = lineAmount(d.key) + (extra.get(d.key) ?? 0);
      const children = definitions.filter((c) => c.parent === d.key);
      amounts.set(
        d.key,
        sum([own, ...children.map((c) => amounts.get(c.key)!)]),
      );
    }
    // The equity block ends at zero when a deficit stands on the asset side.
    if (side === 'liabilities')
      amounts.set('l.A', Math.max(0, amounts.get('l.A')!));
    return definitions.map((d) => ({
      key: d.key,
      number: d.number,
      label: d.label,
      depth: d.depth,
      amount: amounts.get(d.key)! || 0,
      accounts: lines.get(d.key) ?? [],
      memos: [...memos]
        .filter(([key]) => key.startsWith(`${d.key}|`))
        .map(([key, amount]) => ({ label: key.split('|')[1], amount })),
    }));
  };
  const assets = build('assets');
  const liabilities = build('liabilities');
  const totalOf = (list: StatementLine[]) =>
    sum(list.filter((l) => l.depth === 1).map((l) => l.amount));
  const totals = {
    assets: totalOf(assets),
    liabilities: totalOf(liabilities),
    size_total: totalOf(assets) - equity.deficit,
    revenue: value('1').amount,
  };
  const result: AnnualStatements = {
    lines_version: linesVersion(balances),
    assets,
    liabilities,
    income,
    equity,
    totals,
    issues: [...issues.values()],
  };
  if (totals.assets !== totals.liabilities)
    result.issues.push({
      code: 'balance_mismatch',
      message: 'Aktiva und Passiva sind nicht gleich.',
      accounts: [],
      amount: totals.assets - totals.liabilities,
    });
  return result;
}

const MAX_DEPTH: Record<BalanceLayout, 1 | 2 | 3> = {
  micro: 1,
  small: 2,
  full: 3,
};

/** Shortened balance sheet, § 266 Abs. 1 Satz 3 and 4 HGB. Hidden lines pass
 * their notes to the next visible line above. */
export function balanceLayout(
  lines: readonly StatementLine[],
  layout: BalanceLayout,
): StatementLine[] {
  const parents = new Map(BALANCE_LINES.map((l) => [l.key, l.parent]));
  const visible = new Map(
    lines
      .filter((l) => l.depth <= MAX_DEPTH[layout])
      .map((l) => [
        l.key,
        { ...l, memos: [...l.memos], accounts: [...l.accounts] },
      ]),
  );
  for (const l of lines) {
    if (visible.has(l.key)) continue;
    let key = parents.get(l.key) ?? null;
    while (key && !visible.has(key)) key = parents.get(key) ?? null;
    const target = key ? visible.get(key) : undefined;
    if (!target) continue;
    target.accounts.push(...l.accounts);
    for (const m of l.memos) {
      const same = target.memos.find((t) => t.label === m.label);
      if (same) same.amount += m.amount;
      else target.memos.push({ ...m });
    }
    // § 5a Abs. 3 GmbHG: the reserve must be visible in the balance sheet.
    if (l.key === 'l.A.III.1' && l.amount !== 0)
      target.memos.push({
        label: 'davon gesetzliche Rücklage',
        amount: l.amount,
      });
  }
  return [...visible.values()];
}

/** § 275 Abs. 5 HGB or the full order of § 275 Abs. 2 HGB. */
export function incomeLayout(
  income: readonly IncomeLine[],
  layout: IncomeLayout,
): IncomeLine[] {
  if (layout === 'full') return income.map((l) => ({ ...l }));
  const inventory = income.find((l) => l.key === '2')!;
  return MICRO_INCOME_LINES.map(({ from, ...definition }) => {
    let parts = income.filter((l) => (from as string[]).includes(l.key));
    // A decrease in inventory is an expense.
    if (inventory.amount < 0) {
      if (definition.key === 'm2') parts = parts.filter((l) => l.key !== '2');
      if (definition.key === 'm6')
        parts = [
          ...parts,
          {
            ...inventory,
            amount: -inventory.amount,
            accounts: inventory.accounts.map((s) => ({
              ...s,
              amount: -s.amount,
            })),
          },
        ];
    }
    return {
      ...definition,
      amount: sum(parts.map((l) => l.amount)),
      accounts: parts.flatMap((l) => l.accounts),
    };
  });
}

const CENT = 100;

/** § 5a Abs. 3 Satz 1 GmbHG: a quarter of the result, reduced by a loss carried
 * forward. Rounded up to a full cent so that it is never below a quarter. */
export function legalReserveRequired(
  netIncome: number,
  carryForward: number,
): number {
  const base = netIncome - Math.max(0, -carryForward);
  return base <= 0 ? 0 : Math.ceil(base / 4 / CENT) * CENT;
}

export type SizeClass = 'micro' | 'small' | 'medium' | 'large';

export interface SizeFacts {
  /** § 267 Abs. 4a HGB, minor units. */
  total: number;
  /** Twelve months before the balance sheet date, minor units. */
  revenue: number;
  /** § 267 Abs. 5 HGB. */
  employees: number;
}

const EUR = 10_000;
const LIMITS: Array<[SizeClass, SizeFacts]> = [
  // § 267a Abs. 1 HGB
  ['micro', { total: 450_000 * EUR, revenue: 900_000 * EUR, employees: 10 }],
  // § 267 Abs. 1 and 2 HGB
  [
    'small',
    { total: 7_500_000 * EUR, revenue: 15_000_000 * EUR, employees: 50 },
  ],
  [
    'medium',
    { total: 25_000_000 * EUR, revenue: 50_000_000 * EUR, employees: 250 },
  ],
];

const ORDER: SizeClass[] = ['micro', 'small', 'medium', 'large'];

/** Class by the numbers of one balance sheet date: two of three not exceeded. */
export function sizeAtDate(facts: SizeFacts): SizeClass {
  for (const [size, limit] of LIMITS) {
    const kept = (['total', 'revenue', 'employees'] as const).filter(
      (key) => facts[key] <= limit[key],
    ).length;
    if (kept >= 2) return size;
  }
  return 'large';
}

/** § 267 Abs. 4 HGB: a change needs two dates in a row; in the founding year
 * the first date decides. `previousClass` is the class that applied so far. */
export function sizeClass(
  current: SizeFacts,
  previous: { facts: SizeFacts; applied: SizeClass } | null,
): SizeClass {
  const now = sizeAtDate(current);
  if (!previous) return now;
  const then = sizeAtDate(previous.facts);
  const applied = ORDER.indexOf(previous.applied);
  const a = ORDER.indexOf(now);
  const b = ORDER.indexOf(then);
  if (a > applied && b > applied) return ORDER[Math.min(a, b)];
  if (a < applied && b < applied) return ORDER[Math.max(a, b)];
  return previous.applied;
}
