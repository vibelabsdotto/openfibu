import type { ReportDocument } from '../common/report-output';
import type { AccountShare } from './statements';
import { amountOf, textOf, yesNo, type Answers } from './questions';
import type { TaxMissing, TaxStatements, TaxStep } from './taxes';

/** Income of an association or foundation that is not charitable. § 8 Abs. 2
 * KStG turns only the income of companies into business income, so interest and
 * rent follow their own rules, fees of members stay out (§ 8 Abs. 5 KStG) and
 * costs of the purpose are not deductible (§ 10 Nr. 1 KStG). Pure functions,
 * amounts in minor units. The closing and the tax forecast share them. */

const EUR = 10_000;
/** § 20 Abs. 9 EStG, R 8.1 Abs. 2 KStR. */
export const SAVINGS_ALLOWANCE = 1_000 * EUR;
/** § 22 Nr. 3 Satz 2 EStG: below this amount nothing is taxed. */
const SMALL_SERVICES = 256 * EUR;

export interface SphereAccount {
  account: string;
  name: string;
  amount: number;
}
/** What the books say about the spheres of such a body. */
export interface BodyFacts {
  /** false: a foundation, § 80 Abs. 1 BGB. */
  members: boolean;
  /** Without registration an economic main purpose ends the liability to
   * corporate tax (BFH 23.09.2026, I R 27/23). */
  registered: boolean;
  unassigned: number;
  /** Including VAT. */
  spheres: Array<{
    key: string;
    label: string;
    income: number;
    expense: number;
  }>;
  /** Some booking belongs to the economic business. */
  business: boolean;
  fees: number;
  /** Income of the purpose that is neither a fee nor a gift. */
  ideal_open: SphereAccount[];
  capital: SphereAccount[];
  rental: SphereAccount[];
  /** Neither interest nor rent by its account. */
  other: SphereAccount[];
  /** Dividends, funds, shares and sales: rules that are not built. */
  asset_open: SphereAccount[];
  asset_costs: SphereAccount[];
  asset_vat: boolean;
  /** Taxes booked outside the business; positive: paid. */
  taxes: SphereAccount[];
  /** Everything owned less debts at the end of the year. */
  net_assets: number;
  /** § 83c BGB; null: no such account is in use. */
  endowment: number | null;
  /** Reserve for gains from exchanging assets. */
  exchange_reserve: number;
  federal_state: string | null;
  report: ReportDocument;
}

export interface SeparateIncome {
  capital: { gross: number; allowance: number; income: number };
  rental: {
    gross: number;
    costs: number;
    depreciation: number;
    income: number;
  };
  /** § 22 Nr. 3 EStG. */
  other: { gross: number; result: number; income: number };
}

const total = (list: readonly SphereAccount[]) =>
  list.reduce((n, a) => n + a.amount, 0);
const names = (list: readonly SphereAccount[]) =>
  list.map((a) => `${a.account} ${a.name}`).join(', ');

/** Something besides fees and the purpose can be taxed. */
export const hasIncome = (body: BodyFacts): boolean =>
  body.business ||
  [body.capital, body.rental, body.other, body.asset_open].some(
    (list) => list.length > 0,
  );

export function separateIncome(
  body: BodyFacts,
  answers: Answers,
): { income: SeparateIncome; steps: TaxStep[]; missing: TaxMissing[] } {
  const missing: TaxMissing[] = [];
  const miss = (code: string, message: string, amount?: number) =>
    missing.push({ code, message, ...(amount ? { amount } : {}) });
  const ask = (needed: boolean, key: string, message: string) => {
    if (!needed) return 0;
    const value = amountOf(answers, key);
    if (value === null) miss(key, message);
    return value ?? 0;
  };

  if (body.unassigned)
    miss(
      'spheres_open',
      body.unassigned === 1
        ? 'Eine Buchung hat noch keinen Bereich.'
        : `${body.unassigned} Buchungen haben noch keinen Bereich.`,
    );
  if (body.ideal_open.length)
    miss(
      'ideal_income_open',
      body.members
        ? `Weder Beitrag noch Spende: ${names(body.ideal_open)}. Ordne diese Einnahmen der Vermögensverwaltung oder dem Betrieb zu.`
        : `Weder Spende noch Zuschuss: ${names(body.ideal_open)}. Eine Stiftung hat keine Mitglieder. Ordne diese Einnahmen der Vermögensverwaltung oder dem Betrieb zu.`,
      total(body.ideal_open),
    );
  if (body.asset_open.length)
    miss(
      'asset_income_unsupported',
      `Dividenden, Beteiligungen, Währungsgewinne und Verkäufe werden noch nicht berechnet: ${names(body.asset_open)}. Kläre sie mit einer Steuerberatung.`,
      total(body.asset_open),
    );
  if (body.asset_vat)
    miss(
      'asset_vat_unsupported',
      'In der Vermögensverwaltung steht Umsatzsteuer. Vermietung mit Umsatzsteuer wird noch nicht berechnet. Kläre sie mit einer Steuerberatung.',
    );

  const interest = total(body.capital);
  if (interest < 0)
    miss(
      'capital_loss_unsupported',
      'Verluste aus Kapitalvermögen haben einen eigenen Verlustvortrag (§ 20 Abs. 6 EStG). Er wird noch nicht berechnet.',
      interest,
    );
  // Never more than the income; real costs are not deductible.
  const allowance = Math.min(Math.max(0, interest), SAVINGS_ALLOWANCE);

  const others = total(body.other);
  const otherRent = ask(
    others !== 0,
    'other_rent',
    `Wie viel davon ist Miete oder Pacht: ${names(body.other)}?`,
  );
  if (others >= 0 && otherRent > others)
    miss(
      'other_rent_too_high',
      'Die Miete auf anderen Konten ist höher als diese Einnahmen.',
    );
  const rent = total(body.rental) + otherRent;
  const costs = total(body.asset_costs);
  const rentalCosts = ask(
    rent !== 0 && costs !== 0,
    'rental_costs',
    'Welche Ausgaben der Vermögensverwaltung gehören zur Vermietung?',
  );
  if (rentalCosts > Math.max(0, costs))
    miss(
      'rental_costs_too_high',
      'Die Kosten der Vermietung sind höher als die Ausgaben der Vermögensverwaltung.',
    );
  const depreciation = ask(
    rent !== 0,
    'rental_depreciation',
    'Wie hoch ist die Abschreibung der vermieteten Gebäude?',
  );
  const services = others - otherRent;
  const result = ask(
    services !== 0,
    'other_income',
    'Wie hoch ist der Überschuss aus den übrigen Einnahmen?',
  );
  if (services >= 0 && result > services)
    miss(
      'other_income_too_high',
      'Der Überschuss ist höher als die Einnahmen, aus denen er stammt.',
    );

  const income: SeparateIncome = {
    capital: { gross: interest, allowance, income: interest - allowance },
    rental: {
      gross: rent,
      costs: rentalCosts,
      depreciation,
      income: rent - rentalCosts - depreciation,
    },
    other: {
      gross: services,
      result,
      income: result < SMALL_SERVICES ? 0 : result,
    },
  };
  const steps: TaxStep[] = [
    {
      key: 'income_capital',
      label: 'Zinsen nach Sparer-Pauschbetrag',
      amount: income.capital.income,
      basis: '§ 20 EStG',
      accounts: shares(body.capital),
    },
    {
      key: 'income_rental',
      label: 'Überschuss aus Vermietung',
      amount: income.rental.income,
      basis: '§ 21 EStG',
      accounts: shares(body.rental),
    },
    {
      key: 'income_other',
      label: 'Sonstige Einkünfte',
      amount: income.other.income,
      basis: '§ 22 Nr. 3 EStG',
      accounts: shares(body.other),
    },
  ];
  return { income, steps, missing };
}

const shares = (list: readonly SphereAccount[]): AccountShare[] =>
  list.map(({ account, name, amount }) => ({ number: account, name, amount }));

/** Taxes paid outside the business reduce no income, but they are paid: the
 * calculation adds them back and settles them against the tax. */
export function withTaxes(
  statements: TaxStatements,
  taxes: readonly SphereAccount[],
): TaxStatements {
  if (!taxes.length) return statements;
  const paid = total(taxes);
  return {
    ...statements,
    income: [
      ...statements.income,
      { key: '14', sign: -1, amount: paid, accounts: shares(taxes) },
    ],
    equity: { net_income: statements.equity.net_income - paid },
  };
}

/** Nothing of a business was booked. */
export const NO_BUSINESS: TaxStatements = {
  income: [],
  totals: { revenue: 0 },
  equity: { net_income: 0 },
};

/** Cases this calculation is not built for. An answer that names one keeps the
 * closing open and says what to do instead. */
const REFUSED: ReadonlyArray<{
  key: string;
  value?: string;
  message: string;
}> = [
  {
    key: 'body_economic_purpose',
    message:
      'Ohne Eintrag im Vereinsregister gilt ein Verein mit wirtschaftlichem Hauptzweck als Personengesellschaft (BFH I R 27/23). Ändere die Unternehmensform oder kläre sie mit einer Steuerberatung.',
  },
  {
    key: 'body_exempt',
    message:
      'Für steuerbefreite Vereine und Stiftungen gelten andere Anlagen. Diese Erklärung musst du mit einer Steuerberatung oder dem Finanzamt klären.',
  },
  {
    key: 'body_special_fees',
    message:
      'Bei diesen Vereinen ist ein fester Teil der Beiträge steuerpflichtig (R 8.12, 8.13 KStR). Das wird noch nicht berechnet. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'body_abroad',
    message:
      'Mit Sitz, Leitung oder Einkünften im Ausland gelten andere Regeln. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'body_restructured',
    message:
      'Für Auflösung, Umwandlung und Zusammenschluss ist eine eigene Rechnung nötig. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'body_farming',
    message:
      'Land- und Forstwirtschaft wird für Vereine und Stiftungen noch nicht berechnet. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'body_holdings',
    message:
      'Beteiligungen und Organschaft werden noch nicht berechnet. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'capital_special',
    message:
      'Fonds, Verkäufe und Verluste aus Geldanlagen und Grundstücken werden noch nicht berechnet. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'body_related',
    message:
      'Solche Vorteile können Gewinnausschüttungen sein (§ 8 Abs. 3 KStG). Sie werden noch nicht berechnet. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'several_businesses',
    message:
      'Jeder Betrieb braucht eine eigene Anlage GK. Der geführte Abschluss kann nur einen. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'bookkeeping_duty',
    message:
      'Dann ist eine Bilanz nötig (§ 141 AO). Wähle sie in den Einstellungen.',
  },
  {
    key: 'rental_special',
    message:
      'Vermietung an die eigene Firma und Handel mit Grundstücken können gewerblich sein. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'fees_for_service',
    message:
      'Der Teil für die Leistung ist steuerpflichtig (R 8.11 Abs. 3 KStR). Buche ihn in den wirtschaftlichen Betrieb und beantworte die Frage danach mit Nein.',
  },
  {
    key: 'fees_vat',
    value: 'taxed',
    message:
      'Beiträge mit Umsatzsteuer ändern auch die Vorsteuer. Das kann der geführte Abschluss noch nicht. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'interest_net',
    message:
      'Buche die einbehaltene Steuer zusätzlich: Soll 7630 (Kapitalertragsteuer) und Soll 7633 (Soli) an Haben 7100. Beantworte die Frage danach mit Nein.',
  },
  {
    key: 'foundation_kind',
    value: 'spending',
    message:
      'Eine Verbrauchsstiftung muss ihr Vermögen nicht erhalten. Dafür gibt es hier noch keine Jahresrechnung. Wende dich an eine Steuerberatung.',
  },
  {
    key: 'beneficiaries_abroad',
    message:
      'Bei Empfängern im Ausland gelten andere Regeln für die Kapitalertragsteuer. Wende dich an eine Steuerberatung.',
  },
];

export const refusals = (
  answers: Answers,
  asked: ReadonlySet<string>,
): TaxMissing[] =>
  REFUSED.filter(
    (r) =>
      asked.has(r.key) &&
      (r.value
        ? textOf(answers, r.key) === r.value
        : yesNo(answers, r.key) === true),
  ).map((r) => ({ code: `unsupported:${r.key}`, message: r.message }));

/** § 43 Abs. 1 Satz 1 Nr. 7a, § 43a Abs. 1 Satz 1 Nr. 1 EStG, § 4 SolzG. */
export function beneficiaryTax(payments: number) {
  const tax = Math.round((payments * 25) / 100 / 100) * 100;
  return { tax, solidarity: Math.floor((tax * 55) / 1000 / 100) * 100 };
}
