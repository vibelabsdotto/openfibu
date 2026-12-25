import type { CompanyProfile } from '../legal-forms/legal-forms.service';
import type { TaxProperties } from '../legal-forms/profile';
import type { LegalForm } from '../legal-forms/types';
import { fromMinor } from '../money';
import { businessLimit } from '../nonprofit/rules';

/** Statutory limits that apply to a company. Pure functions, amounts in EUR. */

export type LimitLevel = 'ok' | 'near' | 'over';
/** From this share of a limit on it is worth a look. */
export const NEAR = 0.8;

export interface LimitItem {
  key: string;
  title: string;
  level: LimitLevel;
  measures: Array<{
    label: string;
    /** null: not recorded here. */
    current: number | null;
    limit: number;
    unit: 'EUR' | 'people';
  }>;
  message: string;
  basis: string;
}

export interface YearFigures {
  year: number;
  /** By receipts, § 19 Abs. 2 UStG. */
  cash_turnover: number;
  /** By invoices, from the income statement. */
  revenue: number;
  profit: number;
}

export interface LimitInput {
  profile: Pick<
    CompanyProfile,
    | 'activity'
    | 'profit_method'
    | 'vat_status'
    | 'vat_method'
    | 'charitable'
    | 'founded_on'
  >;
  form: LegalForm;
  tax: TaxProperties;
  current: YearFigures;
  previous: YearFigures;
  balance_total: number;
  /** Revenue of the fiscal year, for the size class. */
  fiscal_revenue: number;
  /** Gross receipts of the economic business, § 64 Abs. 3 AO. */
  economic_receipts: number | null;
}

const SMALL_BUSINESS = { previous: 25_000, current: 100_000 };
const CASH_VAT = 800_000;
const BOOKS = { turnover: 800_000, profit: 80_000 };
const economicLimit = (year: number) => fromMinor(businessLimit(year));
const E_INVOICE = 800_000;
/** §§ 267a Abs. 1, 267 Abs. 1 und 2 HGB. */
export const SIZE_LIMITS = [
  {
    key: 'micro',
    label: 'Kleinst',
    total: 450_000,
    revenue: 900_000,
    staff: 10,
  },
  {
    key: 'small',
    label: 'Klein',
    total: 7_500_000,
    revenue: 15_000_000,
    staff: 50,
  },
  {
    key: 'medium',
    label: 'Mittelgroß',
    total: 25_000_000,
    revenue: 50_000_000,
    staff: 250,
  },
] as const;

const levelOf = (current: number, limit: number): LimitLevel =>
  current > limit ? 'over' : current >= limit * NEAR ? 'near' : 'ok';
const worst = (...levels: LimitLevel[]): LimitLevel =>
  levels.includes('over') ? 'over' : levels.includes('near') ? 'near' : 'ok';
const eur = (n: number) => `${n.toLocaleString('de-DE')} €`;

/** Two of three marks must stay at or below the limit. The number of
 * employees is not recorded: with exactly one mark exceeded the class depends
 * on it. */
export function sizeClass(
  balanceTotal: number,
  revenue: number,
): { size: 'micro' | 'small' | 'medium' | 'large'; depends_on_staff: boolean } {
  for (const s of SIZE_LIMITS) {
    const exceeded =
      Number(balanceTotal > s.total) + Number(revenue > s.revenue);
    if (exceeded < 2) return { size: s.key, depends_on_staff: exceeded === 1 };
  }
  return { size: 'large', depends_on_staff: false };
}

export interface SmallBusinessState {
  year: number;
  founding_year: boolean;
  turnover: number;
  previous_turnover: number | null;
  /** Limit of the running year: 100,000, or 25,000 in the founding year. */
  current_limit: number;
  /** Limit that decides about the next year. */
  next_year_limit: number;
  level: LimitLevel;
  /** The exemption still applies this year. */
  applies: boolean;
  /** It would apply next year with the turnover so far. */
  applies_next_year: boolean;
  message: string;
  basis: string;
}

/** § 19 Abs. 1 UStG; founding year: Abschnitt 19.1 Abs. 3 UStAE (BMF letter
 * of 18 March 2025). */
export function smallBusinessState(
  current: Pick<YearFigures, 'year' | 'cash_turnover'>,
  previous: Pick<YearFigures, 'cash_turnover'>,
  foundedOn: string | null,
): SmallBusinessState {
  const founding = foundedOn?.startsWith(`${current.year}-`) === true;
  const turnover = current.cash_turnover;
  const before = founding ? null : previous.cash_turnover;
  const limit = founding ? SMALL_BUSINESS.previous : SMALL_BUSINESS.current;
  const previousOver = before !== null && before > SMALL_BUSINESS.previous;
  const applies = !previousOver && turnover <= limit;
  const next = turnover <= SMALL_BUSINESS.previous;
  let message: string;
  let level: LimitLevel;
  if (previousOver) {
    level = 'over';
    message = `Im Vorjahr waren es mehr als ${eur(SMALL_BUSINESS.previous)}. Dieses Jahr gilt die normale Umsatzsteuer.`;
  } else if (turnover > limit) {
    level = 'over';
    message = `Die Grenze von ${eur(limit)} ist überschritten. Ab dem Umsatz, der darüber ging, fällt Umsatzsteuer an.`;
  } else if (turnover > SMALL_BUSINESS.previous) {
    level = 'near';
    message = `Ab ${current.year + 1} gilt die normale Umsatzsteuer, weil es dieses Jahr mehr als ${eur(SMALL_BUSINESS.previous)} sind. Über ${eur(limit)} gilt sie sofort.`;
  } else {
    level = levelOf(turnover, SMALL_BUSINESS.previous);
    message = founding
      ? `Über ${eur(limit)} fällt sofort Umsatzsteuer an, schon auf den Umsatz, der die Grenze überschreitet.`
      : `Bleibt es bis Jahresende bei höchstens ${eur(SMALL_BUSINESS.previous)}, gilt die Regelung auch ${current.year + 1}.`;
  }
  return {
    year: current.year,
    founding_year: founding,
    turnover,
    previous_turnover: before,
    current_limit: limit,
    next_year_limit: SMALL_BUSINESS.previous,
    level,
    applies,
    applies_next_year: applies && next,
    message,
    basis: founding
      ? '§ 19 Abs. 1 UStG, Abschnitt 19.1 Abs. 3 UStAE'
      : '§ 19 Abs. 1 UStG',
  };
}

export function companyLimits(input: LimitInput): LimitItem[] {
  const { profile, form, tax, current, previous } = input;
  const items: LimitItem[] = [];

  if (form.vat && profile.vat_status === 'small_business') {
    const s = smallBusinessState(current, previous, profile.founded_on);
    items.push({
      key: 'small_business',
      title: 'Kleinunternehmer',
      level: s.level,
      measures: [
        {
          label: `Umsatz ${current.year}, Grenze für ${current.year + 1}`,
          current: s.turnover,
          limit: s.next_year_limit,
          unit: 'EUR',
        },
        ...(s.founding_year
          ? []
          : [
              {
                label: `Umsatz ${current.year}, Grenze sofort`,
                current: s.turnover,
                limit: s.current_limit,
                unit: 'EUR' as const,
              },
            ]),
      ],
      message: s.message,
      basis: s.basis,
    });
  }

  if (
    form.vat &&
    profile.vat_status === 'regular' &&
    profile.vat_method === 'ist' &&
    tax.cash_vat === 'turnover'
  ) {
    const level = worst(
      levelOf(current.cash_turnover, CASH_VAT),
      previous.cash_turnover > CASH_VAT ? 'over' : 'ok',
    );
    items.push({
      key: 'cash_vat',
      title: 'Umsatzsteuer erst bei Zahlungseingang',
      level,
      measures: [
        {
          label: `Umsatz ${current.year}`,
          current: current.cash_turnover,
          limit: CASH_VAT,
          unit: 'EUR',
        },
      ],
      message:
        previous.cash_turnover > CASH_VAT
          ? `Im Vorjahr waren es mehr als ${eur(CASH_VAT)}. Dieses Jahr zählt das Datum der Leistung, nicht die Zahlung.`
          : `Über ${eur(CASH_VAT)} zählt ab dem nächsten Jahr das Datum der Leistung, nicht die Zahlung.`,
      basis: '§ 20 Satz 1 Nr. 1 UStG',
    });
  }

  // The tax office has to ask first; free professions are left out.
  if (
    profile.profit_method !== 'balance' &&
    (profile.activity === 'commercial' || profile.activity === 'agriculture') &&
    !profile.charitable
  ) {
    const merchant = form.capital === 'owner' && form.register_required;
    const over =
      current.cash_turnover > BOOKS.turnover || current.profit > BOOKS.profit;
    items.push({
      key: merchant ? 'merchant_books' : 'tax_books',
      title: 'Bilanz statt Einnahmen und Ausgaben',
      level: worst(
        levelOf(current.cash_turnover, BOOKS.turnover),
        levelOf(current.profit, BOOKS.profit),
      ),
      measures: [
        {
          label: `Umsatz ${current.year}`,
          current: current.cash_turnover,
          limit: BOOKS.turnover,
          unit: 'EUR',
        },
        {
          label: `Gewinn ${current.year}`,
          current: current.profit,
          limit: BOOKS.profit,
          unit: 'EUR',
        },
      ],
      message: merchant
        ? 'Einnahmen und Ausgaben reichen nur, wenn beide Werte zwei Jahre hintereinander darunter bleiben.'
        : over
          ? 'Das Finanzamt kann zur Bilanz auffordern. Sie ist ab dem Jahr nach der Mitteilung Pflicht.'
          : 'Darüber kann das Finanzamt zur Bilanz auffordern.',
      basis: merchant ? '§ 241a HGB' : '§ 141 Abs. 1 AO',
    });
  }

  if (form.closing.size_classes) {
    const { size, depends_on_staff } = sizeClass(
      input.balance_total,
      input.fiscal_revenue,
    );
    const limits = SIZE_LIMITS.find((s) => s.key === size);
    items.push({
      key: 'size_class',
      title: `Größenklasse: ${limits?.label ?? 'Groß'}`,
      level: limits
        ? // One mark may exceed; the second one decides.
          [
            levelOf(input.balance_total, limits.total),
            levelOf(input.fiscal_revenue, limits.revenue),
          ].filter((l) => l !== 'ok').length === 2 || depends_on_staff
          ? 'near'
          : 'ok'
        : 'ok',
      measures: limits
        ? [
            {
              label: 'Bilanzsumme',
              current: input.balance_total,
              limit: limits.total,
              unit: 'EUR',
            },
            {
              label: 'Umsatz im Geschäftsjahr',
              current: input.fiscal_revenue,
              limit: limits.revenue,
              unit: 'EUR',
            },
            {
              label: 'Beschäftigte im Durchschnitt',
              current: null,
              limit: limits.staff,
              unit: 'people',
            },
          ]
        : [],
      message: depends_on_staff
        ? 'Ein Wert liegt darüber. Jetzt entscheidet die Zahl der Beschäftigten.'
        : 'Die Klasse ändert sich, wenn zwei von drei Werten an zwei Abschlusstagen hintereinander darüber liegen.',
      basis: '§§ 267, 267a HGB',
    });
  }

  if (
    form.vat &&
    profile.vat_status === 'regular' &&
    current.year >= 2026 &&
    current.year <= 2027
  ) {
    // § 27 Abs. 38 UStG: 2027 depends on the turnover of 2026.
    const base = current.year === 2026 ? current : previous;
    const over = base.cash_turnover > E_INVOICE;
    items.push({
      key: 'e_invoice',
      title: 'E-Rechnung an Unternehmen',
      level: levelOf(base.cash_turnover, E_INVOICE),
      measures: [
        {
          label: 'Umsatz 2026',
          current: base.cash_turnover,
          limit: E_INVOICE,
          unit: 'EUR',
        },
      ],
      message: over
        ? 'Ab 1. Januar 2027 brauchen Rechnungen an Unternehmen in Deutschland ein E-Format.'
        : 'Bis Ende 2027 sind Papier und PDF noch erlaubt. Ab 1. Januar 2028 ist das E-Format Pflicht.',
      basis: '§ 27 Abs. 38 UStG',
    });
  }

  if (profile.charitable)
    items.push({
      key: 'economic_business',
      title: 'Wirtschaftlicher Betrieb',
      level:
        input.economic_receipts === null
          ? 'ok'
          : levelOf(input.economic_receipts, economicLimit(current.year)),
      measures: [
        {
          label: `Einnahmen ${current.year}, mit Umsatzsteuer`,
          current: input.economic_receipts,
          limit: economicLimit(current.year),
          unit: 'EUR',
        },
      ],
      message:
        input.economic_receipts === null
          ? 'Noch keine Buchung ist diesem Bereich zugeordnet.'
          : `Über ${eur(economicLimit(current.year))} fallen Körperschaftsteuer und Gewerbesteuer auf den ganzen wirtschaftlichen Betrieb an.`,
      basis: '§ 64 Abs. 3 AO',
    });
  return items;
}
