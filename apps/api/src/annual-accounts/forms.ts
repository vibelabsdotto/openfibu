import { amountOf, detailKey, textOf, yesNo, type Answers } from './questions';
import { balanceLayout } from './statements';
import type { AccountShare, AnnualStatements } from './statements';
import {
  ADD_BACK_LABELS,
  type TaxMissing,
  type TaxResult,
  type TaxStatements,
} from './taxes';

/** Sheets to type into Mein ELSTER and into the register form: official line,
 * value and origin. Line numbers come from the research listed in
 * docs/CONTRACT.md; `evidence` says how well a line is documented. */
export const FORMS_VERSION = 'annual-forms-v1';

/** official: ELSTER help or official form; secondary: manual of a publisher,
 * compare the line in the form; unresolved: no line number documented. */
export type LineEvidence = 'official' | 'secondary' | 'unresolved';
export type LineUnit = 'euro' | 'full_euro' | 'text' | 'date' | 'percent';

export interface FormLine {
  line: string | null;
  /** Kennzahl of the VAT forms. */
  code: string | null;
  label: string;
  value: string | number | null;
  unit: LineUnit;
  /** missing: a fact is not known; empty: nothing to enter in this case. */
  status: 'ok' | 'missing' | 'empty';
  evidence: LineEvidence;
  source: string;
  note?: string;
  accounts?: AccountShare[];
}

export interface FormSheet {
  key: string;
  title: string;
  /** Part of the form, e.g. "Anlage GK". */
  part: string;
  needed: boolean;
  reason: string;
  lines: FormLine[];
}

export interface FormSet {
  key:
    | 'corporate_tax'
    | 'trade_tax'
    | 'vat'
    | 'register'
    // Companies without a balance sheet, see cash-forms.ts.
    | 'euer'
    | 'income_tax'
    | 'profit_assessment';
  title: string;
  /** Year of the form the line numbers belong to. */
  form_year: number | null;
  notes: string[];
  sheets: FormSheet[];
  issues: TaxMissing[];
}

export interface FormCompany {
  name: string;
  street: string;
  zip: string;
  city: string;
  registered_office: string;
  register_court: string;
  register_number: string;
  legal_form: string;
  tax_office: string;
  municipality: string;
}
export interface FormPartner {
  name: string;
  address: string;
  /** Nominal value of the shares, minor units. */
  contribution: number;
  share_percent: string;
  joined_on: string | null;
}
export interface FormPeriod {
  year: number;
  from: string;
  to: string;
  short: boolean;
  founding_year: boolean;
}

/** Year totals of the VAT calculation, minor units. */
export interface VatYear {
  basis_19: number;
  tax_19: number;
  basis_7: number;
  tax_7: number;
  eu_b2b_services: number;
  eu_services_basis: number;
  eu_services_tax: number;
  other_reverse_charge_basis: number;
  other_reverse_charge_tax: number;
  input_invoices: number;
  input_reverse_charge: number;
  /** Declared in the advance returns, with the special prepayment. */
  advance: number | null;
  /** Periods without a recorded advance return. */
  advance_missing: string[];
}

export interface FormInput {
  period: FormPeriod;
  company: FormCompany;
  partners: readonly FormPartner[];
  statements: AnnualStatements;
  taxes: TaxResult;
  answers: Answers;
}

const EUR = 10_000;
/** Open points of the tax calculation that only change the trade tax. */
const TRADE_TAX_ONLY = new Set([
  'allocation_unsupported',
  'electric_rent',
  'own_property_tax',
  'share_sale_trade_loss',
]);
const KST_FORM_YEAR = 2025;
const GEWST_FORM_YEAR = 2025;

const fullEuro = (value: number) => Math.trunc(value / EUR) * EUR || 0;

export interface LineOptions {
  evidence?: LineEvidence;
  unit?: LineUnit;
  code?: string;
  note?: string;
  accounts?: AccountShare[];
  /** Nothing to enter if the value is zero. */
  optional?: boolean;
}
export const row = (
  line: string | null,
  label: string,
  value: string | number | null,
  source: string,
  options: LineOptions = {},
): FormLine => {
  const { evidence, unit, code, note, accounts, optional } = options;
  const nothing = value === null || value === '';
  return {
    line,
    code: code ?? null,
    label,
    value: nothing ? null : value,
    unit: unit ?? (typeof value === 'number' ? 'euro' : 'text'),
    status: nothing
      ? optional
        ? 'empty'
        : 'missing'
      : optional && value === 0
        ? 'empty'
        : 'ok',
    evidence: evidence ?? (line === null ? 'unresolved' : 'secondary'),
    source,
    ...(note ? { note } : {}),
    ...(accounts?.length ? { accounts } : {}),
  };
};
/** Yes with its explanation, no, or not answered. */
export const answerRow = (
  line: string | null,
  label: string,
  key: string,
  answers: Answers,
  options: LineOptions = {},
): FormLine => {
  const value = yesNo(answers, key);
  const detail = textOf(answers, detailKey(key));
  return row(
    line,
    label,
    value === null ? null : value ? (detail ? `Ja: ${detail}` : null) : 'Nein',
    'Frage',
    options,
  );
};
const official: LineOptions = { evidence: 'official' };

export const yearNote = (
  form: string,
  formYear: number,
  year: number,
): string[] =>
  formYear === year
    ? []
    : [
        `Die Zeilen stammen aus dem Formular ${formYear}. Für ${year} sind sie noch nicht abgeglichen. Bitte die Bezeichnung im Formular ${form} vergleichen.`,
      ];

export const sheetIssues = (sheets: readonly FormSheet[]): TaxMissing[] =>
  sheets
    .filter((s) => s.needed)
    .flatMap((s) =>
      s.lines
        .filter((l) => l.status === 'missing')
        .map((l) => ({
          code: 'form_line_missing',
          message: `${s.part}${l.line ? `, Zeile ${l.line}` : ''}: ${l.label} fehlt.`,
        })),
    );

export const uniqueIssues = (issues: readonly TaxMissing[]) => [
  ...new Map(issues.map((i) => [`${i.code}|${i.message}`, i])).values(),
];

/** KSt 1 with its annexes. */
export function corporateTaxForm(input: FormInput): FormSet {
  const { period, company, statements, taxes, answers } = input;
  const c = taxes.corporate;
  const step = (key: string) => taxes.bridge.find((s) => s.key === key);
  const bridge = (
    line: string | null,
    key: string,
    options: LineOptions = {},
  ) => {
    const s = step(key);
    return row(line, s?.label ?? key, s?.amount ?? 0, 'Konten', {
      optional: true,
      ...options,
      accounts: s?.accounts,
    });
  };
  const distributed = statements.equity.appropriation.advance_dividend;
  const hidden = amountOf(answers, 'hidden_distributions');
  const lossBefore = period.founding_year
    ? 0
    : amountOf(answers, 'corporate_loss_carryforward');
  const lossLost = period.founding_year ? 0 : amountOf(answers, 'loss_lost');
  const carryback =
    c.loss_of_year === 0 || period.founding_year
      ? 0
      : amountOf(answers, 'corporate_loss_carryback');
  const contributionBefore = period.founding_year
    ? 0
    : amountOf(answers, 'contribution_account');
  const reserveAdded = answers.contributions_paid !== undefined;
  const contributions = amountOf(answers, 'contributions_paid') ?? 0;
  const wages = statements.income.find((l) => l.key === '6a')?.amount ?? 0;
  const donations = step('donations')?.amount ?? 0;
  const donationCarry = period.founding_year
    ? 0
    : amountOf(answers, 'corporate_donation_carryforward');
  const creditTax = amountOf(answers, 'creditable_capital_yields_tax');
  const creditSoli = amountOf(answers, 'creditable_capital_yields_solidarity');
  const withheld = step('capital_yields_tax')?.amount ?? 0;
  const contracts = yesNo(answers, 'shareholder_contracts');
  const changed = yesNo(answers, 'shareholders_changed');
  const lossSheet =
    c.loss_of_year > 0 || c.loss_used > 0 || (lossBefore ?? 1) > 0;
  const firstMillion = Math.min(c.loss_used, 1_000_000 * EUR);

  const sheets: FormSheet[] = [
    {
      key: 'kst1',
      title: 'Körperschaftsteuererklärung',
      part: 'KSt 1',
      needed: true,
      reason: 'Hauptvordruck',
      lines: [
        row('1', 'Bezeichnung der Körperschaft', company.name, 'Stammdaten'),
        row(
          '6–7',
          'Geschäftsleitung und Sitz',
          [
            [company.street, [company.zip, company.city].join(' ').trim()]
              .filter(Boolean)
              .join(', '),
            company.registered_office && `Sitz: ${company.registered_office}`,
          ]
            .filter(Boolean)
            .join('; '),
          'Stammdaten',
        ),
        answerRow('13', 'Ergänzende Angaben', 'tax_statement', answers),
        row(
          '14',
          'Wirtschaftsjahr',
          `${period.from} bis ${period.to}`,
          'Stammdaten',
          period.short
            ? {}
            : {
                note: 'Ob die Zeile beim Kalenderjahr nötig ist, ist ungeklärt.',
              },
        ),
        row(
          '14a',
          'Im Jahr neu gegründet',
          period.founding_year ? 'Ja' : 'Nein',
          'Stammdaten',
        ),
        answerRow(
          '21a',
          'Angaben zu Anteilseignern geändert',
          'shareholders_changed',
          answers,
        ),
        ...(input.partners.length
          ? input.partners.flatMap((p) => [
              row(
                'ab 22',
                'Anteilseigner: Name und Anschrift',
                p.address ? `${p.name}, ${p.address}` : null,
                'Stammdaten',
                p.address ? {} : { note: `Die Anschrift von ${p.name} fehlt.` },
              ),
              row(
                'ab 22',
                `Beteiligung von ${p.name}`,
                p.contribution,
                'Stammdaten',
                {
                  note: `${p.share_percent} % des Stammkapitals`,
                },
              ),
              row(
                '23b',
                `Besitzdauer von ${p.name}: ab`,
                p.joined_on,
                'Stammdaten',
                { unit: 'date', note: 'Das Feld „bis“ bleibt leer.' },
              ),
            ])
          : [row('ab 22', 'Anteilseigner', null, 'Stammdaten')]),
        answerRow(
          '26',
          'Abweichende Stimmrechte',
          'voting_rights_differ',
          answers,
        ),
        row(null, 'Rechtsform', company.legal_form, 'Stammdaten', {
          note: 'Die Zeile ist ungeklärt.',
        }),
      ],
    },
    {
      key: 'gk',
      title: 'Ermittlung der Einkünfte aus Gewerbebetrieb',
      part: 'Anlage GK',
      needed: true,
      reason: 'Immer',
      lines: [
        row(
          '11',
          'Jahresüberschuss/Jahresfehlbetrag',
          statements.equity.net_income,
          'GuV',
          { ...official, note: 'Vor Rücklage und Vortrag' },
        ),
        ...taxes.bridge
          .filter((s) => s.key.startsWith('adjustment_'))
          .map((s) =>
            row(null, s.label, s.amount, 'Überleitung', {
              note: 'Steht nach Zeile 13. Die genaue Zeile ist ungeklärt.',
            }),
          ),
        row('75', 'Verdeckte Gewinnausschüttungen', hidden, 'Frage', {
          optional: hidden !== null,
        }),
        bridge('81', 'corporate_tax', official),
        bridge('82', 'solidarity', official),
        bridge('83', 'capital_yields_tax'),
        bridge('84', 'trade_tax', official),
        bridge('88', 'tax_penalty', official),
        bridge('90', 'limited'),
        bridge(null, 'supervisory_board'),
        bridge('92', 'donations'),
        row('300', 'Endsumme', c.income, 'berechnet'),
      ],
    },
    {
      key: 'zve',
      title: 'Zu versteuerndes Einkommen',
      part: 'Anlage ZVE',
      needed: true,
      reason: 'Immer',
      lines: [
        row(
          '2',
          'Einkünfte aus Gewerbebetrieb',
          c.income,
          'Anlage GK Zeile 300',
        ),
        row('32', 'Summe der Einkünfte', c.income, 'berechnet', official),
        row(
          '34',
          'Abziehbare Spenden',
          c.deductible_donations,
          'Anlage Z Zeile 7',
          {
            optional: true,
          },
        ),
        row(
          '53',
          'Gesamtbetrag der Einkünfte',
          c.income_after_donations,
          'berechnet',
        ),
        row(
          '56',
          'Verlustvortrag',
          c.loss_used,
          'Anlage Verluste Zeile 25 und 27',
          {
            optional: true,
          },
        ),
        row('70', 'Zu versteuerndes Einkommen', c.taxable_income, 'berechnet'),
        row('71', `Körperschaftsteuer ${c.rate} %`, c.tax, 'berechnet'),
        row(null, 'Solidaritätszuschlag', taxes.solidarity.tax, 'berechnet', {
          note: 'Nur zur Kontrolle des Bescheids.',
        }),
      ],
    },
    {
      key: 'losses',
      title: 'Verluste',
      part: 'Anlage Verluste',
      needed: lossSheet,
      reason: lossSheet
        ? 'Es gibt einen Verlust oder einen Verlustvortrag.'
        : 'Kein Verlust und kein Verlustvortrag.',
      lines: [
        row('11', 'Verlustvortrag Ende Vorjahr', lossBefore, 'Bescheid'),
        row('15', 'Wegfallender Verlust', lossLost, 'Frage', {
          ...official,
          optional: lossLost !== null,
        }),
        row('19', 'Verlust des Jahres', c.loss_of_year, 'berechnet'),
        row('20', 'Rücktrag ins Vorjahr', carryback, 'Frage', official),
        row('25', 'Abzug bis 1 Mio. €', firstMillion, 'berechnet'),
        row(
          '27',
          'Abzug über 1 Mio. €',
          c.loss_used - firstMillion,
          'berechnet',
          {
            optional: true,
          },
        ),
        row(
          '28',
          'Verbleibender Verlustvortrag',
          c.loss_carryforward,
          'berechnet',
        ),
      ],
    },
    {
      key: 'wa',
      title: 'Weitere Angaben',
      part: 'Anlage WA',
      needed: withheld !== 0 || contracts !== false || changed !== false,
      reason:
        withheld !== 0 || contracts !== false || changed !== false
          ? 'Kapitalertragsteuer, Verträge mit Gesellschaftern oder geänderte Anteile.'
          : 'Nichts davon trifft zu.',
      lines: [
        ...(withheld !== 0
          ? [
              row(
                '2',
                'Kapitalertragsteuer',
                creditTax,
                'Steuerbescheinigung',
                {
                  ...official,
                  note: 'Mit Cent',
                },
              ),
              row(
                '3',
                'Solidaritätszuschlag darauf',
                creditSoli,
                'Steuerbescheinigung',
                {
                  note: 'Mit Cent',
                },
              ),
            ]
          : []),
        answerRow('11–11g', 'Anteilserwerb', 'shareholders_changed', answers),
        answerRow(
          '15',
          'Verträge mit Gesellschaftern oder nahestehenden Personen',
          'shareholder_contracts',
          answers,
          official,
        ),
      ],
    },
    {
      key: 'z',
      title: 'Spenden',
      part: 'Anlage Z',
      needed: donations !== 0 || (donationCarry ?? 1) > 0,
      reason:
        donations !== 0 || (donationCarry ?? 1) > 0
          ? 'Es gibt Spenden oder einen Spendenvortrag.'
          : 'Keine Spenden.',
      lines: [
        row('1', 'Vortrag aus dem Vorjahr', donationCarry, 'Bescheid'),
        row(
          '5',
          'Spenden laut Bestätigung',
          donations === 0 ? 0 : amountOf(answers, 'confirmed_donations'),
          'Bestätigungen',
          official,
        ),
        row('7', 'Abziehbar', c.deductible_donations, 'berechnet', official),
        row(
          '8',
          'Vortrag ins nächste Jahr',
          c.donation_carryforward,
          'berechnet',
        ),
        row('10', 'Umsätze', statements.totals.revenue, 'GuV', official),
        row('10', 'Löhne und Gehälter', wages, 'GuV', official),
      ],
    },
    {
      key: 'kst1f',
      title: 'Steuerliches Einlagekonto',
      part: 'KSt 1 F',
      needed: true,
      reason: 'Immer, auch bei Bestand null.',
      lines: [
        ...(period.founding_year
          ? [
              row(
                '1',
                'Eintritt in die Steuerpflicht',
                period.from,
                'Stammdaten',
                {
                  unit: 'date',
                },
              ),
            ]
          : []),
        row(
          '7',
          'Leistungen an Gesellschafter',
          distributed + (hidden ?? 0),
          'Konten',
          { optional: true },
        ),
        period.founding_year
          ? row(
              '40, 41',
              'Anfangsbestände bei Neugründung',
              0,
              'Gründung',
              official,
            )
          : row(
              '42, 43',
              'Bestand Ende Vorjahr',
              contributionBefore,
              'Bescheid',
            ),
        row(
          '95',
          'Sonstige Einlagen',
          reserveAdded ? contributions : 0,
          'Kapitalrücklage',
          {
            ...official,
            optional: true,
            note: 'Nur was geflossen ist. Das Stammkapital gehört nicht dazu.',
          },
        ),
        row(
          '152',
          'Schlussbestand',
          contributionBefore === null
            ? null
            : contributionBefore + contributions,
          'berechnet',
        ),
      ],
    },
  ];

  const extra: TaxMissing[] = [];
  if (distributed + (hidden ?? 0) !== 0)
    extra.push({
      code: 'distribution_unsupported',
      message:
        'Bei Ausschüttungen fehlen die Zeilen 17–20 und die Verwendung des Einlagekontos. Das wird noch nicht berechnet.',
    });
  return {
    key: 'corporate_tax',
    title: `Körperschaftsteuer ${period.year}`,
    form_year: KST_FORM_YEAR,
    notes: yearNote('KSt 1', KST_FORM_YEAR, period.year),
    sheets,
    issues: uniqueIssues([
      ...taxes.missing.filter(
        (m) => !m.code.startsWith('trade_') && !TRADE_TAX_ONLY.has(m.code),
      ),
      ...extra,
      ...sheetIssues(sheets),
    ]),
  };
}

/** GewSt 1 A. */
export function tradeTaxForm(
  input: Omit<FormInput, 'statements' | 'partners' | 'company'> & {
    statements: TaxStatements;
    company: Pick<
      FormCompany,
      'name' | 'zip' | 'city' | 'municipality' | 'legal_form'
    >;
    /** Without a balance sheet: where the profit comes from. */
    profit_source?: string;
  },
): FormSet {
  const { period, company, statements, taxes, answers } = input;
  const t = taxes.trade;
  const wages = statements.income.find((l) => l.key === '6a')?.amount ?? 0;
  const donations = taxes.bridge.find((s) => s.key === 'donations');
  const lines: Array<
    [string, TaxResult['trade']['add_backs'][number]['kind']]
  > = [
    ['50', 'interest'],
    ['51', 'annuity'],
    ['52', 'silent_partner'],
    ['53', 'movable_rent'],
    ['54', 'electric_rent'],
    ['55', 'immovable_rent'],
    ['56', 'licence'],
  ];
  const lossBefore = period.founding_year
    ? 0
    : amountOf(answers, 'trade_loss_carryforward');
  const sheets: FormSheet[] = [
    {
      key: 'gewst1a',
      title: 'Gewerbesteuererklärung',
      part: 'GewSt 1 A',
      needed: true,
      reason: 'Hauptvordruck',
      lines: [
        row('1–20', 'Name', company.name, 'Stammdaten'),
        row(
          '1–20',
          'Gegenstand des Unternehmens',
          textOf(answers, 'business'),
          'Frage',
        ),
        row('1–20', 'W-IdNr.', textOf(answers, 'economic_id'), 'Frage', {
          optional: true,
        }),
        row('1–20', 'Rechtsform', company.legal_form, 'Stammdaten'),
        answerRow('21', 'Ergänzende Angaben', 'tax_statement', answers),
        answerRow(
          '22–25',
          'Grenzüberschreitende Steuergestaltung',
          'cross_border_arrangement',
          answers,
        ),
        answerRow(
          '26–30',
          'Mehrere Gemeinden oder Umzug',
          'relocation',
          answers,
        ),
        row(
          '31–33',
          'Gemeinde',
          [company.zip, company.municipality || company.city].join(' ').trim(),
          'Stammdaten',
          {
            note: 'Die Hebenummer steht auf Schreiben der Gemeinde.',
          },
        ),
        ...(period.short
          ? [
              row(
                null,
                'Rumpfjahr',
                `${period.from} bis ${period.to}`,
                'Stammdaten',
                {
                  note: 'Zeile 34–38. Die genaue Zeile ist ungeklärt.',
                },
              ),
            ]
          : []),
        input.profit_source === undefined
          ? row('39', 'Gewinn', t.income, 'Anlage ZVE Zeile 32', {
              note: 'Nicht der Jahresüberschuss',
            })
          : row('39', 'Gewinn', t.income, input.profit_source),
        ...lines.map(([line, kind]) => {
          const add = t.add_backs.find((a) => a.kind === kind);
          return row(line, ADD_BACK_LABELS[kind], add?.amount ?? 0, 'Konten', {
            optional: true,
            accounts: add?.accounts,
            ...(kind === 'licence'
              ? {
                  note: 'Ob Cloud-Kosten dazugehören, hängt vom Vertrag ab und ist ungeklärt.',
                }
              : {}),
          });
        }),
        row(
          '87',
          'Grundsteuer für eigene Grundstücke',
          t.property_deduction,
          'Konten',
          { optional: true },
        ),
        row('92a–92d', 'Spenden', donations?.amount ?? 0, 'Konten', {
          optional: true,
          accounts: donations?.accounts,
          note: 'Einzeln mit Empfänger eintragen.',
        }),
        ...(donations && donations.amount !== 0
          ? [
              row(
                '94',
                'Umsätze und Löhne für die Spendengrenze',
                statements.totals.revenue + wages,
                'GuV',
              ),
            ]
          : []),
        ...(input.profit_source === undefined
          ? [
              answerRow(
                '123–126',
                'Anteile verkauft',
                'shareholders_changed',
                answers,
              ),
            ]
          : []),
        row('129–142a', 'Gewerbeverlust Ende Vorjahr', lossBefore, 'Bescheid', {
          note: 'Nur zur Kontrolle',
          optional: lossBefore !== null,
        }),
      ],
    },
    {
      key: 'gewst_check',
      title: 'Kontrolle des Bescheids',
      part: 'Kontrolle',
      needed: true,
      reason: 'Nichts davon eintragen. Das Finanzamt rechnet selbst.',
      lines: [
        row(null, 'Hinzurechnung nach Freibetrag', t.add_back, 'berechnet', {
          optional: true,
        }),
        row(null, 'Verlustabzug', t.loss_used, 'berechnet', { optional: true }),
        row(
          null,
          'Gewerbeertrag, auf 100 € abgerundet',
          t.taxable_income,
          'berechnet',
        ),
        row(null, 'Messbetrag', t.base_amount, 'berechnet'),
        row(null, 'Hebesatz', t.rate, 'Stammdaten', { unit: 'percent' }),
        row(null, 'Gewerbesteuer', t.tax, 'berechnet'),
        row(
          null,
          'Verlustvortrag Ende des Jahres',
          t.loss_carryforward,
          'berechnet',
        ),
      ],
    },
  ];
  const extra: TaxMissing[] =
    yesNo(answers, 'relocation') === true
      ? [
          {
            code: 'allocation_unsupported',
            message:
              'Mehrere Gemeinden brauchen die Zerlegung (GewSt 1 D). Sie wird noch nicht berechnet.',
          },
        ]
      : [];
  return {
    key: 'trade_tax',
    title: `Gewerbesteuer ${period.year}`,
    form_year: GEWST_FORM_YEAR,
    notes: [
      ...yearNote('GewSt 1 A', GEWST_FORM_YEAR, period.year),
      'Zeile 50 bis 57 mit dem vollen Betrag eintragen. Quoten und Freibetrag rechnet das Finanzamt.',
    ],
    sheets,
    issues: uniqueIssues([
      ...taxes.missing.filter((m) => !m.code.startsWith('corporate_')),
      ...extra,
      ...sheetIssues(sheets),
    ]),
  };
}

/** Lines of the official forms USt 2 A per code. The codes did not change. */
const VAT_LINES: Record<string, { 2025: string; 2026: string }> = {
  duration: { 2025: '17–18', 2026: '19–20' },
  '133': { 2025: '19', 2026: '21' },
  '177': { 2025: '22', 2026: '24' },
  '275': { 2025: '25', 2026: '27' },
  '846': { 2025: '65', 2026: '71' },
  '877': { 2025: '67', 2026: '73' },
  '721': { 2025: '74', 2026: '80' },
  '320': { 2025: '79', 2026: '85' },
  '467': { 2025: '83', 2026: '89' },
  '816': { 2025: '118', 2026: '124' },
  advance: { 2025: '119', 2026: '125' },
  '820': { 2025: '120', 2026: '126' },
};
const VAT_FORM_YEARS = [2025, 2026] as const;

export interface VatFormInput {
  period: FormPeriod;
  method: 'soll' | 'ist';
  status: 'regular' | 'small_business' | 'exempt';
  /** null: the calculation does not cover this year. */
  vat: VatYear | null;
  issues: readonly TaxMissing[];
}

/** USt 2 A. The tax on full euros follows the form, not the ledger. */
export function vatForm(input: VatFormInput): FormSet {
  const { period, vat } = input;
  const formYear =
    VAT_FORM_YEARS.find((y) => y === period.year) ??
    (period.year > 2026 ? 2026 : 2025);
  const base = {
    key: 'vat' as const,
    title: `Umsatzsteuer ${period.year}`,
    form_year: formYear,
    notes: yearNote('USt 2 A', formYear, period.year),
  };
  const sheet = {
    key: 'ust2a',
    title: 'Umsatzsteuererklärung',
    part: 'USt 2 A',
  };
  if (input.status !== 'regular')
    return {
      ...base,
      sheets: [
        {
          ...sheet,
          needed: false,
          reason:
            input.status === 'small_business'
              ? 'Kleinunternehmer geben sie nur ab, wenn das Finanzamt sie verlangt (§ 19 Abs. 1 UStG).'
              : 'Es wird keine Umsatzsteuer geführt.',
          lines: [],
        },
      ],
      issues: [],
    };
  if (!vat)
    return {
      ...base,
      sheets: [
        { ...sheet, needed: true, reason: 'Regelbesteuerung', lines: [] },
      ],
      issues: uniqueIssues(input.issues),
    };
  const line = (
    key: string,
    label: string,
    value: number | string | null,
    options: LineOptions = {},
  ) =>
    row(VAT_LINES[key][formYear], label, value, 'Umsatzsteuer-Berechnung', {
      ...official,
      ...(/^\d/.test(key) ? { code: key } : {}),
      ...options,
    });
  const basis = (value: number): [number, LineOptions] => [
    fullEuro(value),
    { unit: 'full_euro', optional: true },
  ];
  const cents = (value: number) => Math.round(value / 100) * 100;
  const tax19 = cents((fullEuro(vat.basis_19) * 19) / 100);
  const tax7 = cents((fullEuro(vat.basis_7) * 7) / 100);
  const due =
    tax19 +
    tax7 +
    vat.eu_services_tax +
    vat.other_reverse_charge_tax -
    vat.input_invoices -
    vat.input_reverse_charge;
  const lines: FormLine[] = [
    ...(period.founding_year
      ? [
          line(
            'duration',
            'Dauer der Unternehmereigenschaft',
            `${period.from} bis ${period.to}`,
          ),
        ]
      : []),
    line(
      '133',
      'Art der Besteuerung',
      input.method === 'soll'
        ? '1 (vereinbarte Entgelte)'
        : '2 (vereinnahmte Entgelte)',
    ),
    line('177', 'Umsätze zu 19 %', ...basis(vat.basis_19)),
    line('177', 'Steuer darauf', tax19, {
      optional: true,
      note: 'Rechnet das Formular',
    }),
    line('275', 'Umsätze zu 7 %', ...basis(vat.basis_7)),
    line('275', 'Steuer darauf', tax7, {
      optional: true,
      note: 'Rechnet das Formular',
    }),
    line(
      '846',
      'Leistungen von Unternehmern aus der EU (§ 13b Abs. 1 UStG)',
      ...basis(vat.eu_services_basis),
    ),
    line('846', 'Steuer darauf', vat.eu_services_tax, {
      optional: true,
      code: '847',
    }),
    line(
      '877',
      'Andere Leistungen nach § 13b UStG',
      ...basis(vat.other_reverse_charge_basis),
    ),
    line('877', 'Steuer darauf', vat.other_reverse_charge_tax, {
      optional: true,
      code: '878',
    }),
    line(
      '721',
      'Nicht steuerbare Leistungen an Unternehmer in der EU',
      ...basis(vat.eu_b2b_services),
    ),
    line('320', 'Vorsteuer aus Rechnungen', vat.input_invoices, {
      optional: true,
    }),
    line('467', 'Vorsteuer aus § 13b UStG', vat.input_reverse_charge, {
      optional: true,
    }),
    line('816', 'Verbleibende Umsatzsteuer', due),
    line('advance', 'Vorauszahlungssoll', vat.advance, {
      note: vat.advance_missing.length
        ? `Voranmeldung fehlt für ${vat.advance_missing.join(', ')}.`
        : 'Summe der Voranmeldungen, auch wenn noch nicht bezahlt',
    }),
    line(
      '820',
      due - (vat.advance ?? 0) < 0 ? 'Erstattung' : 'Abschlusszahlung',
      vat.advance === null ? null : due - vat.advance,
    ),
  ];
  const sheets: FormSheet[] = [
    { ...sheet, needed: true, reason: 'Regelbesteuerung', lines },
  ];
  return {
    ...base,
    notes: [
      ...base.notes,
      'Beträge der Umsätze in vollen Euro, Steuer mit Cent, Negatives mit Minus.',
    ],
    sheets,
    issues: uniqueIssues([...input.issues, ...sheetIssues(sheets)]),
  };
}

/** Values for the deposit of the balance sheet, § 326 Abs. 2 HGB. */
export function registerForm(input: {
  period: FormPeriod;
  company: FormCompany;
  statements: AnnualStatements;
  previous: AnnualStatements | null;
  notes: readonly string[];
  size_class: 'micro' | 'small' | 'medium' | 'large' | null;
  adopted_on: string | null;
  signed_on: string | null;
  signatories: readonly string[];
}): FormSet {
  const { company, statements, period } = input;
  const before = input.previous
    ? new Map(
        [
          ...balanceLayout(input.previous.assets, 'micro'),
          ...balanceLayout(input.previous.liabilities, 'micro'),
        ].map((l) => [l.key, l.amount]),
      )
    : null;
  const micro = input.size_class === 'micro';
  const field = (
    label: string,
    value: string | number | null,
    source: string,
  ) => row(null, label, value, source, official);
  const side = (
    lines: AnnualStatements['assets'],
    total: number,
    name: string,
  ) => [
    ...balanceLayout(lines, 'micro')
      .filter((l) => l.amount !== 0 || (before?.get(l.key) ?? 0) !== 0)
      .flatMap((l) => {
        const previous = before?.get(l.key);
        return [
          row(null, `${l.number} ${l.label}`.trim(), l.amount, 'Bilanz', {
            ...official,
            ...(previous === undefined
              ? {}
              : {
                  note: `Vorjahr: ${(previous / EUR).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                }),
          }),
          ...l.memos.map((m) =>
            row(null, m.label, m.amount, 'Bilanz', official),
          ),
        ];
      }),
    row(null, `Summe ${name}`, total, 'Bilanz', official),
  ];
  const sheets: FormSheet[] = [
    {
      key: 'register',
      title: 'Hinterlegung der Bilanz',
      part: 'Unternehmensregister',
      needed: true,
      reason: 'Jede Kapitalgesellschaft legt ihre Bilanz offen (§ 325 HGB).',
      lines: [
        row(null, 'Art', 'Hinterlegung', '§ 326 Abs. 2 HGB', {
          ...official,
          note: 'Nach einer Veröffentlichung ist kein Wechsel mehr möglich.',
        }),
        field('Firma', company.name, 'Stammdaten'),
        field('Sitz', company.registered_office, 'Stammdaten'),
        field('Registergericht', company.register_court, 'Stammdaten'),
        field('Registernummer', company.register_number, 'Stammdaten'),
        field('Geschäftsjahr', `${period.from} bis ${period.to}`, 'Stammdaten'),
        ...side(statements.assets, statements.totals.assets, 'Aktiva'),
        ...side(
          statements.liabilities,
          statements.totals.liabilities,
          'Passiva',
        ),
        ...input.notes.map((n) =>
          row(null, 'Angabe unter der Bilanz', n, 'Fragen', official),
        ),
        field('Festgestellt am', input.adopted_on, 'Beschluss'),
        field('Unterschrieben am', input.signed_on, 'Abschluss'),
        field('Unterschrieben von', input.signatories.join(', '), 'Stammdaten'),
        field(
          'Kleinstgesellschaft: zwei von drei Größenmerkmalen nicht überschritten',
          input.size_class === null ? null : micro ? 'Ja' : 'Nein',
          'Größenklasse',
        ),
      ],
    },
  ];
  return {
    key: 'register',
    title: `Unternehmensregister ${period.year}`,
    form_year: null,
    notes: [
      'Nur die Bilanz mit den Angaben darunter. Keine Gewinn- und Verlustrechnung.',
    ],
    sheets,
    issues: uniqueIssues([
      ...(input.size_class !== null && !micro
        ? [
            {
              code: 'deposit_not_allowed',
              message:
                'Hinterlegen darf nur eine Kleinstgesellschaft. Die Offenlegung größerer Gesellschaften wird noch nicht erstellt.',
            },
          ]
        : []),
      ...sheetIssues(sheets),
    ]),
  };
}
