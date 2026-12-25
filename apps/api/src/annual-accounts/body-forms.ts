import { deDate } from '../common/report-output';
import type { CashFormInput } from './cash-forms';
import {
  answerRow,
  row,
  sheetIssues,
  uniqueIssues,
  yearNote,
  type FormSet,
  type FormSheet,
  type LineOptions,
} from './forms';
import { amountOf, textOf } from './questions';
import type { BodyFacts, SeparateIncome } from './separate-income';

/** KSt 1 of an association or foundation that is not charitable. There is no
 * annex for associations: the kinds of income go into the Anlage ZVE, the
 * business into the Anlage GK. Lines: help of Mein ELSTER 2025 and the guide
 * "Mein ELSTER für Vereine" of the Oberfinanzdirektion Nordrhein-Westfalen
 * (official); the others come from the manual of a publisher (secondary). */
const KST_FORM_YEAR = 2025;
const EUR = 10_000;
const official: LineOptions = { evidence: 'official' };
const euro = (minor: number) =>
  (minor / EUR).toLocaleString('de-DE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export function separateTaxForm(
  input: CashFormInput & {
    body: BodyFacts;
    separate: SeparateIncome;
    allowance: number;
  },
): FormSet {
  const { period, company, answers, profit, taxes, body, separate } = input;
  const c = taxes?.corporate;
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
        row(
          '9',
          'Rechtsform',
          company.legal_form,
          'Stammdaten',
          body.members
            ? official
            : { note: 'Bitte die Auswahl im Formular vergleichen.' },
        ),
        row('10', 'Steuerbefreiung', null, 'Stammdaten', {
          ...official,
          optional: true,
          note: 'Leer lassen. Die Zeile ist nur für Befreite.',
        }),
        answerRow('13', 'Ergänzende Angaben', 'tax_statement', answers),
        row('14', 'Kein einheitlicher Betrieb', 'Ja, Haken setzen', 'Gesetz', {
          note: 'Jede Einkunftsart zählt für sich. § 8 Abs. 2 KStG gilt hier nicht.',
        }),
      ],
    },
  ];
  if (c) {
    if (body.business && profit)
      sheets.push({
        key: 'gk',
        title: 'Einkünfte aus Gewerbebetrieb',
        part: 'Anlage GK',
        needed: true,
        reason: 'Wirtschaftlicher Betrieb',
        lines: [
          row(
            '1',
            'Bezeichnung des Betriebs',
            textOf(answers, 'business_name'),
            'Frage',
            official,
          ),
          row(
            '2',
            'Wirtschaftsjahr',
            `${deDate(period.from)} bis ${deDate(period.to)}`,
            'Stammdaten',
            official,
          ),
          row(
            '12',
            'Überschuss',
            profit.surplus,
            'Anlage EÜR Zeile 23 und 76',
            official,
          ),
          row('300', 'Endsumme', taxes.trade.income, 'berechnet'),
        ],
      });
    const { capital, rental, other } = separate;
    sheets.push({
      key: 'zve',
      title: 'Zu versteuerndes Einkommen',
      part: 'Anlage ZVE',
      needed: true,
      reason: 'Alle Einkünfte zusammen',
      lines: [
        ...(body.business
          ? [
              row(
                '2',
                'Einkünfte aus Gewerbebetrieb',
                taxes.trade.income,
                'Anlage GK',
              ),
            ]
          : []),
        row(
          '11',
          'Einkünfte aus Kapitalvermögen',
          capital.income,
          'Vermögensverwaltung',
          {
            ...official,
            optional: true,
            note: capital.gross
              ? `Zinsen ${euro(capital.gross)} €, davon ab Sparer-Pauschbetrag ${euro(capital.allowance)} €.`
              : undefined,
          },
        ),
        row(
          '12',
          'Einkünfte aus Vermietung und Verpachtung',
          rental.income,
          'Vermögensverwaltung',
          {
            ...official,
            optional: true,
            note: rental.gross
              ? `Miete ${euro(rental.gross)} €, Kosten ${euro(rental.costs)} €, Abschreibung ${euro(rental.depreciation)} €.`
              : undefined,
          },
        ),
        row(
          '16–16c',
          'Sonstige Einkünfte (§ 22 Nr. 3 EStG)',
          other.income,
          'Frage',
          { optional: true },
        ),
        row('32', 'Summe der Einkünfte', c.income, 'berechnet', official),
        row(
          '53',
          'Gesamtbetrag der Einkünfte',
          c.income_after_donations,
          'berechnet',
        ),
        row('56', 'Verlustvortrag', c.loss_used, 'berechnet', {
          optional: true,
        }),
        row('68', 'Einkommen', c.taxable_income + c.allowance, 'berechnet'),
        row('69', 'Freibetrag (§ 24 KStG)', c.allowance, 'berechnet', {
          ...official,
          optional: true,
        }),
        row('70', 'Zu versteuerndes Einkommen', c.taxable_income, 'berechnet'),
        row('71', `Körperschaftsteuer ${c.rate} %`, c.tax, 'berechnet'),
        row(null, 'Solidaritätszuschlag', taxes.solidarity.tax, 'berechnet', {
          note: 'Nur zur Kontrolle des Bescheids.',
        }),
      ],
    });
    const carried = period.founding_year
      ? 0
      : amountOf(answers, 'corporate_loss_carryforward');
    if (c.loss_of_year > 0 || c.loss_used > 0 || (carried ?? 0) > 0)
      sheets.push({
        key: 'losses',
        title: 'Verluste',
        part: 'Anlage Verluste',
        needed: true,
        reason: 'Es gibt einen Verlust oder einen Verlustvortrag.',
        lines: [
          row('11', 'Verlustvortrag Ende Vorjahr', carried, 'Bescheid'),
          row('19', 'Verlust des Jahres', c.loss_of_year, 'berechnet'),
          row(
            '20',
            'Rücktrag ins Vorjahr',
            c.loss_of_year === 0
              ? 0
              : amountOf(answers, 'corporate_loss_carryback'),
            'Frage',
            {
              ...official,
              note: '0 heißt: kein Rücktrag. Ohne Eintrag trägt das Finanzamt den Verlust zurück.',
            },
          ),
          row(
            '28',
            'Verbleibender Verlustvortrag',
            c.loss_carryforward,
            'berechnet',
          ),
        ],
      });
    if (body.taxes.some((a) => ['7630', '7633'].includes(a.account)))
      sheets.push({
        key: 'wa',
        title: 'Weitere Angaben',
        part: 'Anlage WA',
        needed: true,
        reason: 'Die Bank hat Kapitalertragsteuer abgezogen.',
        lines: [
          row(
            '2',
            'Kapitalertragsteuer',
            amountOf(answers, 'creditable_capital_yields_tax'),
            'Steuerbescheinigung',
            { note: 'Mit Cent' },
          ),
          row(
            '3',
            'Solidaritätszuschlag darauf',
            amountOf(answers, 'creditable_capital_yields_solidarity'),
            'Steuerbescheinigung',
            { note: 'Mit Cent' },
          ),
        ],
      });
  }
  const small = !!c && c.taxable_income === 0 && c.loss_of_year === 0;
  return {
    key: 'corporate_tax',
    title: `Körperschaftsteuer ${period.year}`,
    form_year: KST_FORM_YEAR,
    notes: [
      ...yearNote('KSt 1', KST_FORM_YEAR, period.year),
      ...(small ? [certificateNote(separate.capital.gross)] : []),
    ],
    sheets,
    issues: uniqueIssues([
      ...input.issues,
      ...(taxes?.missing.filter((m) => !m.code.startsWith('trade_')) ?? []),
      ...sheetIssues(sheets),
    ]),
  };
}

/** R 24 Abs. 2 KStR, § 44a Abs. 1, 2 EStG. */
export const certificateNote = (interest: number): string =>
  `Bis 5.000 € Einkommen könnt ihr beim Finanzamt eine NV-Bescheinigung beantragen (Vordruck NV 3 A, höchstens drei Jahre, nicht bei einem Verlustabzug).${
    interest > 0 && interest <= 1_000 * EUR
      ? ' Bis 1.000 € Zinsen genügt ein Freistellungsauftrag bei der Bank.'
      : ''
  }`;
