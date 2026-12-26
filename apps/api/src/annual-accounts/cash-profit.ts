import { splitByWeights } from '../appropriations/split';
import type { EuerForm } from '../euer/form';
import type { AssetScheduleRow } from './asset-schedule';
import type { TaxStatements } from './taxes';

/** Profit of a company without a balance sheet: booked cash effects, the
 * figures no payment shows, register of assets and shares of the partners.
 * Pure functions, amounts in minor units.
 *
 * Lines and codes: Anlage EÜR and Anlage AVEÜR 2026, BMF-Schreiben vom
 * 1.9.2026, IV C 6 - S 2142/00024/010/001 (see euer/form.ts). */

const EUR = 10_000;
const CENT = 100;

/** What an entry does to the result. income and expense belong to lines 12 to
 * 76, everything else is added or deducted after the sum of the expenses. */
type EntryEffect = 'income' | 'expense' | 'reduces_expense' | 'add' | 'deduct';

export type EntryGroup =
  'private' | 'travel' | 'home' | 'turn_of_year' | 'investment' | 'other';
export const ENTRY_GROUPS: Record<EntryGroup, string> = {
  private: 'Privat genutzt',
  travel: 'Fahrten und Reisen',
  home: 'Arbeit zu Hause',
  turn_of_year: 'Zahlungen um den Jahreswechsel',
  investment: 'Geplante Anschaffungen',
  other: 'Weitere Angaben',
};

export interface EuerEntryRule {
  key: string;
  group: EntryGroup;
  line: number;
  code: string;
  label: string;
  effect: EntryEffect;
  hint?: string;
  /** May be negative. */
  signed?: true;
  /** Also for bodies that pay corporate tax: they stop at line 76. */
  corporate?: true;
}

export const EUER_ENTRIES: readonly EuerEntryRule[] = [
  {
    key: 'private_car',
    group: 'private',
    line: 20,
    code: '106',
    label: 'Private Kfz-Nutzung ohne Umsatzsteuer',
    hint: '1 % vom Bruttolistenpreis je Monat oder laut Fahrtenbuch.',
    effect: 'income',
    corporate: true,
  },
  {
    key: 'private_use',
    group: 'private',
    line: 21,
    code: '108',
    label: 'Sonstige private Entnahmen ohne Umsatzsteuer',
    hint: 'Zum Beispiel Waren oder der private Teil von Telefon.',
    effect: 'income',
    corporate: true,
  },
  {
    key: 'vat_on_private',
    group: 'private',
    line: 17,
    code: '140',
    label: 'Umsatzsteuer auf private Nutzung und Entnahmen',
    effect: 'income',
    corporate: true,
  },
  {
    key: 'meals_travel',
    group: 'travel',
    line: 65,
    code: '171',
    label: 'Verpflegungspauschalen auf Reisen',
    effect: 'expense',
  },
  {
    key: 'private_car_business',
    group: 'travel',
    line: 72,
    code: '147',
    label: 'Betriebliche Fahrten mit dem privaten Fahrzeug',
    effect: 'expense',
  },
  {
    key: 'commute_costs',
    group: 'travel',
    line: 73,
    code: '142',
    label: 'Kosten der Fahrten zwischen Wohnung und Betrieb',
    hint: 'Sie stecken schon in den gebuchten Kfz-Kosten und werden hier abgezogen.',
    effect: 'reduces_expense',
  },
  {
    key: 'commute_allowance',
    group: 'travel',
    line: 74,
    code: '176',
    label: 'Entfernungspauschale für diese Fahrten',
    effect: 'expense',
  },
  {
    key: 'home_office_room',
    group: 'home',
    line: 66,
    code: '172',
    label: 'Häusliches Arbeitszimmer',
    effect: 'expense',
  },
  {
    key: 'home_office_days',
    group: 'home',
    line: 67,
    code: '163',
    label: 'Tagespauschale für Arbeit zu Hause',
    effect: 'expense',
  },
  {
    key: 'vat_refund_shift',
    group: 'turn_of_year',
    line: 18,
    code: '141',
    label: 'Erstattete Umsatzsteuer: Verschiebung nach der Zehn-Tage-Regel',
    hint: 'Plus: gehört in dieses Jahr, Minus: gehört in ein anderes Jahr.',
    effect: 'income',
    signed: true,
    corporate: true,
  },
  {
    key: 'vat_paid_shift',
    group: 'turn_of_year',
    line: 59,
    code: '186',
    label: 'Gezahlte Umsatzsteuer: Verschiebung nach der Zehn-Tage-Regel',
    hint: 'Plus: gehört in dieses Jahr, Minus: gehört in ein anderes Jahr.',
    effect: 'expense',
    signed: true,
    corporate: true,
  },
  {
    key: 'iab',
    group: 'investment',
    line: 89,
    code: '187',
    label: 'Investitionsabzugsbetrag dieses Jahres',
    effect: 'deduct',
  },
  {
    key: 'iab_back_2023',
    group: 'investment',
    line: 85,
    code: '180',
    label: 'Hinzurechnung des Abzugsbetrags aus 2023',
    effect: 'add',
  },
  {
    key: 'iab_back_2024',
    group: 'investment',
    line: 86,
    code: '181',
    label: 'Hinzurechnung des Abzugsbetrags aus 2024',
    effect: 'add',
  },
  {
    key: 'iab_back_2025',
    group: 'investment',
    line: 87,
    code: '182',
    label: 'Hinzurechnung des Abzugsbetrags aus 2025',
    effect: 'add',
  },
  {
    key: 'flat_expenses',
    group: 'other',
    line: 24,
    code: '195',
    label: 'Betriebsausgabenpauschale für bestimmte Berufe',
    hint: 'Nur statt der einzelnen Ausgaben.',
    effect: 'expense',
  },
  {
    key: 'non_deductible',
    group: 'other',
    line: 75,
    code: '139',
    label: 'Nicht abziehbarer Teil gebuchter Ausgaben',
    effect: 'reduces_expense',
    corporate: true,
  },
  {
    key: 'tax_free',
    group: 'other',
    line: 79,
    code: '240',
    label: 'Steuerfreie Einnahmen als Übungsleiter oder im Ehrenamt',
    effect: 'deduct',
  },
  {
    key: 'tax_free_other',
    group: 'other',
    line: 80,
    code: '241',
    label: 'Andere steuerfreie Einnahmen nach § 3 EStG',
    effect: 'deduct',
  },
  {
    key: 'tax_free_costs',
    group: 'other',
    line: 82,
    code: '243',
    label:
      'Ausgaben zu steuerfreien Einnahmen als Übungsleiter oder im Ehrenamt',
    effect: 'add',
  },
  {
    key: 'tax_free_other_costs',
    group: 'other',
    line: 83,
    code: '244',
    label: 'Ausgaben zu anderen steuerfreien Einnahmen',
    effect: 'add',
  },
  {
    key: 'method_change',
    group: 'other',
    line: 90,
    code: '250',
    label: 'Korrektur nach einem Wechsel von der Bilanz',
    effect: 'add',
    signed: true,
  },
  {
    key: 'shares_in_partnerships',
    group: 'other',
    line: 92,
    code: '255',
    label: 'Ergebnis aus Beteiligungen an Personengesellschaften',
    effect: 'add',
    signed: true,
  },
  {
    key: 'interest_4a',
    group: 'other',
    line: 97,
    code: '271',
    label: 'Nicht abziehbare Schuldzinsen wegen hoher Entnahmen',
    hint: 'Sind keine betroffen, 0 eintragen.',
    effect: 'add',
  },
];

export const euerEntry = (key: string): EuerEntryRule | undefined =>
  EUER_ENTRIES.find((e) => e.key === key);

export const entriesFor = (corporate: boolean): readonly EuerEntryRule[] =>
  corporate ? EUER_ENTRIES.filter((e) => e.corporate) : EUER_ENTRIES;

export interface EuerEntry {
  key: string;
  amount: number;
}

export interface ProfitLine {
  line: number;
  code: string | null;
  title: string;
  part: 'income' | 'expense' | 'result';
  /** As on the form: every value positive, the form adds or deducts it. */
  amount: number;
  not_deductible: number;
  accounts: string[];
  /** Share of the amount that was entered, not booked. */
  entered: number;
}

export interface CashProfit {
  lines: ProfitLine[];
  income: number;
  expenses: number;
  /** Line 77 less line 78. */
  surplus: number;
  /** Line 93 less line 92 and before § 4 Abs. 4a EStG. */
  profit: number;
  /** What entries change against the booked result. */
  adjustments: Array<{ label: string; amount: number }>;
}

/** Lines 12 to 98; bodies that pay corporate tax stop at line 76. */
export function cashProfit(
  form: Pick<EuerForm, 'lines'>,
  entries: readonly EuerEntry[],
  corporate: boolean,
): CashProfit {
  const lines = new Map<number, ProfitLine>();
  for (const l of form.lines)
    lines.set(l.line, {
      line: l.line,
      code: l.code,
      title: l.title,
      part: l.section,
      amount: l.amount,
      not_deductible: l.not_deductible,
      accounts: l.accounts,
      entered: 0,
    });
  const adjustments: CashProfit['adjustments'] = [];
  let income = form.lines
    .filter((l) => l.section === 'income')
    .reduce((a, l) => a + l.amount, 0);
  let expenses = form.lines
    .filter((l) => l.section === 'expense')
    .reduce((a, l) => a + l.amount, 0);
  let after = 0;
  for (const { key, amount } of entries) {
    const rule = euerEntry(key);
    if (!rule || (corporate && !rule.corporate))
      throw new RangeError(`unknown_euer_entry:${key}`);
    if (amount === 0 && key !== 'interest_4a') continue;
    const { effect } = rule;
    if (effect === 'income') income += amount;
    else if (effect === 'expense') expenses += amount;
    else if (effect === 'reduces_expense') expenses -= amount;
    else after += effect === 'add' ? amount : -amount;
    adjustments.push({
      label: rule.label,
      amount: effect === 'expense' || effect === 'deduct' ? -amount : amount,
    });
    const known = lines.get(rule.line);
    lines.set(rule.line, {
      line: rule.line,
      code: rule.code,
      title: known?.title ?? rule.label,
      part:
        effect === 'income'
          ? 'income'
          : effect === 'add' || effect === 'deduct'
            ? 'result'
            : 'expense',
      amount: (known?.amount ?? 0) + amount,
      not_deductible: known?.not_deductible ?? 0,
      accounts: known?.accounts ?? [],
      entered: (known?.entered ?? 0) + amount,
    });
  }
  const surplus = income - expenses;
  const profit = surplus + after;
  const sum = (
    line: number,
    code: string | null,
    title: string,
    part: ProfitLine['part'],
    amount: number,
  ) =>
    lines.set(line, {
      line,
      code,
      title,
      part,
      amount,
      not_deductible: 0,
      accounts: [],
      entered: 0,
    });
  sum(23, '159', 'Summe Betriebseinnahmen', 'income', income);
  sum(76, '199', 'Summe Betriebsausgaben', 'expense', expenses);
  if (!corporate) {
    const interest = lines.get(97)?.amount ?? 0;
    sum(93, '290', 'Korrigierter Gewinn/Verlust', 'result', profit - interest);
    sum(
      96,
      '293',
      'Steuerpflichtiger Gewinn/Verlust vor Schuldzinsen',
      'result',
      profit - interest,
    );
    sum(98, '219', 'Steuerpflichtiger Gewinn/Verlust', 'result', profit);
  }
  return {
    lines: [...lines.values()].sort((a, b) => a.line - b.line),
    income,
    expenses,
    surplus,
    profit,
    adjustments,
  };
}

/** § 4 Abs. 4a Satz 4 EStG: interest that is always deductible. */
export const FREE_INTEREST = 2_050 * EUR;

// -- register of assets, Anlage AVEÜR ----------------------------------------

export type AssetGroup =
  | 'land'
  | 'building'
  | 'land_right'
  | 'intangible'
  | 'vehicle'
  | 'office'
  | 'movable';
export const ASSET_GROUPS: Record<AssetGroup, string> = {
  land: 'Grund und Boden',
  building: 'Gebäude',
  land_right: 'Andere Grundstücksrechte',
  intangible: 'Immaterielle Wirtschaftsgüter',
  vehicle: 'Kfz',
  office: 'Büroausstattung',
  movable: 'Andere bewegliche Wirtschaftsgüter',
};
type AssetField =
  'cost' | 'start' | 'additions' | 'depreciation' | 'disposals' | 'end';
type LineCode = [line: number, code: string];
export const ASSET_LINES: Record<
  AssetGroup,
  Partial<Record<AssetField, LineCode>>
> = {
  land: {
    cost: [4, '100'],
    start: [5, '101'],
    additions: [6, '102'],
    disposals: [7, '105'],
    end: [8, '106'],
  },
  building: {
    cost: [9, '110'],
    start: [10, '111'],
    additions: [11, '112'],
    depreciation: [13, '114'],
    disposals: [14, '115'],
    end: [15, '116'],
  },
  land_right: {
    cost: [16, '120'],
    start: [17, '121'],
    additions: [18, '122'],
    depreciation: [19, '124'],
    disposals: [20, '125'],
    end: [21, '126'],
  },
  intangible: {
    cost: [34, '320'],
    start: [35, '321'],
    additions: [36, '322'],
    depreciation: [37, '324'],
    disposals: [38, '325'],
    end: [39, '326'],
  },
  vehicle: {
    cost: [40, '400'],
    start: [41, '401'],
    additions: [42, '402'],
    depreciation: [44, '404'],
    disposals: [45, '405'],
    end: [46, '406'],
  },
  office: {
    cost: [48, '410'],
    start: [49, '411'],
    additions: [50, '412'],
    depreciation: [52, '414'],
    disposals: [53, '415'],
    end: [54, '416'],
  },
  movable: {
    cost: [55, '420'],
    start: [56, '421'],
    additions: [57, '422'],
    depreciation: [59, '424'],
    disposals: [60, '425'],
    end: [61, '426'],
  },
};
export const ASSET_FIELDS: Record<AssetField, string> = {
  cost: 'Anschaffungskosten',
  start: 'Buchwerte am Jahresanfang',
  additions: 'Zugänge',
  depreciation: 'Abschreibung',
  disposals: 'Abgänge',
  end: 'Buchwerte am Jahresende',
};

/** Account names of the SKR04 (edition 2026) that name one group. */
const ACCOUNT_GROUPS: Array<[number, number, AssetGroup]> = [
  [100, 179, 'intangible'],
  [210, 210, 'land_right'],
  [215, 215, 'land'],
  [220, 220, 'land_right'],
  [235, 235, 'land'],
  [240, 270, 'building'],
  [300, 305, 'building'],
  [340, 380, 'building'],
  [400, 510, 'movable'],
  [520, 540, 'vehicle'],
  [560, 640, 'movable'],
  [650, 650, 'office'],
  [680, 690, 'movable'],
];
/** Low-value goods have their own line in the Anlage EÜR. */
const LOW_VALUE = 670;

export interface AssetRegister {
  groups: Array<{ group: AssetGroup } & Record<AssetField, number>>;
  /** Accounts nobody assigned to a group yet. */
  open: Array<{ account: string; name: string }>;
  depreciation: { land: number; intangible: number; movable: number };
}

export function assetRegister(
  rows: readonly AssetScheduleRow[],
  chosen: Readonly<Record<string, string>>,
): AssetRegister {
  const groups = new Map<AssetGroup, AssetRegister['groups'][number]>();
  const open: AssetRegister['open'] = [];
  for (const row of rows) {
    const number = Number(row.account);
    if (number === LOW_VALUE) continue;
    const pick = chosen[row.account];
    const group =
      pick !== undefined && pick in ASSET_GROUPS
        ? (pick as AssetGroup)
        : ACCOUNT_GROUPS.find(([a, b]) => number >= a && number <= b)?.[2];
    if (!group) {
      open.push({ account: row.account, name: row.name });
      continue;
    }
    const sum = groups.get(group) ?? {
      group,
      cost: 0,
      start: 0,
      additions: 0,
      depreciation: 0,
      disposals: 0,
      end: 0,
    };
    sum.cost += row.cost_start;
    sum.start += row.book_value_start;
    sum.additions += row.additions;
    sum.depreciation += row.depreciation_year;
    sum.disposals += row.disposals - row.depreciation_disposals;
    sum.end += row.book_value_end;
    groups.set(group, sum);
  }
  const list = (Object.keys(ASSET_GROUPS) as AssetGroup[]).flatMap(
    (g) => groups.get(g) ?? [],
  );
  const total = (...wanted: AssetGroup[]) =>
    list
      .filter((g) => wanted.includes(g.group))
      .reduce((a, g) => a + g.depreciation, 0);
  return {
    groups: list,
    open,
    depreciation: {
      land: total('building', 'land_right'),
      intangible: total('intangible'),
      movable: total('vehicle', 'office', 'movable'),
    },
  };
}

// -- shares of the partners --------------------------------------------------

export interface PartnerBasis {
  id: string;
  name: string;
  /** Agreed shares, contributions or 1 each. */
  weight: number;
  /** Takes part in a loss as well. */
  loss: boolean;
  joined_on: string | null;
  left_on: string | null;
}
export interface PartnerAmount {
  partner_id: string;
  /** Agreed in advance, e.g. for work (Vorab). */
  prior: number;
  /** Own income or cost of the partner for the company
   * (Sonderbetriebseinnahmen less Sonderbetriebsausgaben). */
  special: number;
  /** Share of the rest; null: by weight. Needed when the split changed within
   * the year. */
  share: number | null;
}
export interface PartnerResult {
  partner_id: string;
  name: string;
  prior: number;
  share: number;
  special: number;
  total: number;
  joined_on: string | null;
  left_on: string | null;
}

/** null: the entered shares do not add up to the rest. */
export function partnerResults(
  profit: number,
  partners: readonly PartnerBasis[],
  amounts: readonly PartnerAmount[],
): PartnerResult[] | null {
  if (!partners.length) return [];
  const of = (id: string) => amounts.find((a) => a.partner_id === id);
  const total = Math.round(profit / CENT) * CENT;
  const rest = total - partners.reduce((a, p) => a + (of(p.id)?.prior ?? 0), 0);
  const entered = partners.map((p) => of(p.id)?.share ?? null);
  const shares = entered.some((s) => s !== null)
    ? entered.map((s) => s ?? 0)
    : splitByWeights(
        rest,
        partners.map((p) => (rest < 0 && !p.loss ? 0 : p.weight)),
      ).map((s) => s.amount);
  if (shares.reduce((a, b) => a + b, 0) !== rest) return null;
  return partners.map((p, i) => {
    const { prior = 0, special = 0 } = of(p.id) ?? {};
    return {
      partner_id: p.id,
      name: p.name,
      prior,
      share: shares[i],
      special,
      total: prior + shares[i] + special,
      joined_on: p.joined_on,
      left_on: p.left_on,
    };
  });
}

// -- the same figures for the tax calculation --------------------------------

const REVENUE = new Set([12, 15, 16]);
const WAGES = ['6020', '6024', '6027'];

/** Cash effects per account in the form of an income statement. The result is
 * the one before anything is added back, so that the tax calculation can apply
 * its own rules to every account. */
export function cashStatements(
  accounts: ReadonlyArray<{ account: string; name: string; amount: number }>,
  form: Pick<EuerForm, 'lines'>,
): TaxStatements {
  const revenue = form.lines
    .filter((l) => REVENUE.has(l.line))
    .reduce((a, l) => a + l.amount, 0);
  const shares = accounts.map((a) => ({
    number: a.account,
    name: a.name,
    // An expense line carries positive expenses.
    amount: -a.amount,
  }));
  const wages = shares
    .filter((a) => WAGES.includes(a.number))
    .reduce((a, b) => a + b.amount, 0);
  return {
    income: [
      { key: '6a', sign: -1, amount: wages, accounts: [] },
      { key: 'cash', sign: -1, amount: 0, accounts: shares },
    ],
    totals: { revenue },
    equity: {
      net_income: accounts.reduce((a, b) => a + b.amount, 0),
    },
  };
}
