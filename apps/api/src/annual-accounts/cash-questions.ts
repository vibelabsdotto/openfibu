import { FEDERAL_STATES } from '../legal-forms/federal-states';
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
  /** An association or foundation that is not charitable. */
  body?: BodyContext | null;
}

export interface BodyContext {
  members: boolean;
  registered: boolean;
  business: boolean;
  fees: boolean;
  interest: boolean;
  /** Tax the bank kept back is booked. */
  withheld_booked: boolean;
  /** Booked or named in the answers. */
  withheld: boolean;
  rent: boolean;
  /** Income of the assets on accounts that do not say what it is. */
  other: boolean;
  /** What is left of it after the rent. */
  services: boolean;
  asset_costs: boolean;
  family: boolean;
  payments: boolean;
  endowment_booked: boolean;
  state_known: boolean;
  /** The state law decides whether the yearly accounts are handed in. */
  supervision: 'law' | 'request' | null;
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
/** A body whose kinds of income are taxed one by one. */
const body =
  (test: (b: BodyContext, c: CashContext) => boolean = () => true) =>
  (c: CashContext) =>
    !!c.body && test(c.body, c);
const foundation = body((b) => !b.members);

/** Facts no booking shows. Most of them end in a case that is not built, see
 * the refusals in separate-income.ts. */
const BODY_QUESTIONS: readonly CashQuestion[] = [
  {
    key: 'foundation_kind',
    group: 'company',
    type: 'choice',
    label: 'Was für eine Stiftung ist es?',
    options: [
      { value: 'general', label: 'Für einen allgemeinen Zweck' },
      { value: 'family', label: 'Für eine Familie' },
      { value: 'spending', label: 'Das Vermögen wird verbraucht' },
    ],
    used_in: '§ 80 Abs. 1 BGB, § 1 Abs. 1 Nr. 4 ErbStG',
    when: foundation,
  },
  {
    key: 'body_economic_purpose',
    group: 'company',
    type: 'yes_no',
    label: 'Ist ein wirtschaftlicher Betrieb der Hauptzweck des Vereins?',
    used_in: '§ 1 Abs. 1 Nr. 5 KStG, BFH I R 27/23',
    when: body((b) => !b.registered),
  },
  {
    key: 'body_exempt',
    group: 'company',
    type: 'yes_no',
    label: 'Seid ihr ganz oder teilweise von der Steuer befreit?',
    hint: 'Zum Beispiel als Berufsverband, Kasse oder Vermietungsverein. Auch, wenn sich das im Jahr geändert hat.',
    used_in: '§ 5, § 13 KStG',
    when: body(),
  },
  {
    key: 'body_special_fees',
    group: 'company',
    type: 'yes_no',
    label:
      'Seid ihr ein Verein für Hausbesitzer, Mieter, Garten, Tierzucht, Fremdenverkehr oder Lohnsteuerhilfe?',
    used_in: 'R 8.12, 8.13 KStR',
    when: body((b) => b.members),
  },
  {
    key: 'body_abroad',
    group: 'year',
    type: 'yes_no',
    label: 'Gab es Sitz, Leitung oder Einkünfte im Ausland?',
    used_in: '§ 1, § 2 KStG, § 34c EStG',
    when: body(),
  },
  {
    key: 'body_restructured',
    group: 'year',
    type: 'yes_no',
    label: 'Wurdet ihr im Jahr aufgelöst, umgewandelt oder zusammengelegt?',
    used_in: '§ 11 KStG',
    when: body(),
  },
  {
    key: 'body_farming',
    group: 'year',
    type: 'yes_no',
    label: 'Gab es Land- oder Forstwirtschaft?',
    used_in: 'Anlage ZVE Zeile 1',
    when: body(),
  },
  {
    key: 'body_holdings',
    group: 'year',
    type: 'yes_no',
    label:
      'Gehört euch ein Teil einer Personengesellschaft oder ab 10 % einer Kapitalgesellschaft?',
    hint: 'Auch eine Organschaft zählt.',
    used_in: '§ 8b, § 14 KStG',
    when: body(),
  },
  {
    key: 'capital_special',
    group: 'year',
    type: 'yes_no',
    label:
      'Gab es Fonds, ETF, Kryptowerte oder Verkäufe von Wertpapieren oder Grundstücken?',
    used_in: '§ 20 Abs. 2, 6, § 23 EStG',
    when: body(),
  },
  {
    key: 'body_related',
    group: 'year',
    type: 'yes_no',
    label:
      'Bekamen Vorstand, Mitglieder, Stifter oder Angehörige Vorteile, die Fremde nicht bekommen?',
    hint: 'Zum Beispiel günstige Miete oder ein Darlehen ohne Zinsen.',
    used_in: '§ 8 Abs. 3 KStG',
    when: body(),
  },
  {
    key: 'several_businesses',
    group: 'year',
    type: 'yes_no',
    label: 'Gab es mehrere wirtschaftliche Betriebe?',
    used_in: 'Anlage GK',
    when: body((b) => b.business),
  },
  {
    key: 'bookkeeping_duty',
    group: 'taxes',
    type: 'yes_no',
    label: 'Hat das Finanzamt euch aufgefordert, Bücher zu führen?',
    used_in: '§ 141 AO',
    when: body((b) => b.business),
  },
  {
    key: 'fees_for_service',
    group: 'year',
    type: 'yes_no',
    label: 'Bekommen Mitglieder für den Beitrag eine besondere Leistung?',
    hint: 'Zum Beispiel Unterricht, Beratung oder Waren.',
    used_in: '§ 8 Abs. 5 KStG, R 8.11 KStR',
    when: body((b) => b.fees),
  },
  {
    key: 'fees_vat',
    group: 'taxes',
    type: 'choice',
    label: 'Wie behandelt ihr die Umsatzsteuer auf Mitgliedsbeiträge?',
    hint: 'Das ist rechtlich offen: Die Finanzämter verlangen keine, der Bundesfinanzhof sieht es anders (V R 4/23). Ihr dürft derzeit wählen (BT-Drs. 21/8811).',
    options: [
      { value: 'untaxed', label: 'Ohne Umsatzsteuer' },
      { value: 'taxed', label: 'Mit Umsatzsteuer' },
    ],
    used_in: 'Umsatzsteuererklärung',
    when: body((b) => b.fees),
  },
  {
    key: 'interest_net',
    group: 'taxes',
    type: 'yes_no',
    label: 'Hat die Bank von den Zinsen Steuer abgezogen?',
    hint: 'Es ist keine gebucht.',
    used_in: 'Anlage WA Zeile 2, 3',
    when: body((b) => b.interest && !b.withheld_booked),
  },
  shared(
    'creditable_capital_yields_tax',
    body((b) => b.withheld),
  ),
  shared(
    'creditable_capital_yields_solidarity',
    body((b) => b.withheld),
  ),
  {
    key: 'other_rent',
    group: 'taxes',
    type: 'amount',
    label: 'Miete und Pacht auf anderen Konten',
    hint: 'In der Vermögensverwaltung stehen Einnahmen, deren Konto nicht sagt, was sie sind. Wie viel davon ist Miete? Keine: 0.',
    used_in: 'Anlage ZVE Zeile 12',
    when: body((b) => b.other),
  },
  {
    key: 'other_income',
    group: 'taxes',
    type: 'amount',
    label: 'Überschuss aus den übrigen Einnahmen der Vermögensverwaltung',
    hint: 'Nur gelegentliche Leistungen, nach Abzug ihrer Kosten. Unter 256 € bleiben sie steuerfrei.',
    used_in: 'Anlage ZVE Zeile 16–16c, § 22 Nr. 3 EStG',
    when: body((b) => b.services),
  },
  {
    key: 'rental_costs',
    group: 'taxes',
    type: 'amount',
    label: 'Ausgaben der Vermögensverwaltung, die zur Vermietung gehören',
    hint: 'Ohne Abschreibung und ohne Kosten des Bankkontos. Keine: 0.',
    used_in: 'Anlage ZVE Zeile 12, § 9 EStG',
    when: body((b) => b.rent && b.asset_costs),
  },
  {
    key: 'rental_depreciation',
    group: 'taxes',
    type: 'amount',
    label: 'Abschreibung der vermieteten Gebäude im Jahr',
    hint: 'Keine: 0.',
    used_in: 'Anlage ZVE Zeile 12, § 7 EStG',
    when: body((b) => b.rent),
  },
  {
    key: 'rental_special',
    group: 'year',
    type: 'yes_no',
    label:
      'Vermietet ihr an eine Firma, die ihr selbst beherrscht, oder handelt ihr mit Grundstücken?',
    used_in: '§ 15, § 21 EStG',
    when: body((b) => b.rent),
  },
  {
    key: 'body_tax_requested',
    group: 'taxes',
    type: 'yes_no',
    label: 'Will das Finanzamt für dieses Jahr eine Steuererklärung?',
    hint: 'Eine Aufforderung per Brief genügt.',
    used_in: 'KSt 1, § 149 Abs. 1 AO',
    when: body(),
  },
  {
    key: 'purpose_report',
    group: 'year',
    type: 'text',
    label: 'Was habt ihr im Jahr für den Stiftungszweck getan?',
    hint: 'Ein paar Sätze für die Jahresrechnung.',
    used_in: 'Jahresrechnung',
    when: foundation,
  },
  {
    key: 'endowment_amount',
    group: 'year',
    type: 'amount',
    label: 'Grundstockvermögen am Jahresende',
    hint: 'Das Vermögen, das die Stiftung dauerhaft behalten muss.',
    used_in: 'Jahresrechnung, § 83c BGB',
    when: body((b) => !b.members && !b.endowment_booked),
  },
  {
    key: 'endowment_reduced',
    group: 'year',
    type: 'yes_no',
    label: 'Ist das Grundstockvermögen kleiner geworden?',
    detail: 'Warum, und wie wird es wieder aufgefüllt?',
    used_in: 'Jahresrechnung, § 83c BGB',
    when: foundation,
  },
  {
    key: 'supervision_state',
    group: 'company',
    type: 'choice',
    label: 'Welches Land beaufsichtigt die Stiftung?',
    options: FEDERAL_STATES.map(({ key, label }) => ({ value: key, label })),
    used_in: 'Frist der Stiftungsaufsicht',
    when: body((b) => !b.members && !b.state_known),
  },
  {
    key: 'supervision_requested',
    group: 'company',
    type: 'yes_no',
    label: 'Will die Stiftungsaufsicht die Jahresrechnung sehen?',
    hint: 'Nach dem Gesetz eures Landes muss sie das verlangen.',
    used_in: 'Stiftungsaufsicht',
    when: body((b) => b.supervision === 'request'),
  },
  {
    key: 'supervision_due',
    group: 'company',
    type: 'date',
    label: 'Andere Frist der Stiftungsaufsicht',
    hint: 'Nur wenn Satzung oder Behörde einen anderen Tag nennen.',
    used_in: 'Stiftungsaufsicht',
    optional: true,
    when: body((b) => b.supervision !== null),
  },
  {
    key: 'beneficiary_payments',
    group: 'year',
    type: 'amount',
    label: 'Zahlungen an Begünstigte im Jahr',
    hint: 'Voller Betrag vor Abzug der Steuer. Keine: 0.',
    used_in: 'Kapitalertragsteuer, § 43 Abs. 1 Nr. 7a EStG',
    when: body((b) => b.family),
  },
  {
    key: 'beneficiaries_abroad',
    group: 'year',
    type: 'yes_no',
    label: 'Leben Empfänger im Ausland?',
    used_in: 'Kapitalertragsteuer',
    when: body((b) => b.payments),
  },
  {
    key: 'beneficiary_tax',
    group: 'taxes',
    type: 'choice',
    label: 'Ist die Kapitalertragsteuer auf diese Zahlungen angemeldet?',
    hint: 'Sie ist bis zum 10. des nächsten Monats fällig (§ 44 Abs. 1 EStG).',
    options: [
      { value: 'declared', label: 'Ja, angemeldet und bezahlt' },
      { value: 'open', label: 'Noch nicht' },
      { value: 'unclear', label: 'Unklar, ob sie anfällt' },
    ],
    used_in: 'Kapitalertragsteuer-Anmeldung',
    when: body((b) => b.payments),
  },
  {
    key: 'replacement_tax_date',
    group: 'taxes',
    type: 'date',
    label: 'Nächster Stichtag der Erbersatzsteuer',
    hint: 'Alle 30 Jahre ab dem Tag, an dem das erste Vermögen übertragen wurde.',
    used_in: '§ 1 Abs. 1 Nr. 4, § 9 Abs. 1 Nr. 4 ErbStG',
    when: body((b) => b.family),
  },
];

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
  shared('tax_statement', (c) => c.trade_tax || !!c.body, {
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
    when: (c) => (c.charitable && c.taxable_body) || !!c.body?.business,
  },
  {
    key: 'business_depreciation',
    group: 'taxes',
    type: 'amount',
    label: 'Abschreibung, die auf den wirtschaftlichen Betrieb entfällt',
    hint: 'Anteil der gebuchten Abschreibung. Keine: 0.',
    used_in: 'Anlage EÜR Zeile 34',
    when: (c) =>
      ((c.charitable && c.taxable_body) || !!c.body?.business) &&
      c.depreciation,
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
  ...BODY_QUESTIONS,
  shared(
    'corporate_loss_carryforward',
    (c) => (c.taxable_body || !!c.body) && later(c),
  ),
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
