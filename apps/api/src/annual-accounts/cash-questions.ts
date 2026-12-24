import type { Activity, IncomeTaxKind } from '../legal-forms/types';
import { sharedQuestion, type Question } from './questions';

/** Questions of the closing without a balance sheet. Shared ones come from
 * questions.ts, so that a key means the same everywhere. */
export interface CashContext {
  income_tax: IncomeTaxKind;
  activity: Activity;
  founding_year: boolean;
  /** The company has to fill in the Anlage EÜR. */
  euer: boolean;
  charitable: boolean;
  /** A return for corporate tax with a computed income. */
  taxable_body: boolean;
  corporate_loss: boolean;
  trade_tax: boolean;
  vehicles: boolean;
  depreciation: boolean;
  property_tax: boolean;
  movable_rent: boolean;
  vat_periods_missing: boolean;
  vat_special_prepayment: boolean;
}

interface CashQuestion extends Omit<Question, 'when'> {
  when: (c: CashContext) => boolean;
}

const shared = (
  key: string,
  when: CashQuestion['when'],
  change: Partial<Question> = {},
): CashQuestion => ({ ...sharedQuestion(key), ...change, when });

const taxed = (c: CashContext) => c.income_tax !== 'none';
const later = (c: CashContext) => !c.founding_year;

const CASH_QUESTIONS: readonly CashQuestion[] = [
  shared('tax_number', taxed, {
    label: 'Steuernummer des Betriebs mit 13 Stellen (ELSTER-Format)',
    used_in: 'Alle Erklärungen',
  }),
  shared('economic_id', taxed, { used_in: 'Anlage EÜR Zeile 5' }),
  shared('business', (c) => c.euer || c.trade_tax, {
    label: 'Art des Betriebs',
    hint: 'In ein paar Worten, zum Beispiel „Softwareentwicklung“.',
    used_in: 'Anlage EÜR Zeile 6, GewSt 1 A Zeile 1–20',
  }),
  {
    key: 'partners_changed',
    group: 'shareholders',
    type: 'yes_no',
    label:
      'Ist im Jahr jemand ein- oder ausgetreten oder hat sich die Verteilung geändert?',
    detail: 'Wer, wann, und wie wird der Gewinn verteilt?',
    used_in: 'ESt 1 B Zeile 41, Anlage FB Zeile 37',
    when: (c) => c.income_tax === 'partners',
  },
  {
    key: 'business_ended',
    group: 'year',
    type: 'yes_no',
    label: 'Wurde der Betrieb verkauft, übertragen oder aufgegeben?',
    detail: 'Was ist wann passiert?',
    used_in: 'Anlage EÜR Zeile 10',
    when: (c) => c.euer,
  },
  {
    key: 'property_moved',
    group: 'year',
    type: 'yes_no',
    label: 'Wurden Grundstücke verkauft oder ins Privatvermögen übernommen?',
    used_in: 'Anlage EÜR Zeile 11',
    when: (c) => c.euer,
  },
  {
    key: 'electric_vehicle',
    group: 'year',
    type: 'yes_no',
    label:
      'Gehört ein Elektroauto oder ein aufladbares Hybridauto zum Betrieb?',
    used_in: 'Anlage AVEÜR Zeile 47',
    when: (c) => c.euer && c.vehicles,
  },
  shared('missing_receipts', (c) => c.euer, {
    used_in: 'Vollständigkeit der Aufzeichnungen',
  }),
  shared('gifts', (c) => c.euer, { used_in: 'Anlage EÜR Zeile 63' }),
  shared('artists', (c) => c.euer),
  shared('relocation', (c) => c.trade_tax),
  shared('tax_statement', (c) => c.trade_tax, {
    used_in: 'GewSt 1 A Zeile 21',
  }),
  shared('cross_border_arrangement', (c) => c.trade_tax),
  {
    key: 'trade_tax_requested',
    group: 'taxes',
    type: 'yes_no',
    label: 'Hat das Finanzamt eine Gewerbesteuererklärung verlangt?',
    hint: 'Ohne Aufforderung ist sie erst über dem Freibetrag nötig.',
    used_in: '§ 25 GewStDV',
    when: (c) => c.trade_tax,
  },
  shared('trade_loss_carryforward', (c) => c.trade_tax && later(c)),
  shared('own_property_tax', (c) => c.trade_tax && c.property_tax, {
    label: 'Grundsteuer für eigene Grundstücke des Betriebs',
  }),
  shared('electric_rent', (c) => c.trade_tax && c.movable_rent),
  {
    key: 'corporate_tax_requested',
    group: 'taxes',
    type: 'yes_no',
    label: 'Will das Finanzamt für dieses Jahr eine Steuererklärung?',
    hint: 'Meist kommt alle drei Jahre eine Aufforderung.',
    used_in: 'KSt 1, Anlage Gem',
    when: (c) => c.charitable,
  },
  {
    key: 'return_years',
    group: 'taxes',
    type: 'choice',
    label: 'Für welchen Zeitraum ist die Erklärung?',
    options: [
      { value: '1', label: 'Nur dieses Jahr' },
      { value: '3', label: 'Drei Jahre bis zu diesem Jahr' },
    ],
    used_in: 'Anlage Gem Zeile 1',
    when: (c) => c.charitable,
  },
  {
    key: 'statute_date',
    group: 'company',
    type: 'date',
    label: 'Datum der gültigen Satzung',
    used_in: 'Anlage Gem Zeile 5',
    when: (c) => c.charitable,
  },
  {
    key: 'statute_known',
    group: 'company',
    type: 'yes_no',
    label: 'Liegt diese Satzung dem Finanzamt schon vor?',
    used_in: 'Anlage Gem Zeile 6',
    when: (c) => c.charitable,
  },
  {
    key: 'purpose_church',
    group: 'company',
    type: 'yes_no',
    label: 'Verfolgt ihr kirchliche Zwecke (§ 54 AO)?',
    used_in: 'Anlage Gem Zeile 2',
    when: (c) => c.charitable,
  },
  {
    key: 'purpose_benevolent',
    group: 'company',
    type: 'yes_no',
    label: 'Verfolgt ihr mildtätige Zwecke (§ 53 AO)?',
    used_in: 'Anlage Gem Zeile 3',
    when: (c) => c.charitable,
  },
  {
    key: 'activities',
    group: 'year',
    type: 'text',
    label: 'Was habt ihr im Jahr für den Satzungszweck getan?',
    hint: 'Ein paar Sätze für den Tätigkeitsbericht.',
    used_in: 'Tätigkeitsbericht, § 63 Abs. 3 AO',
    when: (c) => c.charitable,
  },
  {
    key: 'member_count',
    group: 'year',
    type: 'number',
    label: 'Mitglieder am Jahresende',
    hint: 'Ohne Mitglieder: 0.',
    used_in: 'Tätigkeitsbericht',
    when: (c) => c.charitable,
  },
  {
    key: 'sport_income',
    group: 'year',
    type: 'amount',
    label: 'Einnahmen aus Sportveranstaltungen mit Umsatzsteuer',
    hint: 'Gab es keine: 0.',
    used_in: 'Anlage Gem Zeile 39, § 67a AO',
    when: (c) => c.charitable,
  },
  {
    key: 'endowment_given',
    group: 'year',
    type: 'amount',
    label:
      'Geld, das andere gemeinnützige Körperschaften fürs Vermögen bekamen',
    hint: 'Gab es keines: 0.',
    used_in: 'Anlage Gem Zeile 64, 65',
    when: (c) => c.charitable,
  },
  {
    key: 'endowment_received',
    group: 'year',
    type: 'amount',
    label: 'Geld, das ihr von anderen fürs Vermögen bekommen habt',
    hint: 'Gab es keines: 0.',
    used_in: 'Anlage Gem Zeile 69, 70',
    when: (c) => c.charitable,
  },
  {
    key: 'free_benefits',
    group: 'year',
    type: 'yes_no',
    label:
      'Haben Mitglieder oder andere etwas bekommen, das nicht zum Satzungszweck gehört?',
    hint: 'Zum Beispiel Geschenke oder kostenloses Essen.',
    detail: 'Wofür und in welcher Höhe?',
    used_in: 'Anlage Gem Zeile 74, 75',
    when: (c) => c.charitable,
  },
  {
    key: 'business_name',
    group: 'taxes',
    type: 'text',
    label: 'Bezeichnung des wirtschaftlichen Geschäftsbetriebs',
    used_in: 'Anlage GK Zeile 1',
    when: (c) => c.charitable && c.taxable_body,
  },
  {
    key: 'business_depreciation',
    group: 'taxes',
    type: 'amount',
    label: 'Abschreibung, die auf den wirtschaftlichen Betrieb entfällt',
    hint: 'Anteil der gebuchten Abschreibung. Keine: 0.',
    used_in: 'Anlage EÜR Zeile 34',
    when: (c) => c.charitable && c.taxable_body && c.depreciation,
  },
  {
    key: 'flat_profit',
    group: 'taxes',
    type: 'yes_no',
    label:
      'Soll der Gewinn aus Altmaterial oder Werbung geschätzt werden (§ 64 Abs. 5, 6 AO)?',
    used_in: 'Anlage GK Zeile 28–37',
    when: (c) => c.charitable && c.taxable_body,
  },
  shared('corporate_loss_carryforward', (c) => c.taxable_body && later(c)),
  shared('corporate_donation_carryforward', (c) => c.taxable_body && later(c)),
  shared(
    'trade_donation_carryforward',
    (c) => c.taxable_body && c.trade_tax && later(c),
  ),
  shared(
    'corporate_loss_carryback',
    (c) => c.taxable_body && later(c) && c.corporate_loss,
  ),
  shared('vat_advances_unfiled', (c) => c.vat_periods_missing),
  shared('vat_special_prepayment', (c) => c.vat_special_prepayment),
];

/** Every question, for checking what is stored. */
export const CASH_QUESTION_LIST: ReadonlyArray<Omit<Question, 'when'>> =
  CASH_QUESTIONS;

export const cashQuestions = (
  context: CashContext,
): Array<Omit<Question, 'when'>> =>
  CASH_QUESTIONS.filter((q) => q.when(context)).map(({ when, ...q }) => {
    void when;
    return q;
  });
