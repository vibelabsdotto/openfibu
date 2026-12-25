import type { Activity, IncomeTaxKind } from '../legal-forms/types';
import {
  ASSET_FIELDS,
  ASSET_GROUPS,
  ASSET_LINES,
  type AssetRegister,
  type CashProfit,
  type PartnerResult,
} from './cash-profit';
import type { CharityFacts } from './cash-closing';
import {
  answerRow,
  row,
  sheetIssues,
  uniqueIssues,
  yearNote,
  type FormCompany,
  type FormLine,
  type FormPeriod,
  type FormSet,
  type FormSheet,
  type LineOptions,
} from './forms';
import {
  amountOf,
  detailKey,
  partnerQuestionKey,
  textOf,
  yesNo,
  type Answers,
} from './questions';
import type { TaxMissing, TaxResult } from './taxes';

/** Sheets for companies without a balance sheet. Sources of the lines:
 * - Anlage EÜR and AVEÜR 2026: BMF, 1.9.2026, IV C 6 - S 2142/00024/010/001
 * - ESt 1 B 2026 with Anlage FB and FE-L, FE-G, FE-S: help of Mein ELSTER
 *   (themaGlobal=help_fein_2026)
 * - Anlage G, S and L 2025: manual of a publisher, only secondary
 * - KSt 1, Anlage Gem and GK 2025: guide "Mein ELSTER für Vereine" of the
 *   Oberfinanzdirektion Nordrhein-Westfalen, with the limits from 2026 on. */

/** For a question without a text behind the yes. */
const yesNoRow = (
  line: string,
  label: string,
  key: string,
  answers: Answers,
  options: LineOptions,
): FormLine => {
  const value = yesNo(answers, key);
  return row(
    line,
    label,
    value === null ? null : value ? 'Ja' : 'Nein',
    'Frage',
    options,
  );
};

const official: LineOptions = { evidence: 'official' };
const OWNER_FORM_YEAR = 2025;
const KST_FORM_YEAR = 2025;
const FEIN_FORM_YEAR = 2026;
const KIND: Partial<Record<Activity, string>> = {
  agriculture: '1 (Land- und Forstwirtschaft)',
  freelance: '3 (Selbständige Arbeit)',
};
/** Codes of the column "nicht abziehbar". */
const NOT_DEDUCTIBLE: Record<number, string> = {
  63: '164',
  64: '165',
  66: '162',
  68: '168',
};

export interface CashFormInput {
  period: FormPeriod;
  company: FormCompany;
  activity: Activity;
  income_tax: IncomeTaxKind;
  answers: Answers;
  profit: CashProfit | null;
  register: AssetRegister;
  withdrawals: number;
  contributions: number;
  partners: PartnerResult[];
  taxes: TaxResult | null;
  /** Open points of the profit itself. */
  issues: readonly TaxMissing[];
}

/** Anlage EÜR with Anlage AVEÜR. */
export function euerSheets(input: CashFormInput, sources: string): FormSet {
  const { period, company, answers, profit, register } = input;
  const own = (
    line: number,
    label: string,
    value: string | number | null,
    source: string,
    options: LineOptions = {},
  ) => row(String(line), label, value, source, { ...official, ...options });
  const sheets: FormSheet[] = [];
  if (profit) {
    const ended = yesNo(answers, 'business_ended');
    const moved = yesNo(answers, 'property_moved');
    sheets.push({
      key: 'euer',
      title: 'Einnahmenüberschussrechnung',
      part: 'Anlage EÜR',
      needed: true,
      reason: 'Gewinn nach § 4 Abs. 3 EStG',
      lines: [
        own(1, 'Name', company.name, 'Stammdaten'),
        own(3, 'Steuernummer', textOf(answers, 'tax_number'), 'Frage'),
        ...(period.short || !period.from.endsWith('-01-01')
          ? [
              own(4, 'Abweichender Beginn', period.from, 'Stammdaten', {
                code: '131',
                unit: 'date',
              }),
              own(4, 'Abweichendes Ende', period.to, 'Stammdaten', {
                code: '132',
                unit: 'date',
              }),
            ]
          : []),
        own(5, 'W-IdNr.', textOf(answers, 'economic_id'), 'Frage', {
          code: '101',
          optional: true,
        }),
        own(6, 'Art des Betriebs', textOf(answers, 'business'), 'Frage', {
          code: '100',
        }),
        own(7, 'Rechtsform', company.legal_form, 'Stammdaten'),
        own(
          8,
          'Einkunftsart',
          KIND[input.activity] ?? '2 (Gewerbebetrieb)',
          'Stammdaten',
          { code: '103' },
        ),
        own(9, 'Betriebsinhaber', '1', 'Stammdaten', {
          code: '104',
          ...(input.income_tax === 'owner'
            ? {
                note: 'Bei Zusammenveranlagung 2, wenn der Betrieb Person B gehört.',
              }
            : {}),
        }),
        own(
          10,
          'Betrieb beendet',
          ended === null
            ? null
            : ended
              ? textOf(answers, detailKey('business_ended'))
              : 'Nein, leer lassen',
          'Frage',
          { code: '111' },
        ),
        own(
          11,
          'Grundstücke entnommen oder veräußert',
          moved === null ? null : moved ? '1 (Ja)' : '2 (Nein)',
          'Frage',
          { code: '120' },
        ),
        ...profit.lines.flatMap((l): FormLine[] => [
          own(l.line, l.title, l.amount, sources, {
            ...(l.code ? { code: l.code } : {}),
            ...(l.accounts.length
              ? {
                  note: `Konten: ${l.accounts.filter((a) => /^\d/.test(a)).join(', ')}`,
                }
              : {}),
            ...(l.accounts.length === 1 && l.accounts[0] === 'vat-received'
              ? { note: 'Aus bezahlten Rechnungen' }
              : {}),
          }),
          ...(l.not_deductible !== 0
            ? [
                own(
                  l.line,
                  `${l.title}: nicht abziehbar`,
                  l.not_deductible,
                  sources,
                  NOT_DEDUCTIBLE[l.line]
                    ? { code: NOT_DEDUCTIBLE[l.line] }
                    : {},
                ),
              ]
            : []),
        ]),
        ...(input.income_tax === 'owner'
          ? [
              own(107, 'Entnahmen', input.withdrawals, 'Privatkonten', {
                code: '122',
              }),
              own(108, 'Einlagen', input.contributions, 'Privatkonten', {
                code: '123',
              }),
            ]
          : []),
      ],
    });
    const { groups, depreciation } = register;
    const vehicle = groups.some((g) => g.group === 'vehicle');
    const electric = yesNo(answers, 'electric_vehicle');
    sheets.push({
      key: 'aveuer',
      title: 'Anlageverzeichnis',
      part: 'Anlage AVEÜR',
      needed: groups.length > 0,
      reason: groups.length ? 'Es gibt Anlagegüter.' : 'Kein Anlagevermögen.',
      lines: [
        ...groups.flatMap((g) =>
          (Object.keys(ASSET_FIELDS) as Array<keyof typeof ASSET_FIELDS>)
            .filter((field) => ASSET_LINES[g.group][field])
            .map((field) => {
              const [line, code] = ASSET_LINES[g.group][field]!;
              return own(
                line,
                `${ASSET_GROUPS[g.group]}: ${ASSET_FIELDS[field]}`,
                g[field],
                'Anlagen',
                { code },
              );
            }),
        ),
        ...(vehicle
          ? [
              own(
                47,
                'Elektro- oder Hybridfahrzeug vorhanden',
                electric === null ? null : electric ? '1 (Ja)' : '2 (Nein)',
                'Frage',
                { code: '407' },
              ),
            ]
          : []),
        own(22, 'Summe AfA Grundstücke', depreciation.land, 'Anlagen', {
          code: '190',
          optional: true,
        }),
        own(63, 'Summe AfA bewegliche Güter', depreciation.movable, 'Anlagen', {
          code: '490',
          optional: true,
        }),
      ].sort((a, b) => Number(a.line) - Number(b.line)),
    });
  }
  return {
    key: 'euer',
    title: `Anlage EÜR ${period.year}`,
    form_year: profit ? period.year : null,
    notes: profit
      ? ['Alle Beträge ohne Minus eintragen, das Formular zieht selbst ab.']
      : [],
    sheets,
    issues: uniqueIssues([...input.issues, ...sheetIssues(sheets)]),
  };
}

const LAST_LINE: Record<'owner' | 'partners', string> = {
  owner: 'Anlage EÜR Zeile 98',
  partners: 'Anlage EÜR Zeile 99',
};

/** What the owner copies into the annex of the own income tax return. */
export function ownerForm(input: CashFormInput): FormSet {
  const { period, company, answers, profit, taxes, activity } = input;
  const number = textOf(answers, 'tax_number');
  const id = textOf(answers, 'economic_id');
  const result = profit?.profit ?? null;
  const source = LAST_LINE.owner;
  const business = textOf(answers, 'business');
  let sheet: FormSheet;
  if (activity === 'agriculture')
    sheet = {
      key: 'l',
      title: 'Einkünfte aus Land- und Forstwirtschaft',
      part: 'Anlage L',
      needed: true,
      reason: 'Betrieb der Land- und Forstwirtschaft',
      lines: [
        row('4', 'Gewinnermittlung nach § 4 Abs. 3 EStG', '3', 'Stammdaten', {
          code: '70',
        }),
        row('5', 'Steuernummer', number, 'Frage'),
        row('5', 'W-IdNr.', id, 'Frage', { optional: true }),
        row(
          '6',
          'Wirtschaftsjahr',
          `${period.from} bis ${period.to}`,
          'Stammdaten',
        ),
        row('7', 'Gewinn', result, source, {
          code: '10',
          note: 'Kennzahl 11, wenn der Betrieb Person B gehört.',
        }),
      ],
    };
  else if (activity === 'freelance')
    sheet = {
      key: 's',
      title: 'Einkünfte aus selbständiger Arbeit',
      part: 'Anlage S',
      needed: true,
      reason: 'Freier Beruf',
      lines: [
        row('4–6', 'Tätigkeit', business, 'Frage'),
        row('4–6', 'Steuernummer', number, 'Frage'),
        row('4–6', 'W-IdNr.', id, 'Frage', { optional: true }),
        row('4–6', 'Gewinn', result, source, {
          code: '100',
          note: 'Kennzahl 300, wenn die Tätigkeit Person B gehört.',
        }),
      ],
    };
  else {
    const base = taxes?.trade.base_amount ?? 0;
    sheet = {
      key: 'g',
      title: 'Einkünfte aus Gewerbebetrieb',
      part: 'Anlage G',
      needed: true,
      reason: 'Gewerbebetrieb',
      lines: [
        row('4', 'Bezeichnung des Betriebs', business, 'Frage'),
        row('5', 'Steuernummer', number, 'Frage'),
        row('6', 'W-IdNr.', id, 'Frage', { optional: true }),
        row('6', 'Gewinn', result, source, {
          code: '10',
          note: 'Kennzahl 11, wenn der Betrieb Person B gehört.',
        }),
        row('51', 'Gewerbesteuer-Messbetrag', base, 'berechnet', {
          code: '64',
          optional: true,
          note: 'Für die Ermäßigung nach § 35 EStG. Es zählt der Bescheid.',
        }),
        row(
          '52',
          'Tatsächlich zu zahlende Gewerbesteuer',
          base === 0 ? 0 : (taxes?.trade.tax ?? null),
          'berechnet',
          { code: '66', optional: base === 0 },
        ),
      ],
    };
  }
  return {
    key: 'owner_tax',
    title: `Werte für die Einkommensteuer ${period.year}`,
    form_year: OWNER_FORM_YEAR,
    notes: [
      ...yearNote(sheet.part, OWNER_FORM_YEAR, period.year),
      `Name: ${company.name}. Die übrige Einkommensteuererklärung entsteht hier nicht.`,
    ],
    sheets: [sheet],
    issues: uniqueIssues([...input.issues, ...sheetIssues([sheet])]),
  };
}

/** Lines of the income annexes FE-L, FE-G and FE-S: total and per partner. */
const FE_LINES = {
  agriculture: {
    part: 'Anlage FE-L',
    share: ['9, 10', '142'],
    prior: ['14', '144'],
    special: ['15–17', '145'],
  },
  freelance: {
    part: 'Anlage FE-S',
    share: ['3, 4', '73'],
    prior: ['6', '75'],
    special: ['7', '76'],
  },
  commercial: {
    part: 'Anlage FE-G',
    share: ['3, 4', '103'],
    prior: ['6', '105'],
    special: ['7', '106'],
  },
} as const;

export function assessmentForm(input: CashFormInput): FormSet {
  const { period, company, answers, partners, taxes, activity } = input;
  const lines =
    FE_LINES[
      activity === 'agriculture' || activity === 'freelance'
        ? activity
        : 'commercial'
    ];
  const total = (key: 'share' | 'prior' | 'special') =>
    partners.reduce((a, p) => a + p[key], 0);
  const address = [
    company.street,
    [company.zip, company.city].filter(Boolean).join(' '),
  ]
    .filter(Boolean)
    .join(', ');
  /** The personal number has 11 digits, everything else is a tax number. */
  const taxNumber = (p: PartnerResult): FormLine => {
    const id = textOf(answers, partnerQuestionKey('tax_id', p.partner_id));
    return id && id.length !== 11
      ? row('17, 18', `Steuernummer von ${p.name}`, id, 'Frage', official)
      : row('19', `Identifikationsnummer von ${p.name}`, id, 'Frage', official);
  };
  const sheets: FormSheet[] = [
    {
      key: 'est1b',
      title: 'Gesonderte und einheitliche Feststellung',
      part: 'ESt 1 B',
      needed: true,
      reason: 'Hauptvordruck',
      lines: [
        row('3', 'W-IdNr.', textOf(answers, 'economic_id'), 'Frage', {
          ...official,
          optional: true,
        }),
        row('4–14', 'Name', company.name, 'Stammdaten', official),
        row('4–14', 'Anschrift', address, 'Stammdaten', official),
        row('4–14', 'Rechtsform', company.legal_form, 'Stammdaten', official),
        row(
          '4–14',
          'Tätigkeit',
          textOf(answers, 'business'),
          'Frage',
          official,
        ),
        answerRow(
          '41',
          'Beteiligte oder Verteilung im Jahr geändert',
          'partners_changed',
          answers,
          official,
        ),
      ],
    },
    {
      key: 'fb',
      title: 'Beteiligte',
      part: 'Anlage FB',
      needed: true,
      reason: 'Eine Anlage je Beteiligtem',
      lines: partners.length
        ? partners.flatMap((p, i) => [
            row('3', `Beteiligter ${i + 1}`, p.name, 'Stammdaten', official),
            taxNumber(p),
            ...(p.left_on && p.left_on < period.to
              ? [
                  row('37', `Austritt von ${p.name}`, p.left_on, 'Stammdaten', {
                    ...official,
                    unit: 'date' as const,
                  }),
                ]
              : []),
          ])
        : [row('3', 'Beteiligte', null, 'Stammdaten', official)],
    },
    {
      key: 'fe',
      title: 'Einkünfte und ihre Verteilung',
      part: lines.part,
      needed: true,
      reason: 'Gewinn der Gesellschaft',
      lines: [
        ...(['share', 'prior', 'special'] as const).flatMap((key) => {
          const label = {
            share: 'Laufende Einkünfte nach Verteilungsschlüssel',
            prior: 'Vorab verteilt',
            special: 'Sonderbetriebsergebnis',
          }[key];
          const value = input.profit ? total(key) : null;
          const optional = key !== 'share' && value !== null;
          return [
            row(lines[key][0], label, value, LAST_LINE.partners, {
              ...official,
              optional,
            }),
            ...partners.map((p) =>
              row(lines[key][1], `${label}: ${p.name}`, p[key], 'Verteilung', {
                ...official,
                optional,
              }),
            ),
          ];
        }),
        ...(lines.part === 'Anlage FE-G' && taxes
          ? [
              row(
                '34',
                'Gewerbesteuer-Messbetrag',
                taxes.trade.base_amount,
                'berechnet',
                {
                  ...official,
                  optional: true,
                  note: 'Verteilt wird er in Zeile 131. Es zählt der Bescheid.',
                },
              ),
            ]
          : []),
      ],
    },
  ];
  return {
    key: 'profit_assessment',
    title: `Feststellungserklärung ${period.year}`,
    form_year: FEIN_FORM_YEAR,
    notes: yearNote('ESt 1 B', FEIN_FORM_YEAR, period.year),
    sheets,
    issues: uniqueIssues([...input.issues, ...sheetIssues(sheets)]),
  };
}

/** KSt 1 of a body without a balance sheet: exempt with Anlage Gem, taxable
 * with Anlage GK and ZVE. */
export function bodyTaxForm(
  input: CashFormInput & { charity: CharityFacts | null; allowance: number },
): FormSet {
  const { period, company, answers, profit, charity, taxes } = input;
  const c = taxes?.corporate;
  // § 24 KStG: up to 5,000 EUR there is no income to assess.
  const assessed = !!c && (!charity || c.income > input.allowance);
  const three = answers.return_years === '3';
  const years = charity
    ? charity.years.filter((y) => three || y.year === period.year)
    : [];
  const sheets: FormSheet[] = [
    {
      key: 'kst1',
      title: 'Körperschaftsteuererklärung',
      part: 'KSt 1',
      needed: true,
      reason: 'Hauptvordruck',
      lines: [
        row('1', 'Name', company.name, 'Stammdaten', official),
        row(
          '6',
          'Ort der Geschäftsleitung',
          [company.zip, company.city].filter(Boolean).join(' '),
          'Stammdaten',
          official,
        ),
        row('7', 'Sitz', company.registered_office, 'Stammdaten', official),
        row('9', 'Rechtsform', company.legal_form, 'Stammdaten', official),
        ...(charity
          ? [
              row(
                null,
                'Steuerbefreiung nach § 5 Abs. 1 KStG',
                'Nr. 9',
                'Gemeinnützigkeit',
                official,
              ),
              row(
                null,
                'Vollumfänglich von der Körperschaftsteuer befreit',
                assessed ? 'Nein' : 'Ja, Haken setzen',
                'berechnet',
                official,
              ),
            ]
          : []),
      ],
    },
  ];
  if (charity) {
    const last = charity.years.find((y) => y.year === period.year);
    const activity = last ? last.receipts + last.purpose : null;
    const above = activity === null ? null : activity > charity.business_limit;
    const benefits = yesNo(answers, 'free_benefits');
    const sport = amountOf(answers, 'sport_income');
    const reserve = (key: string) =>
      charity.reserves.find((r) => r.key === key)?.amount ?? 0;
    sheets.push({
      key: 'gem',
      title: 'Gemeinnützige Zwecke',
      part: 'Anlage Gem',
      needed: true,
      reason: 'Steuerbefreiung nach § 5 Abs. 1 Nr. 9 KStG',
      lines: [
        row(
          '1',
          'Prüfungszeitraum',
          answers.return_years === undefined
            ? null
            : three
              ? `${period.year - 2} bis ${period.year}`
              : String(period.year),
          'Frage',
          official,
        ),
        yesNoRow('2', 'Kirchliche Zwecke', 'purpose_church', answers, official),
        yesNoRow(
          '3',
          'Mildtätige Zwecke',
          'purpose_benevolent',
          answers,
          official,
        ),
        row('4', 'Gemeinnützige Zwecke', charity.purposes, 'Stammdaten', {
          ...official,
          optional:
            yesNo(answers, 'purpose_church') === true ||
            yesNo(answers, 'purpose_benevolent') === true,
        }),
        row(
          '5',
          'Datum der Satzung',
          textOf(answers, 'statute_date'),
          'Frage',
          {
            ...official,
            unit: 'date',
          },
        ),
        yesNoRow('6', 'Satzung liegt vor', 'statute_known', answers, official),
        ...years.map((y) =>
          row(
            null,
            `Gesamteinnahmen ${y.year} mit Umsatzsteuer`,
            y.income,
            'Bereiche',
            { ...official, note: 'Teilseite 2' },
          ),
        ),
        row(
          null,
          `Einnahmen aus Betrieben und Zweckbetrieben über ${(charity.business_limit / 10_000).toLocaleString('de-DE')} €`,
          above === null ? null : above ? 'Ja' : 'Nein',
          'Bereiche',
          { ...official, note: 'Teilseite 3' },
        ),
        ...(above && last
          ? [
              row(
                null,
                'Wirtschaftlicher Geschäftsbetrieb: Einnahmen mit Umsatzsteuer',
                last.business,
                'Bereiche',
                official,
              ),
              row(
                null,
                'Wirtschaftlicher Geschäftsbetrieb: Ausgaben',
                last.business_expense,
                'Bereiche',
                official,
              ),
              row(
                null,
                'Zweckbetriebe: Einnahmen mit Umsatzsteuer',
                last.purpose,
                'Bereiche',
                official,
              ),
            ]
          : []),
        row('39', 'Sportveranstaltungen: Einnahmen', sport, 'Frage', {
          ...official,
          optional: sport !== null,
        }),
        row(
          null,
          'Rücklage für Vorhaben (§ 62 Abs. 1 Nr. 1 AO)',
          reserve('project'),
          'Rücklagen',
          { ...official, optional: true, note: 'Teilseite 8' },
        ),
        row(
          null,
          'Rücklage für Ersatz (§ 62 Abs. 1 Nr. 2 AO)',
          reserve('replacement'),
          'Rücklagen',
          { ...official, optional: true, note: 'Teilseite 8' },
        ),
        row(
          '58',
          'Freie Rücklage (§ 62 Abs. 1 Nr. 3 AO)',
          reserve('free'),
          'Rücklagen',
          { ...official, optional: true },
        ),
        row(
          '59',
          'Rücklage für Beteiligungen (§ 62 Abs. 1 Nr. 4 AO)',
          reserve('shareholding'),
          'Rücklagen',
          { ...official, optional: true },
        ),
        row(
          '63',
          'Dem Vermögen zugeführt',
          charity.assets_added
            .filter((y) => y.year > period.year - (three ? 3 : 1))
            .reduce((a, y) => a + y.amount, 0),
          'Rücklagen',
          { ...official, optional: true },
        ),
        row(
          '64, 65',
          'Vermögen für andere Körperschaften',
          amountOf(answers, 'endowment_given'),
          'Frage',
          { ...official, optional: answers.endowment_given !== undefined },
        ),
        row(
          '69, 70',
          'Vermögen von anderen erhalten',
          amountOf(answers, 'endowment_received'),
          'Frage',
          { ...official, optional: answers.endowment_received !== undefined },
        ),
        row(
          '74',
          'Zuwendungen außerhalb des Satzungszwecks',
          benefits === null ? null : benefits ? 'Ja' : 'Nein',
          'Frage',
          official,
        ),
        ...(benefits
          ? [
              row(
                '75',
                'Grund und Höhe',
                textOf(answers, detailKey('free_benefits')),
                'Frage',
                official,
              ),
            ]
          : []),
      ],
    });
  }
  if (assessed && profit) {
    sheets.push(
      {
        key: 'gk',
        title: 'Einkünfte aus Gewerbebetrieb',
        part: 'Anlage GK',
        needed: true,
        reason: charity
          ? 'Steuerpflichtiger wirtschaftlicher Geschäftsbetrieb'
          : 'Betrieb gewerblicher Art',
        lines: [
          row(
            '1',
            'Bezeichnung des Betriebs',
            textOf(answers, charity ? 'business_name' : 'business'),
            'Frage',
            official,
          ),
          row(
            '2',
            'Wirtschaftsjahr',
            `${period.from} bis ${period.to}`,
            'Stammdaten',
            official,
          ),
          row(
            '12',
            'Überschuss',
            profit.surplus,
            'Anlage EÜR Zeile 23 und 76',
            {
              ...official,
            },
          ),
        ],
      },
      {
        key: 'zve',
        title: 'Zu versteuerndes Einkommen',
        part: 'Anlage ZVE',
        needed: true,
        reason: 'ELSTER füllt sie selbst aus. Die Werte sind zur Kontrolle.',
        lines: [
          row('32', 'Summe der Einkünfte', c.income, 'berechnet', official),
          row('56', 'Verlustvortrag', c.loss_used, 'berechnet', {
            optional: true,
          }),
          row(null, 'Freibetrag (§ 24 KStG)', c.allowance, 'berechnet', {
            optional: true,
          }),
          row(
            '70',
            'Zu versteuerndes Einkommen',
            c.taxable_income,
            'berechnet',
          ),
          row('71', `Körperschaftsteuer ${c.rate} %`, c.tax, 'berechnet'),
          row(null, 'Solidaritätszuschlag', taxes.solidarity.tax, 'berechnet', {
            note: 'Nur zur Kontrolle des Bescheids.',
          }),
        ],
      },
    );
  }
  return {
    key: 'corporate_tax',
    title: `Körperschaftsteuer ${period.year}`,
    form_year: KST_FORM_YEAR,
    notes: yearNote('KSt 1', KST_FORM_YEAR, period.year),
    sheets,
    issues: uniqueIssues([
      ...input.issues,
      ...(taxes && (assessed || !charity)
        ? taxes.missing.filter((m) => !m.code.startsWith('trade_'))
        : []),
      ...sheetIssues(sheets),
    ]),
  };
}
