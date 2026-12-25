import {
  annualStatements,
  balanceLayout,
  incomeLayout,
  type AccountBalance,
  type AccountShare,
  type AnnualStatements,
  type BalanceLayout,
  type IncomeLayout,
  type StatementLine,
} from '../annual-accounts/statements';
import { lineTarget, type LineTarget } from '../annual-accounts/skr04';
import {
  partnerAccounts,
  type PartnerAccountFacts,
} from '../legal-forms/accounts';
import type { CapitalKind, ReserveKind } from '../legal-forms/types';

/** Balance sheet and income statement for every legal form. Everything but
 * the equity comes from the HGB calculation in `annual-accounts`; this module
 * only builds the equity block the form requires. Minor units. */

export interface FormFacts {
  capital: CapitalKind;
  reserve: ReserveKind;
  charitable: boolean;
  /** § 264a HGB: no natural person is fully liable. */
  no_natural_full_partner: boolean;
}

type Ranges = readonly (readonly [number, number])[];
const within = (number: string, ranges: Ranges) => {
  const n = Number(number);
  return ranges.some(([from, to]) => n >= from && n <= to);
};

const FULL_PARTNER: Ranges = [
  [2000, 2019],
  [2100, 2399],
];
const LIMITED_PARTNER: Ranges = [[2050, 2069]];
const ANY_APPROPRIATION: Ranges = [[7730, 7899]];

const isCorporate = (capital: CapitalKind) =>
  capital === 'share_capital' || capital === 'share_capital_with_partners';

interface EquityGroup {
  key: string;
  number: string;
  label: string;
  depth: 2 | 3;
  ranges?: Ranges;
}
const group = (
  key: string,
  number: string,
  label: string,
  ranges?: Ranges,
): EquityGroup => ({
  key: `l.A.${key}`,
  number,
  label,
  depth: key.includes('.') ? 3 : 2,
  ranges,
});
const one = (n: number): Ranges => [[n, n]];

const PURPOSE_RESERVES = (roman: string, number: string): EquityGroup[] => [
  group(roman, number, 'Rücklagen'),
  group(`${roman}.1`, '1.', 'Zweckgebundene Rücklagen', one(2035)),
  group(`${roman}.2`, '2.', 'Freie Rücklage', one(2036)),
  group(`${roman}.3`, '3.', 'Wiederbeschaffungsrücklage', one(2037)),
];

interface EquityScheme {
  groups: EquityGroup[];
  /** Numbers of the lines for carry forward and result. */
  numbers: [string, string];
  /** Replaces both once a part of the result is used. */
  after: string;
  basis: string;
}

const CARRY = 'l.A.IV';
const RESULT = 'l.A.V';
const PROFIT = 'l.A.profit';

/** Forms without a corporate equity block. Verein, Stiftung and the others
 * without a statutory scheme get a plain one; that is our own layout. */
const SCHEMES: Record<
  Exclude<
    CapitalKind,
    'owner' | 'share_capital' | 'share_capital_with_partners'
  >,
  EquityScheme
> = {
  partners: {
    groups: [
      group('I', 'I.', 'Kapitalanteile'),
      group('III', 'II.', 'Rücklagen', one(2959)),
    ],
    numbers: ['III.', 'IV.'],
    after: 'Noch nicht verteiltes Ergebnis',
    basis: '§ 264c Abs. 2 HGB',
  },
  limited_partners: {
    groups: [
      group('I', 'I.', 'Kapitalanteile'),
      group('III', 'II.', 'Rücklagen', one(2959)),
    ],
    numbers: ['III.', 'IV.'],
    after: 'Noch nicht verteiltes Ergebnis',
    basis: '§ 264c Abs. 2 HGB',
  },
  cooperative: {
    groups: [
      group('I', 'I.', 'Geschäftsguthaben', [[2901, 2908]]),
      group('II', 'II.', 'Kapitalrücklage', [[2920, 2928]]),
      group('III', 'III.', 'Ergebnisrücklagen'),
      group('III.1', '1.', 'Gesetzliche Rücklage', one(2930)),
      group('III.4', '2.', 'Andere Ergebnisrücklagen', [
        [2035, 2037],
        [2937, 2966],
      ]),
    ],
    numbers: ['IV.', 'V.'],
    after: 'Bilanzgewinn/Bilanzverlust',
    basis: '§ 337 HGB',
  },
  association: {
    groups: [
      group('I', 'I.', 'Vereinsvermögen', one(2030)),
      ...PURPOSE_RESERVES('III', 'II.'),
    ],
    numbers: ['III.', 'IV.'],
    after: 'Ergebnisvortrag nach Rücklagen',
    basis: 'eigene Gliederung',
  },
  foundation: {
    groups: [
      group('I', 'I.', 'Stiftungskapital'),
      group('I.1', '1.', 'Grundstockvermögen', one(2040)),
      group('I.2', '2.', 'Zustiftungen', one(2041)),
      group('II', 'II.', 'Umschichtungsrücklage', one(2045)),
      ...PURPOSE_RESERVES('III', 'III.'),
    ],
    numbers: ['IV.', 'V.'],
    after: 'Ergebnisvortrag nach Rücklagen',
    basis: 'eigene Gliederung',
  },
  mutual: {
    groups: [
      group('I', 'I.', 'Gründungsstock', one(2031)),
      group('II', 'II.', 'Kapitalrücklage', [[2920, 2928]]),
      group('III', 'III.', 'Gewinnrücklagen'),
      group('III.1', '1.', 'Verlustrücklage', one(2950)),
      group('III.4', '2.', 'Andere Rücklagen', [
        [2035, 2037],
        [2937, 2937],
        [2960, 2966],
      ]),
    ],
    numbers: ['IV.', 'V.'],
    after: 'Bilanzgewinn/Bilanzverlust',
    basis: 'eigene Gliederung',
  },
  community: {
    groups: [
      group('I', 'I.', 'Vermögen der Gemeinschaft', one(2049)),
      group('III', 'II.', 'Erhaltungsrücklage', one(2048)),
    ],
    numbers: ['III.', 'IV.'],
    after: 'Ergebnisvortrag nach Rücklagen',
    basis: 'eigene Gliederung',
  },
  public: {
    groups: [
      group('I', 'I.', 'Eigenkapital des Betriebs', one(2032)),
      group('III', 'II.', 'Rücklagen', one(2937)),
    ],
    numbers: ['III.', 'IV.'],
    after: 'Bilanzgewinn/Bilanzverlust',
    basis: 'eigene Gliederung',
  },
};

/** Loans and current accounts of partners are debts, § 264c Abs. 1 HGB. */
const PARTNER_DEBT: Ranges = [
  [2020, 2029],
  [2070, 2079],
  [2500, 2799],
  [3645, 3645],
  [3650, 3650],
];

function targetFor(facts: FormFacts) {
  return (number: string): LineTarget | undefined => {
    if (within(number, PARTNER_DEBT))
      return {
        kind: 'balance',
        line: 'l.C.8',
        opposite: 'a.B.II.4',
        shareholder: true,
      };
    // Fees, donations and grants are no revenue (§ 277 Abs. 1 HGB).
    if (
      within(number, [[4090, 4095]]) &&
      (facts.charitable ||
        !['owner', 'partners', 'limited_partners', 'share_capital'].includes(
          facts.capital,
        ))
    )
      return { kind: 'income', line: '4' };
    if (
      facts.charitable &&
      isCorporate(facts.capital) &&
      within(number, [[2035, 2037]])
    )
      return { kind: 'balance', line: 'l.A.III.4' };
    if (facts.capital === 'cooperative' && number === '3635')
      return { kind: 'balance', line: 'l.C.8', shareholder: true };
    return lineTarget(number);
  };
}

/** Accounts of the equity block this module builds itself. */
function isOwnEquity(number: string, capital: CapitalKind): boolean {
  if (capital === 'share_capital') return false;
  if (within(number, PARTNER_DEBT)) return false;
  const partner =
    within(number, FULL_PARTNER) || within(number, LIMITED_PARTNER);
  if (capital === 'share_capital_with_partners')
    return partner || within(number, [[7800, 7899]]);
  return within(number, [[2000, 2969]]) || within(number, ANY_APPROPRIATION);
}

export interface FormStatements extends AnnualStatements {
  /** Law or own layout behind the equity block. */
  equity_basis: string;
  figures: {
    /** Jahresüberschuss or Jahresfehlbetrag. */
    result: number;
    /** Carried forward before this result. */
    carry: number;
    /** Booked in this fiscal year on 7730 to 7899, debit positive. */
    used: number;
  };
  /** Continuation of the income statement, § 158 Abs. 1 AktG. */
  result_use: { key: string; label: string; amount: number }[];
}

const sum = (values: readonly number[]) => {
  const total = values.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(total)) throw new RangeError('unsafe_money_amount');
  return total;
};
const shareOf = (a: AccountBalance): AccountShare => ({
  number: a.number,
  name: a.name,
  amount: -a.closing || 0,
});

export function formStatements(
  balances: readonly AccountBalance[],
  facts: FormFacts,
  partners: readonly PartnerAccountFacts[] = [],
  /** Shows the balance profit like the year beside it, § 265 Abs. 2 HGB. */
  asBalanceProfit = false,
): FormStatements {
  const own = balances.filter((a) => isOwnEquity(a.number, facts.capital));
  const base = annualStatements(
    balances.filter((a) => !own.includes(a)),
    asBalanceProfit && isCorporate(facts.capital),
    targetFor(facts),
  );
  const uses = own.filter((a) => within(a.number, ANY_APPROPRIATION));
  const stock = own.filter((a) => !uses.includes(a));
  const result = base.equity.net_income;
  // Shares and reserves of earlier years already left the carry forward.
  const carry = base.equity.carry_forward - sum(uses.map((a) => a.opening));
  const used = sum(uses.map((a) => a.closing - a.opening));
  const figures = {
    result,
    carry,
    used: used + (isCorporate(facts.capital) ? resultUsed(base) : 0),
  };
  if (facts.capital === 'share_capital')
    return {
      ...base,
      equity_basis: '§ 266 Abs. 3 A HGB',
      figures,
      result_use: resultUse(base, facts, uses, carry),
    };

  const rows: StatementLine[] = [];
  const row = (
    g: Pick<EquityGroup, 'key' | 'number' | 'label' | 'depth'>,
    amount: number,
    accounts: AccountShare[] = [],
    memos: StatementLine['memos'] = [],
  ) =>
    rows.push({
      key: g.key,
      number: g.number,
      label: g.label,
      depth: g.depth,
      amount: amount || 0,
      accounts: accounts.filter((a) => a.amount !== 0),
      memos,
    });
  /** Losses beyond the capital that move to the asset side. */
  const uncovered: { label: string; amount: number }[] = [];
  const placed = new Set<AccountBalance>();
  const take = (ranges: Ranges) => {
    const found = stock.filter(
      (a) => !placed.has(a) && within(a.number, ranges),
    );
    found.forEach((a) => placed.add(a));
    return found;
  };
  const moves =
    facts.no_natural_full_partner ||
    facts.capital === 'share_capital_with_partners';
  let basis: string;

  if (facts.capital === 'owner') {
    basis = 'eigene Gliederung';
    ownerRows(stock, uses, carry, result, row);
    stock.forEach((a) => placed.add(a));
  } else if (facts.capital === 'share_capital_with_partners') {
    basis = '§ 266 Abs. 3 A HGB, § 286 Abs. 2 AktG';
    const accounts = stock.map(shareOf);
    stock.forEach((a) => placed.add(a));
    const amount = sum(accounts.map((a) => a.amount));
    /** Shares of the general partners in earlier years. */
    const given = sum(uses.map((a) => a.opening));
    for (const line of base.liabilities.filter((l) =>
      l.key.startsWith('l.A.'),
    )) {
      let away = 0;
      if (base.equity.after_appropriation) {
        if (line.key === PROFIT) away = used + given;
      } else if (line.key === RESULT) away = used;
      else if (line.key === CARRY) away = given;
      rows.push({ ...line, amount: line.amount - away });
      if (line.key === 'l.A.I')
        row(
          group(
            'partners',
            '',
            'Kapitalanteile der persönlich haftenden Gesellschafter',
          ),
          Math.max(0, amount),
          accounts,
        );
    }
    if (amount < 0)
      uncovered.push({
        label:
          'Nicht durch Vermögenseinlagen gedeckter Verlustanteil persönlich haftender Gesellschafter',
        amount: -amount,
      });
  } else {
    const scheme = SCHEMES[facts.capital];
    basis =
      facts.capital === 'partners' || facts.capital === 'limited_partners'
        ? facts.no_natural_full_partner
          ? scheme.basis
          : 'eigene Gliederung'
        : scheme.basis;
    for (const g of scheme.groups) {
      if (
        g.key === 'l.A.I' &&
        (facts.capital === 'partners' || facts.capital === 'limited_partners')
      ) {
        partnerRows(take, partners, moves, uncovered, row, rows);
        continue;
      }
      const accounts = g.ranges ? take(g.ranges) : [];
      const memos: StatementLine['memos'] = [];
      if (facts.capital === 'cooperative' && g.key === 'l.A.I') {
        // § 337 Abs. 1 Satz 2 and 4 HGB.
        const leaving = -sum(
          accounts
            .filter((a) => ['2902', '2903'].includes(a.number))
            .map((a) => a.closing),
        );
        if (leaving)
          memos.push({
            label: 'davon ausgeschiedene Mitglieder und gekündigte Anteile',
            amount: leaving,
          });
        const due = accounts.find((a) => a.number === '2906')?.closing ?? 0;
        if (due)
          memos.push({
            label: 'Rückständige fällige Einzahlungen auf Geschäftsanteile',
            amount: due,
          });
      }
      row(
        g,
        -sum(accounts.map((a) => a.closing)),
        accounts.map(shareOf),
        memos,
      );
    }
    if (used !== 0)
      row(
        {
          key: PROFIT,
          number: scheme.numbers[0],
          label: scheme.after,
          depth: 2,
        },
        carry + result - used,
        [],
        carry !== 0
          ? [
              {
                label:
                  carry > 0 ? 'davon Gewinnvortrag' : 'davon Verlustvortrag',
                amount: Math.abs(carry),
              },
            ]
          : [],
      );
    else {
      row(
        {
          key: CARRY,
          number: scheme.numbers[0],
          label:
            scheme.after === 'Ergebnisvortrag nach Rücklagen'
              ? 'Ergebnisvortrag'
              : 'Gewinnvortrag/Verlustvortrag',
          depth: 2,
        },
        carry,
      );
      row(
        {
          key: RESULT,
          number: scheme.numbers[1],
          label:
            scheme.after === 'Ergebnisvortrag nach Rücklagen'
              ? 'Jahresergebnis'
              : 'Jahresüberschuss/Jahresfehlbetrag',
          depth: 2,
        },
        result,
      );
    }
    // Totals of a heading are the sum of its parts.
    for (const parent of rows.filter((r) =>
      rows.some((c) => c.key.startsWith(`${r.key}.`)),
    ))
      if (!parent.accounts.length)
        parent.amount = sum(
          rows
            .filter((c) => c.key.startsWith(`${parent.key}.`) && c.depth === 3)
            .map((c) => c.amount),
        );
  }

  const issues = base.issues.filter((i) => i.code !== 'balance_mismatch');
  const left = stock.filter((a) => !placed.has(a) && a.closing !== 0);
  if (left.length) {
    row(
      group('unassigned', '', 'Sonstiges Eigenkapital'),
      -sum(left.map((a) => a.closing)),
      left.map(shareOf),
    );
    issues.push({
      code: 'account_without_line',
      message: 'Diese Konten passen nicht zur Unternehmensform.',
      accounts: left.map((a) => ({
        number: a.number,
        name: a.name,
        amount: a.closing,
      })),
    });
  }

  const total = sum(rows.filter((r) => r.depth === 2).map((r) => r.amount));
  const deficit = Math.max(0, -total);
  const assets = base.assets.filter((l) => l.key !== 'a.deficit');
  uncovered.forEach((u, index) =>
    assets.push({
      key: `a.uncovered${index + 1}`,
      number: '',
      label: u.label,
      depth: 1,
      amount: u.amount,
      accounts: [],
      memos: [],
    }),
  );
  assets.push({
    ...base.assets.find((l) => l.key === 'a.deficit')!,
    amount: deficit,
  });
  const equityLine = base.liabilities.find((l) => l.key === 'l.A')!;
  const liabilities: StatementLine[] = [
    { ...equityLine, amount: Math.max(0, total) },
    ...rows,
    ...base.liabilities.filter(
      (l) => l.key !== 'l.A' && !l.key.startsWith('l.A.'),
    ),
  ];
  const side = (lines: readonly StatementLine[]) =>
    sum(lines.filter((l) => l.depth === 1).map((l) => l.amount));
  const totals = {
    ...base.totals,
    assets: side(assets),
    liabilities: side(liabilities),
    size_total: side(assets) - deficit - sum(uncovered.map((u) => u.amount)),
  };
  if (totals.assets !== totals.liabilities)
    issues.push({
      code: 'balance_mismatch',
      message: 'Aktiva und Passiva sind nicht gleich.',
      accounts: [],
      amount: totals.assets - totals.liabilities,
    });
  return {
    ...base,
    assets,
    liabilities,
    totals,
    issues,
    equity: { ...base.equity, carry_forward: carry, total, deficit },
    equity_basis: basis,
    figures,
    result_use: resultUse(base, facts, uses, carry),
  };
}

/** Moves on the corporate appropriation accounts, debit positive. */
function resultUsed(base: AnnualStatements): number {
  return (
    base.equity.net_income +
    base.equity.carry_forward -
    base.equity.balance_profit
  );
}

type AddRow = (
  g: Pick<EquityGroup, 'key' | 'number' | 'label' | 'depth'>,
  amount: number,
  accounts?: AccountShare[],
  memos?: StatementLine['memos'],
) => void;

/** Einzelunternehmen: opening capital, deposits, withdrawals, result. */
function ownerRows(
  stock: readonly AccountBalance[],
  uses: readonly AccountBalance[],
  carry: number,
  result: number,
  row: AddRow,
) {
  const move = (a: AccountBalance) => ({
    number: a.number,
    name: a.name,
    amount: a.opening - a.closing || 0,
  });
  const deposits = stock.filter((a) =>
    within(a.number, [
      [2180, 2199],
      [2350, 2399],
    ]),
  );
  const withdrawals = stock.filter(
    (a) =>
      !deposits.includes(a) &&
      within(a.number, [
        [2100, 2179],
        [2200, 2349],
      ]),
  );
  const capital = stock.filter(
    (a) => !deposits.includes(a) && !withdrawals.includes(a),
  );
  // Booking the result to the capital account is a transfer, not a deposit.
  const direct =
    sum(capital.map((a) => a.opening - a.closing)) -
    sum(uses.map((a) => a.closing - a.opening));
  row(
    group('I', 'I.', 'Anfangskapital'),
    carry - sum(stock.map((a) => a.opening)),
  );
  row(
    group('II', 'II.', 'Einlagen'),
    sum(deposits.map((a) => a.opening - a.closing)) + Math.max(0, direct),
    [...deposits, ...(direct > 0 ? capital : [])].map(move),
  );
  row(
    group('III', 'III.', 'Entnahmen'),
    sum(withdrawals.map((a) => a.opening - a.closing)) + Math.min(0, direct),
    [...withdrawals, ...(direct < 0 ? capital : [])].map(move),
  );
  row(
    { key: RESULT, number: 'IV.', label: 'Jahresergebnis', depth: 2 },
    result,
  );
}

/** One line per partner, general and limited partners apart. */
function partnerRows(
  take: (ranges: Ranges) => AccountBalance[],
  partners: readonly PartnerAccountFacts[],
  moves: boolean,
  uncovered: { label: string; amount: number }[],
  row: AddRow,
  rows: StatementLine[],
) {
  row(group('I', 'I.', 'Kapitalanteile'), 0);
  const kinds = [
    {
      key: 'full',
      ranges: FULL_PARTNER,
      role: 'general_partner',
      label: 'persönlich haftender Gesellschafter',
    },
    {
      key: 'limited',
      ranges: LIMITED_PARTNER,
      role: 'limited_partner',
      label: 'der Kommanditisten',
    },
  ] as const;
  for (const kind of kinds) {
    const mine = partners.filter((p) => p.role === kind.role);
    // Own accounts of a partner may lie outside of the standard block.
    const numbers = mine.map((p) => ({
      partner: p,
      numbers: capitalNumbers(p),
    }));
    const extra: Ranges = numbers.flatMap((n) =>
      n.numbers.map((x) => [Number(x), Number(x)] as const),
    );
    const accounts = take([...extra, ...kind.ranges]);
    if (accounts.length === 0) continue;
    let positive = 0;
    let negative = 0;
    const memos: StatementLine['memos'] = [];
    const rest = new Set(accounts);
    for (const n of numbers) {
      const list = accounts.filter((a) => n.numbers.includes(a.number));
      list.forEach((a) => rest.delete(a));
      const amount = -sum(list.map((a) => a.closing)) || 0;
      if (amount > 0) positive += amount;
      else negative -= amount;
      memos.push({ label: n.partner.name, amount });
    }
    const others = -sum([...rest].map((a) => a.closing)) || 0;
    if (others !== 0) memos.push({ label: 'ohne Zuordnung', amount: others });
    if (others > 0) positive += others;
    else negative -= others;
    // § 264c Abs. 2 Satz 5 and 6 HGB: the loss beyond the capital.
    const shown = moves ? positive : positive - negative;
    if (moves && negative > 0)
      uncovered.push({
        label: `Nicht durch Vermögenseinlagen gedeckter Verlustanteil ${kind.label}`,
        amount: negative,
      });
    row(
      group(
        `I.${kind.key}`,
        '',
        kind.key === 'full'
          ? 'Persönlich haftende Gesellschafter'
          : 'Kommanditisten',
      ),
      shown,
      accounts.map(shareOf),
      memos,
    );
  }
  rows.find((r) => r.key === 'l.A.I')!.amount = sum(
    rows.filter((r) => r.key.startsWith('l.A.I.')).map((r) => r.amount),
  );
}

/** Equity accounts of one partner. */
export function capitalNumbers(partner: PartnerAccountFacts): string[] {
  const accounts = partnerAccounts(partner);
  const purposes =
    partner.role === 'limited_partner'
      ? (['fixed', 'loss'] as const)
      : ([
          'fixed',
          'variable',
          'withdrawal',
          'private_use',
          'private_tax',
          'contribution',
        ] as const);
  return purposes.flatMap((p) => accounts[p]?.number ?? []);
}

const USE_LABELS: [key: string, label: string, ranges: Ranges, sign: 1 | -1][] =
  [
    ['release_capital', 'Entnahmen aus der Kapitalrücklage', [[7730, 7734]], 1],
    [
      'release_legal',
      'Entnahmen aus der gesetzlichen Rücklage',
      [[7735, 7739]],
      1,
    ],
    [
      'release_parent',
      'Entnahmen aus der Rücklage für Anteile an einem herrschenden Unternehmen',
      one(7743),
      1,
    ],
    [
      'release_statutory',
      'Entnahmen aus satzungsmäßigen Rücklagen',
      one(7745),
      1,
    ],
    [
      'release_other',
      'Entnahmen aus anderen Rücklagen',
      [
        [7744, 7744],
        [7750, 7751],
      ],
      1,
    ],
    ['add_capital', 'Einstellungen in die Kapitalrücklage', one(7760), -1],
    ['add_legal', 'Einstellungen in die gesetzliche Rücklage', one(7765), -1],
    [
      'add_parent',
      'Einstellungen in die Rücklage für Anteile an einem herrschenden Unternehmen',
      one(7773),
      -1,
    ],
    [
      'add_statutory',
      'Einstellungen in satzungsmäßige Rücklagen',
      one(7775),
      -1,
    ],
    [
      'add_other',
      'Einstellungen in andere Rücklagen',
      [
        [7780, 7781],
        [7785, 7785],
      ],
      -1,
    ],
    ['advance_dividend', 'Vorabausschüttung', one(7790), -1],
    ['partners', 'Ergebnisanteile der Gesellschafter', [[7800, 7899]], -1],
  ];

/** Shown whenever something is used; always for forms under the AktG. */
function resultUse(
  base: AnnualStatements,
  facts: FormFacts,
  uses: readonly AccountBalance[],
  carry: number,
): FormStatements['result_use'] {
  const amounts = new Map<string, number>(
    Object.entries(base.equity.appropriation),
  );
  for (const a of uses) {
    const found = USE_LABELS.find(([, , ranges]) => within(a.number, ranges));
    const [key, , , sign] = found ?? ['partners', '', [], -1 as const];
    amounts.set(
      key,
      (amounts.get(key) ?? 0) + (sign === 1 ? -1 : 1) * (a.closing - a.opening),
    );
  }
  const moved = USE_LABELS.filter(([key]) => (amounts.get(key) ?? 0) !== 0);
  if (moved.length === 0 && facts.reserve !== 'aktg') return [];
  const net = base.equity.net_income;
  return [
    {
      key: 'carry',
      label: 'Gewinnvortrag/Verlustvortrag aus dem Vorjahr',
      amount: carry,
    },
    ...moved.map(([key, label, , sign]) => ({
      key,
      label,
      amount: sign * amounts.get(key)!,
    })),
    {
      key: 'profit',
      label: isPartnerForm(facts.capital)
        ? 'Noch nicht verteiltes Ergebnis'
        : 'Bilanzgewinn/Bilanzverlust',
      amount:
        net +
        carry +
        sum(moved.map(([key, , , sign]) => sign * amounts.get(key)!)),
    },
  ];
}

const isPartnerForm = (capital: CapitalKind) =>
  ['owner', 'partners', 'limited_partners'].includes(capital);

/** Shortened layout. The equity of the other forms follows the same depth;
 * §§ 264c Abs. 5, 337 Abs. 4 HGB keep the main parts visible. */
export function formLayout(
  statements: FormStatements,
  facts: FormFacts,
  layout: { balance: BalanceLayout; income: IncomeLayout },
): Pick<FormStatements, 'assets' | 'liabilities' | 'income'> {
  const liabilities = balanceLayout(statements.liabilities, layout.balance);
  // § 264c Abs. 2 Satz 6 HGB: both kinds of partners stay apart.
  const kinds = statements.liabilities.filter((l) =>
    ['l.A.I.full', 'l.A.I.limited'].includes(l.key),
  );
  if (layout.balance !== 'full' && kinds.length > 0)
    liabilities
      .find((l) => l.key === (layout.balance === 'micro' ? 'l.A' : 'l.A.I'))!
      .memos.push(
        ...kinds.map((l) => ({ label: `davon ${l.label}`, amount: l.amount })),
      );
  if (layout.balance === 'micro' && facts.capital === 'cooperative') {
    const equity = liabilities.find((l) => l.key === 'l.A')!;
    equity.memos = [
      {
        label: 'davon Geschäftsguthaben der Mitglieder',
        amount: statements.liabilities.find((l) => l.key === 'l.A.I')!.amount,
      },
      {
        label: 'davon gesetzliche Rücklage',
        amount: statements.liabilities.find((l) => l.key === 'l.A.III.1')!
          .amount,
      },
    ];
  }
  return {
    assets: balanceLayout(statements.assets, layout.balance),
    liabilities,
    income: incomeLayout(statements.income, layout.income),
  };
}
