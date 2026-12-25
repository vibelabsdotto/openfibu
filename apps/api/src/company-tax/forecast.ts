import type { AnnualStatements } from '../annual-accounts/statements';
import {
  corporateTaxes,
  minimumTradeTaxRate,
  type TaxMissing,
  type TaxResult,
  type TaxStatements,
  type TaxStep,
} from '../annual-accounts/taxes';
import type {
  CompanyPartner,
  CompanyProfile,
} from '../legal-forms/legal-forms.service';
import type { TaxProperties } from '../legal-forms/profile';
import type { LegalForm } from '../legal-forms/types';
import { CENT, splitByWeights } from '../appropriations/split';
import { toMinor } from '../money';
import { businessLimit } from '../nonprofit/rules';

/** Tax forecast of a running year. The calculation itself is the one of the
 * annual tax returns; this only chooses what applies and fills assumptions.
 * Amounts in minor units. */

export interface ForecastInput {
  year: number;
  founding_year: boolean;
  /** Drafts that are not in the statements, for example without a tax case. */
  unclear_drafts: number;
  profile: Pick<
    CompanyProfile,
    'activity' | 'charitable' | 'trade_tax_rate' | 'profit_method'
  >;
  form: LegalForm;
  tax: TaxProperties;
  statements: AnnualStatements;
  /** Expected result of the whole year before income-related taxes. */
  expected_profit: number | null;
  corporate_loss_carryforward: number | null;
  trade_loss_carryforward: number | null;
  /** Rents and interest that count for trade tax, on top of the accounts. */
  not_deductible: number;
  /** An association or foundation that is not charitable with sorted bookings:
   * only its business and the other kinds of income count, as in the closing. */
  separate?: {
    business: boolean;
    statements: TaxStatements;
    other_income: readonly TaxStep[];
    depreciation: number;
    creditable_tax: number | null;
    creditable_solidarity: number | null;
    missing: TaxMissing[];
    assumptions: string[];
  } | null;
  partners: ReadonlyArray<
    Pick<
      CompanyPartner,
      | 'id'
      | 'name'
      | 'role'
      | 'share_parts'
      | 'contribution'
      | 'loss_participation'
    >
  >;
}

export interface PartnerShare {
  id: string;
  name: string;
  amount: number;
}

export interface Forecast {
  year: number;
  /** Result before income-related taxes. */
  profit: number;
  corporate_tax: number | null;
  solidarity: number | null;
  trade_tax: number | null;
  /** Taxes of the year that are already booked. */
  booked: number;
  /** Taxes of the year less what is booked; null: a figure is missing. */
  set_aside: number | null;
  detail: TaxResult | null;
  partners: PartnerShare[];
  missing: TaxMissing[];
  assumptions: string[];
  /** Why no tax is computed. */
  reason: string | null;
}

/** The same weights as for the use of the result (appropriations). */
export const partnerWeights = (
  list: ReadonlyArray<
    Pick<ForecastInput['partners'][number], 'share_parts' | 'contribution'>
  >,
): number[] =>
  list.every((p) => p.share_parts !== null) &&
  list.some((p) => p.share_parts! > 0)
    ? list.map((p) => p.share_parts!)
    : list.some((p) => p.contribution > 0)
      ? list.map((p) => toMinor(p.contribution))
      : list.map(() => 1);

/** Partners on the last day of the year. */
export const partnersOn = <
  T extends { joined_on: string | null; left_on: string | null },
>(
  partners: readonly T[],
  day: string,
): T[] =>
  partners.filter(
    (p) =>
      (!p.left_on || p.left_on >= day) && (!p.joined_on || p.joined_on <= day),
  );

/** § 709 Abs. 3 BGB: agreed shares, then contributions, then equal parts. */
export function partnerShares(
  profit: number,
  partners: ForecastInput['partners'],
): PartnerShare[] {
  let list = partners.filter((p) =>
    ['owner', 'general_partner', 'limited_partner'].includes(p.role),
  );
  if (profit < 0) list = list.filter((p) => p.loss_participation);
  if (list.length === 0) return [];
  const weights = partnerWeights(list);
  const total = Math.round(profit / CENT) * CENT || 0;
  const parts = splitByWeights(total, weights);
  return list.map((p, i) => ({
    id: p.id,
    name: p.name,
    amount: parts[i].amount,
  }));
}

const TAX_STEPS = [
  'corporate_tax',
  'solidarity',
  'capital_yields_tax',
  'trade_tax',
];

export function taxForecast(input: ForecastInput): Forecast {
  const { profile, form, tax, separate } = input;
  const statements: TaxStatements = separate?.statements ?? input.statements;
  const base: Forecast = {
    year: input.year,
    profit: statements.equity.net_income,
    corporate_tax: null,
    solidarity: null,
    trade_tax: null,
    booked: 0,
    set_aside: null,
    detail: null,
    partners: [],
    missing: [],
    assumptions: [],
    reason: null,
  };
  if (tax.income_tax === 'none')
    return { ...base, reason: 'Diese Form zahlt keine Steuern auf Gewinne.' };
  if (profile.charitable)
    return {
      ...base,
      reason: `Gemeinnützige zahlen nur für einen wirtschaftlichen Betrieb über ${(businessLimit(input.year) / 10_000).toLocaleString('de-DE')} € Einnahmen (§ 64 Abs. 3 AO).`,
    };
  const corporate = tax.income_tax === 'corporate';
  const noBusiness =
    !!separate && !separate.business && input.expected_profit === null;
  const trade = tax.trade_tax !== 'no' && !noBusiness;
  const rate =
    profile.trade_tax_rate === null
      ? null
      : Math.max(profile.trade_tax_rate, minimumTradeTaxRate(input.year));

  // § 15 Abs. 1 Satz 1 Nr. 2 EStG: what the partners get for their work is
  // part of the trade income. As in the closing.
  const remuneration =
    tax.income_tax === 'partners'
      ? statements.income
          .flatMap((line) =>
            line.accounts
              .filter((a) => a.number === '6028')
              .map((a) => -line.sign * a.amount),
          )
          .reduce((a, b) => a + b, 0) || 0
      : 0;

  const run = (extra: number) =>
    corporateTaxes({
      year: input.year,
      founding_year: input.founding_year,
      statements,
      trade_tax_rate: noBusiness ? 0 : rate,
      other_income: separate?.other_income,
      corporate_tax_allowance: toMinor(tax.corporate_tax_allowance),
      trade_tax_allowance: toMinor(tax.trade_tax_allowance),
      corporate_loss_carryforward: corporate
        ? input.corporate_loss_carryforward
        : 0,
      trade_loss_carryforward: noBusiness ? 0 : input.trade_loss_carryforward,
      corporate_loss_carryback: 0,
      hidden_distributions: 0,
      balance_adjustments: [
        {
          label: 'Erwartet bis Jahresende und nicht abziehbar',
          amount: extra + input.not_deductible,
        },
        ...(remuneration
          ? [
              {
                label:
                  'Vergütungen an Mitunternehmer (§ 15 Abs. 1 Satz 1 Nr. 2 EStG)',
                amount: remuneration,
              },
            ]
          : []),
        ...(separate?.depreciation
          ? [
              {
                label: 'Abschreibung des Betriebs',
                amount: -separate.depreciation,
              },
            ]
          : []),
      ],
      confirmed_donations: 0,
      corporate_donation_carryforward: 0,
      trade_donation_carryforward: 0,
      creditable_capital_yields_tax: separate?.creditable_tax ?? null,
      creditable_capital_yields_solidarity:
        separate?.creditable_solidarity ?? null,
      ambiguous_accounts: {},
      electric_rent: null,
      own_property_tax: null,
    });
  // The taxes themselves do not reduce the income: add booked ones back.
  const first = run(0);
  const bookedTaxes = first.bridge
    .filter((s) => TAX_STEPS.includes(s.key))
    .reduce((a, s) => a + s.amount, 0);
  const soFar =
    statements.equity.net_income + bookedTaxes - (separate?.depreciation ?? 0);
  const profit = input.expected_profit ?? soFar;
  const result = profit === soFar ? first : run(profit - soFar);

  const partners =
    tax.income_tax === 'partners' ? partnerShares(profit, input.partners) : [];
  if (!corporate && !trade)
    return {
      ...base,
      profit,
      partners,
      reason: 'Keine Gewerbesteuer für diese Tätigkeit (§ 2 Abs. 1 GewStG).',
    };

  const assumptions = [
    ...(input.expected_profit === null
      ? [
          'Gerechnet mit dem Ergebnis, das bis jetzt gebucht ist.',
          ...(input.unclear_drafts > 0
            ? [
                input.unclear_drafts === 1
                  ? 'Eine Buchung mit offenen Angaben fehlt darin noch.'
                  : `${input.unclear_drafts} Buchungen mit offenen Angaben fehlen darin noch.`,
              ]
            : []),
        ]
      : []),
    ...(profile.profit_method === 'balance' || separate
      ? []
      : [
          'Offene Rechnungen zählen schon mit, auch wenn sie noch nicht bezahlt sind.',
        ]),
    'Spenden sind nicht abgezogen.',
  ];
  if (profile.trade_tax_rate !== null && profile.trade_tax_rate !== rate)
    assumptions.push(
      `Der Hebesatz beträgt mindestens ${minimumTradeTaxRate(input.year)} Prozent (§ 16 Abs. 4 GewStG).`,
    );
  if (
    trade &&
    tax.income_tax === 'partners' &&
    form.no_natural_full_partner &&
    profile.activity !== 'commercial'
  )
    assumptions.push(
      'Gerechnet als gewerblich geprägte Gesellschaft (§ 15 Abs. 3 Nr. 2 EStG). Das gilt nicht, wenn ein Kommanditist die Geschäfte führt.',
    );
  if (remuneration)
    assumptions.push(
      'Vergütungen an Mitunternehmer zählen bei der Gewerbesteuer mit. In den Gewinnanteilen sind sie nicht enthalten.',
    );
  if (separate) assumptions.push(...separate.assumptions);
  else if (tax.trade_tax === 'economic_only')
    assumptions.push(
      'Das ganze Ergebnis zählt hier als wirtschaftlicher Betrieb.',
      ...(form.separate_income && profile.profit_method !== 'balance'
        ? [
            'Ordne deine Buchungen den Bereichen zu. Dann bleiben Beiträge außen vor.',
          ]
        : []),
    );
  if (form.capital === 'share_capital_with_partners')
    assumptions.push(
      'Der Gewinnanteil der persönlich haftenden Gesellschafter ist nicht abgezogen (§ 9 Abs. 1 Nr. 1 KStG).',
    );
  // Notices for the corporate tax mean nothing where only trade tax applies.
  const missing = [
    ...(separate?.missing ?? []),
    ...result.missing.filter(
      (m) =>
        (corporate || !m.code.startsWith('corporate_')) &&
        (!noBusiness || !m.code.startsWith('trade_')),
    ),
  ];
  const book = [
    ...(corporate ? [result.to_book.corporate, result.to_book.solidarity] : []),
    result.to_book.trade,
  ];
  return {
    ...base,
    // With several kinds of income their sum, not only the business.
    profit:
      profit + (separate?.other_income ?? []).reduce((a, s) => a + s.amount, 0),
    corporate_tax: corporate ? result.corporate.tax : null,
    solidarity: corporate ? result.solidarity.tax : null,
    trade_tax: noBusiness ? null : result.trade.tax,
    booked: bookedTaxes,
    set_aside: book.some((v) => v === null)
      ? null
      : Math.max(
          0,
          book.reduce<number>((a, b) => a + (b ?? 0), 0),
        ),
    detail: result,
    partners,
    missing,
    assumptions,
  };
}
