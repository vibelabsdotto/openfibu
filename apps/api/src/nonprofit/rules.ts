import type { SphereScheme } from '../legal-forms/profile';

/** Pure rules for charitable bodies (§§ 55, 62, 63, 64 AO) and for the spheres
 * of other associations and foundations. Money in minor units (SCALE 4). No
 * database, no clock. */

export const SPHERES = [
  {
    key: 'ideal',
    label: 'Ideeller Bereich',
    hint: 'Beiträge, Spenden, Zuschüsse und die Kosten dafür',
  },
  {
    key: 'assets',
    label: 'Vermögensverwaltung',
    hint: 'Zinsen, Miete und Pacht',
  },
  {
    key: 'purpose',
    label: 'Zweckbetrieb',
    hint: 'Einnahmen, die direkt zum Satzungszweck gehören',
  },
  {
    key: 'business',
    label: 'Wirtschaftlicher Geschäftsbetrieb',
    hint: 'Zum Beispiel Vereinsfest, Verkauf und Werbung',
  },
] as const;
export type Sphere = (typeof SPHERES)[number]['key'];
export const SPHERE_KEYS = SPHERES.map((s) => s.key);

export interface SphereRule {
  key: Sphere;
  label: string;
  hint: string;
}
/** Without a tax exemption there is no Zweckbetrieb (§ 65 AO). What members pay
 * and what the purpose costs stays out of the income (§ 8 Abs. 5, § 10 Nr. 1
 * KStG). */
const separateSpheres = (members: boolean): SphereRule[] => [
  members
    ? {
        key: 'ideal',
        label: 'Mitglieder und Satzung',
        hint: 'Beiträge, Spenden und Kosten für den Vereinszweck',
      }
    : {
        key: 'ideal',
        label: 'Stiftungszweck',
        hint: 'Spenden, Zuwendungen und Kosten für den Zweck',
      },
  {
    key: 'assets',
    label: 'Vermögensverwaltung',
    hint: 'Zinsen, Miete und Pacht',
  },
  {
    key: 'business',
    label: 'Wirtschaftlicher Betrieb',
    hint: 'Zum Beispiel Verkauf, Feste und Werbung',
  },
];
export const spheresOf = (
  scheme: SphereScheme,
  members: boolean,
): readonly SphereRule[] =>
  scheme === 'charitable' ? SPHERES : separateSpheres(members);

const EUR = 10_000;
/** § 64 Abs. 3 AO: receipts including VAT, all taxable businesses together.
 * Both limits were raised for 2026 (Steueränderungsgesetz 2025, BGBl. 2025 I
 * Nr. 363). */
export const businessLimit = (year: number): number =>
  (year >= 2026 ? 50_000 : 45_000) * EUR;
/** § 55 Abs. 1 Nr. 5 Satz 4 AO: yearly receipts of the whole body. */
export const timelyUseLimit = (year: number): number =>
  (year >= 2026 ? 100_000 : 45_000) * EUR;

export interface SphereFact {
  sphere: Sphere | null;
  direction: 'income' | 'expense' | 'investment';
  /** Including VAT. Negative for reversals and refunds. */
  gross: number;
}
export interface SphereTotals {
  income: number;
  expense: number;
  /** Purchase of fixed assets; not part of the surplus. */
  investment: number;
  surplus: number;
}
const noTotals = (): SphereTotals => ({
  income: 0,
  expense: 0,
  investment: 0,
  surplus: 0,
});
export type YearTotals = Record<Sphere | 'unassigned' | 'total', SphereTotals>;

export function sphereTotals(facts: readonly SphereFact[]): YearTotals {
  const totals = Object.fromEntries(
    [...SPHERE_KEYS, 'unassigned', 'total'].map((k) => [k, noTotals()]),
  ) as YearTotals;
  for (const fact of facts)
    for (const key of [fact.sphere ?? 'unassigned', 'total'] as const) {
      const t = totals[key];
      t[fact.direction] += fact.gross;
      t.surplus = t.income - t.expense;
    }
  return totals;
}

/** Not receipts for a supply (AEAO zu § 64 Abs. 3): private use, sale of fixed
 * assets, released provisions, insurance payments, grants and allowances. */
export const NO_RECEIPT = '^(46[0-8]|484[4-9]|485|49[0-3]|497|498[0-2])';
/** Taxable receipts for the limit of § 64 Abs. 3 AO. Refunded VAT does not
 * count either. */
export const businessReceipts = (
  facts: readonly (SphereFact & { account: string })[],
): number =>
  sphereTotals(
    facts.filter(
      (f) =>
        f.sphere === 'business' &&
        /^[47]/.test(f.account) &&
        !new RegExp(NO_RECEIPT).test(f.account),
    ),
  ).business.income;

/** Both limits are met up to and including the amount. */
export function limitState(amount: number, limit: number) {
  return {
    amount,
    limit,
    remaining: Math.max(0, limit - amount),
    exceeded: amount > limit,
  };
}

// -- reserves --------------------------------------------------------------

export const RESERVE_KINDS = [
  {
    key: 'project',
    label: 'Projektrücklage',
    basis: '§ 62 Abs. 1 Nr. 1 AO',
    hint: 'Geld für ein bestimmtes Vorhaben, zum Beispiel ein neues Vereinsheim',
  },
  {
    key: 'replacement',
    label: 'Wiederbeschaffung',
    basis: '§ 62 Abs. 1 Nr. 2 AO',
    hint: 'Ersatz für Dinge, die ihr weiter braucht, in Höhe der Abschreibung',
  },
  {
    key: 'free',
    label: 'Freie Rücklage',
    basis: '§ 62 Abs. 1 Nr. 3 AO',
    hint: 'Ohne festen Zweck, bis zum Höchstbetrag',
  },
  {
    key: 'shareholding',
    label: 'Beteiligung erhalten',
    basis: '§ 62 Abs. 1 Nr. 4 AO',
    hint: 'Anteile an einer Kapitalgesellschaft halten; mindert die freie Rücklage',
  },
  {
    key: 'assets',
    label: 'Zum Vermögen',
    basis: '§ 62 Abs. 3 AO',
    hint: 'Erbschaften und Spenden, die ausdrücklich fürs Vermögen gedacht sind',
  },
  {
    key: 'foundation',
    label: 'Vermögen der jungen Stiftung',
    basis: '§ 62 Abs. 4 AO',
    hint: 'Im Gründungsjahr und in den drei Jahren danach',
  },
] as const;
export type ReserveKind = (typeof RESERVE_KINDS)[number]['key'];

export interface ReserveYear {
  year: number;
  totals: Pick<YearTotals, Sphere>;
  /** Added to the free reserve in this year. */
  free: number;
  /** Spent or reserved for shareholdings (§ 62 Abs. 1 Nr. 4 AO). */
  shareholding: number;
}
export interface FreeReserveYear {
  year: number;
  asset_surplus: number;
  other_funds: number;
  /** One third plus ten percent, before shareholdings. */
  own: number;
  /** Excess of shareholdings over the maximum, from earlier years. */
  overhang_before: number;
  carried: { year: number; amount: number }[];
  maximum: number;
  used: number;
  available: number;
  exceeded: number;
  overhang_after: number;
}

/** Down to whole cents: the shares are upper limits. */
const floorCent = (value: number) => Math.floor(value / 100) * 100;

/**
 * Maximum of the free reserve (§ 62 Abs. 1 Nr. 3 AO, AEAO zu § 62 Nr. 9 to 12):
 * a third of the surplus of asset management plus ten percent of the other
 * funds: gross receipts of the ideal sphere and the surpluses of the other two.
 * Losses never reduce the base. Unused amounts stay available for two years.
 * `years` must be consecutive and ascending.
 */
export function freeReserve(years: readonly ReserveYear[]): FreeReserveYear[] {
  const result: FreeReserveYear[] = [];
  let unused: { year: number; amount: number }[] = [];
  let overhang = 0;
  for (const y of years) {
    const assetSurplus = Math.max(0, y.totals.assets.surplus);
    const otherFunds =
      Math.max(0, y.totals.ideal.income) +
      Math.max(0, y.totals.purpose.surplus) +
      Math.max(0, y.totals.business.surplus);
    const own = floorCent(assetSurplus / 3) + floorCent(otherFunds / 10);
    unused = unused.filter((u) => u.year >= y.year - 2 && u.amount > 0);
    const carried = unused.map((u) => ({ ...u }));
    // Oldest amount first, so nothing expires that could still be used.
    const pots = [...unused, { year: y.year, amount: own }];
    const take = (amount: number) => {
      let left = amount;
      for (const pot of pots) {
        const part = Math.min(pot.amount, left);
        pot.amount -= part;
        left -= part;
      }
      return left;
    };
    const before = overhang;
    overhang = take(overhang + y.shareholding);
    const maximum = pots.reduce((sum, p) => sum + p.amount, 0);
    const exceeded = take(y.free);
    unused = pots;
    result.push({
      year: y.year,
      asset_surplus: assetSurplus,
      other_funds: otherFunds,
      own,
      overhang_before: before,
      carried,
      maximum,
      used: y.free,
      available: maximum - (y.free - exceeded),
      exceeded,
      overhang_after: overhang,
    });
  }
  return result;
}

export interface FundsYear {
  year: number;
  totals: YearTotals;
  /** Additions to reserves and assets under § 62 AO. */
  reserved: number;
  released: number;
}
export interface UseOfFundsYear {
  year: number;
  /** Receipts minus the costs of asset management and business. */
  inflow: number;
  released: number;
  reserved: number;
  /** Spent for the statutory purposes, including purchased assets. */
  spent: number;
  /** Spent earlier than required; counts for later years. */
  advance: number;
  open: { year: number; amount: number; use_by: number; overdue: boolean }[];
  open_total: number;
  /** § 55 Abs. 1 Nr. 5 Satz 4 AO: no period up to 100,000 EUR a year. */
  exempt: boolean;
}

/**
 * Mittelverwendungsrechnung (§ 55 Abs. 1 Nr. 5 AO, AEAO zu § 55 Nr. 27 ff.):
 * looks at all funds together, oldest first. Funds of a year must be spent by
 * the end of the second year after it.
 */
export function useOfFunds(years: readonly FundsYear[]): UseOfFundsYear[] {
  let open: { year: number; amount: number }[] = [];
  let advance = 0;
  return years.map((y) => {
    const t = y.totals;
    const inflow =
      t.total.income -
      t.assets.expense -
      t.assets.investment -
      t.business.expense -
      t.business.investment;
    const spent =
      t.ideal.expense +
      t.ideal.investment +
      t.purpose.expense +
      t.purpose.investment;
    open.push({ year: y.year, amount: Math.max(0, inflow + y.released) });
    let use =
      spent + y.reserved + advance + Math.max(0, -(inflow + y.released));
    open = open
      .map((o) => {
        const part = Math.min(o.amount, use);
        use -= part;
        return { ...o, amount: o.amount - part };
      })
      .filter((o) => o.amount > 0);
    advance = use;
    return {
      year: y.year,
      inflow,
      released: y.released,
      reserved: y.reserved,
      spent,
      advance,
      open: open.map((o) => ({
        ...o,
        use_by: o.year + 2,
        overdue: y.year >= o.year + 2,
      })),
      open_total: open.reduce((sum, o) => sum + o.amount, 0),
      exempt: t.total.income <= timelyUseLimit(y.year),
    };
  });
}

// -- notices and receipts ---------------------------------------------------

/** Last day on which receipts may be issued (§ 63 Abs. 5 AO): not older than
 * five years (Freistellung) or three calendar years (§ 60a AO). */
export function noticeValidUntil(
  kind: 'exemption' | 'determination',
  date: string,
): string {
  const [y, m, d] = date.split('-').map(Number);
  const year = y + (kind === 'exemption' ? 5 : 3);
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${year}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

const ONES = [
  '',
  'ein',
  'zwei',
  'drei',
  'vier',
  'fünf',
  'sechs',
  'sieben',
  'acht',
  'neun',
  'zehn',
  'elf',
  'zwölf',
  'dreizehn',
  'vierzehn',
  'fünfzehn',
  'sechzehn',
  'siebzehn',
  'achtzehn',
  'neunzehn',
];
const TENS = [
  '',
  '',
  'zwanzig',
  'dreißig',
  'vierzig',
  'fünfzig',
  'sechzig',
  'siebzig',
  'achtzig',
  'neunzig',
];
function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const tail =
    rest < 20
      ? ONES[rest]
      : (rest % 10 ? `${ONES[rest % 10]}und` : '') +
        TENS[Math.floor(rest / 10)];
  return (hundreds ? `${ONES[hundreds]}hundert` : '') + tail;
}
/** Whole number in German words; "eins" instead of a trailing "ein". */
export function numberInWords(n: number): string {
  if (!Number.isSafeInteger(n) || n < 0 || n >= 1_000_000_000)
    throw new RangeError('number_in_words_out_of_range');
  if (n === 0) return 'null';
  const millions = Math.floor(n / 1_000_000);
  const thousands = Math.floor((n % 1_000_000) / 1000);
  const rest = n % 1000;
  const words =
    (millions
      ? millions === 1
        ? 'eine Million '
        : `${belowThousand(millions)} Millionen `
      : '') +
    (thousands ? `${belowThousand(thousands)}tausend` : '') +
    belowThousand(rest);
  return (rest % 100 === 1 ? `${words}s` : words).trim();
}
/** Amount for a receipt, e.g. "eintausenddreihundertzweiundzwanzig Euro und 50 Cent". */
export function amountInWords(minor: number): string {
  const cents = Math.round(minor / 100);
  const euro = Math.floor(cents / 100);
  const rest = cents % 100;
  const euros = euro === 1 ? 'ein' : numberInWords(euro);
  return `${euros} Euro${rest ? ` und ${String(rest).padStart(2, '0')} Cent` : ''}`;
}
