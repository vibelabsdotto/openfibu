import { toMinor } from '../money';
import {
  hasOwners,
  hasPartners,
  hasShares,
  isCorporateTaxed,
  isDirect,
  paysTradeTax,
  type ClosingTraits,
} from './traits';

/** Facts that no booking contains. Every question names the form line or rule
 * that needs it. An open question stays open: there is no default answer. */
export const QUESTIONS_VERSION = 'closing-questions-v1';

export type AnswerValue = string | number | boolean;
export type Answers = Readonly<Record<string, AnswerValue>>;

export type QuestionType =
  'yes_no' | 'amount' | 'text' | 'date' | 'number' | 'choice';
export type QuestionGroup =
  'company' | 'shareholders' | 'year' | 'taxes' | 'notes';

export const QUESTION_GROUPS: Record<QuestionGroup, string> = {
  company: 'Angaben für das Finanzamt',
  shareholders: 'Gesellschafter und Verträge',
  year: 'Was im Jahr passiert ist',
  taxes: 'Steuern und Bescheide',
  notes: 'Angaben unter der Bilanz',
};

/** What decides whether a question matters for this fiscal year. */
export interface QuestionContext {
  /** Properties of the company; a question asks for them, never for a form. */
  traits: ClosingTraits;
  /** Partners whose share of the profit the tax office assesses. */
  partners: ReadonlyArray<{ id: string; name: string }>;
  /** Remuneration of partners is booked as an expense (6028). */
  partner_remuneration: boolean;
  /** null: the number of employees is not answered yet. */
  size: 'micro' | 'small' | 'medium' | 'large' | null;
  /** A charitable body with income above the limit of § 64 Abs. 3 AO. */
  taxable_business: boolean;
  founding_year: boolean;
  loss: boolean;
  donations: boolean;
  capital_yields_tax: boolean;
  property_tax: boolean;
  movable_rent: boolean;
  capital_reserve_added: boolean;
  ambiguous_accounts: readonly string[];
  /** The provision for closing costs still holds the previous year. */
  closing_provision: boolean;
  /** Advance VAT returns of these periods are not recorded here. */
  vat_periods_missing: readonly string[];
  /** Monthly returns with a permanent extension (§ 47 UStDV). */
  vat_special_prepayment: boolean;
}

export interface Question {
  key: string;
  group: QuestionGroup;
  type: QuestionType;
  label: string;
  hint?: string;
  /** Form line or rule that uses the answer. */
  used_in: string;
  /** Text that belongs to the answer yes. */
  detail?: string;
  options?: Array<{ value: string; label: string }>;
  pattern?: string;
  optional?: true;
  /** A refund is a negative amount. */
  signed?: true;
  when?: (context: QuestionContext) => boolean;
}

const later = (c: QuestionContext) => !c.founding_year;
/** Profit is taxed as a whole or in part at the company. */
const corporate = (c: QuestionContext) =>
  isCorporateTaxed(c.traits) && (!c.traits.charitable || c.taxable_business);
const trade = (c: QuestionContext) =>
  paysTradeTax(c.traits) && (!c.traits.charitable || c.taxable_business);
const taxed = (c: QuestionContext) =>
  !c.traits.charitable || c.taxable_business;
const shares = (c: QuestionContext) => hasShares(c.traits);
/** § 27 Abs. 1 and 7 KStG: corporations resident here that can pay out. */
const keepsContributionAccount = (c: QuestionContext) =>
  isCorporateTaxed(c.traits) &&
  !c.traits.foreign &&
  (hasOwners(c.traits) || c.traits.corporate_tax_option);
const partnership = (c: QuestionContext) =>
  hasPartners(c.traits) && !isCorporateTaxed(c.traits);
/** Notes under the balance sheet instead of an appendix, § 264 Abs. 1 Satz 5
 * HGB: micro corporations only. */
const appendix = (c: QuestionContext) =>
  c.traits.size_classes && c.size !== null && c.size !== 'micro';

const QUESTIONS: readonly Question[] = [
  {
    key: 'tax_number',
    group: 'company',
    type: 'text',
    label: 'Steuernummer mit 13 Stellen (ELSTER-Format)',
    hint: 'Auf dem Bescheid steht sie kürzer. Die lange Form beginnt mit der Nummer des Finanzamts.',
    pattern: '^\\d{13}$',
    used_in: 'E-Bilanz, alle Erklärungen',
  },
  {
    key: 'tax_office_number',
    group: 'company',
    type: 'text',
    label: 'Nummer des Finanzamts (4 Stellen)',
    hint: 'Das sind die ersten vier Stellen der 13-stelligen Steuernummer.',
    pattern: '^\\d{4}$',
    used_in: 'E-Bilanz',
  },
  {
    key: 'economic_id',
    group: 'company',
    type: 'text',
    label: 'Wirtschafts-Identifikationsnummer, falls vergeben',
    used_in: 'E-Bilanz, GewSt 1 A Zeile 1–20',
    optional: true,
  },
  {
    key: 'owner_tax_id',
    group: 'company',
    type: 'text',
    label: 'Steuer-ID des Inhabers (11 Stellen)',
    pattern: '^\\d{11}$',
    used_in: 'E-Bilanz',
    when: (c) => c.traits.capital === 'owner',
  },
  {
    key: 'business',
    group: 'company',
    type: 'text',
    label: 'Gegenstand des Unternehmens',
    hint: 'So wie im Gesellschaftsvertrag, in einem Satz.',
    used_in: 'E-Bilanz, GewSt 1 A Zeile 1–20',
  },
  {
    key: 'employees',
    group: 'company',
    type: 'number',
    label: 'Arbeitnehmer im Jahresdurchschnitt',
    hint: 'Durchschnitt der vier Quartalsenden: Zähle, wer am 31.3., 30.6., 30.9. und 31.12. beschäftigt war, und teile die Summe durch vier. Teilzeit zählt je Person voll. Azubis zählen nicht (§ 267 Abs. 5 HGB). Geschäftsführer und Vorstände zählen auch mit Anstellungsvertrag nicht (§ 5 Abs. 1 Satz 3 ArbGG). Für ein kurzes Jahr nennt das Gesetz keine eigene Rechnung: Nimm im Gründungsjahr den Durchschnitt der Quartalsenden seit der Gründung, sonst die letzten vier.',
    used_in: 'Größenklasse, § 267 Abs. 5 HGB',
    when: (c) => c.traits.size_classes,
  },
  {
    key: 'shareholders_changed',
    group: 'shareholders',
    type: 'yes_no',
    label:
      'Hat sich an Anteilen oder Anschriften der Gesellschafter etwas geändert?',
    detail: 'Was hat sich wann geändert?',
    used_in: 'KSt 1 Zeile 21a, Anlage WA Zeile 11–11g, GewSt 1 A Zeile 123–126',
    when: shares,
  },
  {
    key: 'loss_lost',
    group: 'shareholders',
    type: 'amount',
    label: 'Verlust, der durch einen Anteilsverkauf wegfällt',
    hint: 'Ohne Anteilsverkauf: 0.',
    used_in: 'Anlage Verluste Zeile 15, § 8c KStG',
    when: (c) => later(c) && shares(c) && corporate(c),
  },
  {
    key: 'voting_rights_differ',
    group: 'shareholders',
    type: 'yes_no',
    label: 'Weichen Stimmrechte von den Anteilen ab?',
    detail: 'Wie?',
    used_in: 'KSt 1 Zeile 26',
    when: shares,
  },
  {
    key: 'shareholder_contracts',
    group: 'shareholders',
    type: 'yes_no',
    label:
      'Gibt es neue oder geänderte Verträge mit Gesellschaftern oder Angehörigen?',
    hint: 'Zum Beispiel Gehalt, Miete oder Darlehen.',
    detail: 'Welche Verträge, ab wann, welcher Betrag?',
    used_in: 'Anlage WA Zeile 15',
    when: (c) => hasOwners(c.traits),
  },
  {
    key: 'hidden_distributions',
    group: 'shareholders',
    type: 'amount',
    label:
      'Wert der Vorteile für Gesellschafter, die ein Fremder nicht bekommen hätte',
    hint: 'Gab es keine: 0.',
    used_in: 'Anlage GK Zeile 75',
    when: (c) => corporate(c),
  },
  {
    key: 'private_on_company',
    group: 'year',
    type: 'yes_no',
    label: 'Wurde etwas Privates von der Firma bezahlt?',
    detail: 'Was, und auf welches Konto ist es gebucht?',
    used_in: 'Verrechnungskonto des Gesellschafters',
    when: (c) => !isDirect(c.traits),
  },
  {
    key: 'missing_receipts',
    group: 'year',
    type: 'yes_no',
    label:
      'Gab es Käufe, Verträge oder Zusagen ohne Beleg oder von privaten Konten?',
    detail: 'Welche, und wie sind sie gebucht?',
    used_in: 'Vollständigkeit, § 246 Abs. 1 HGB',
  },
  {
    key: 'doubtful_receivables',
    group: 'year',
    type: 'yes_no',
    label: 'Werden offene Forderungen wahrscheinlich nicht mehr bezahlt?',
    detail: 'Welche, und wie sind sie abgewertet?',
    used_in: '§ 253 Abs. 4 HGB',
  },
  {
    key: 'disputes',
    group: 'year',
    type: 'yes_no',
    label: 'Läuft oder droht ein Streit?',
    detail: 'Worum geht es, und welcher Betrag ist zurückgestellt?',
    used_in: 'Rückstellungen, § 249 HGB',
  },
  {
    key: 'assets_gone',
    group: 'year',
    type: 'yes_no',
    label: 'Wurden Geräte verkauft, verschrottet oder privat übernommen?',
    detail: 'Welche, und ist der Abgang gebucht?',
    used_in: 'Anlagevermögen',
  },
  {
    key: 'gifts',
    group: 'year',
    type: 'yes_no',
    label: 'Gab es Geschenke an Geschäftspartner?',
    detail: 'An wen, und stehen Geschenke über 50 € auf Konto 6620?',
    used_in: 'Anlage GK Zeile 90',
    when: taxed,
  },
  {
    key: 'planned_investments',
    group: 'year',
    type: 'yes_no',
    label: 'Soll ein Investitionsabzugsbetrag gebildet werden?',
    hint: 'Das geht für geplante Anschaffungen der nächsten drei Jahre.',
    detail: 'Wofür und in welcher Höhe?',
    used_in: '§ 7g EStG',
    when: taxed,
  },
  {
    key: 'relocation',
    group: 'year',
    type: 'yes_no',
    label: 'Gab es einen Umzug oder Betriebsstätten in mehreren Gemeinden?',
    detail: 'Welche Orte, ab wann?',
    used_in: 'GewSt 1 A Zeile 26–30, GewSt 1 D',
    when: trade,
  },
  {
    key: 'artists',
    group: 'year',
    type: 'yes_no',
    label:
      'Wurden Selbständige für Design, Text, Musik, Foto oder Video beauftragt?',
    detail: 'Wer, und wie hoch war die Summe?',
    used_in: 'Künstlersozialabgabe, § 24 Abs. 2 KSVG',
  },
  {
    key: 'partners_changed',
    group: 'shareholders',
    type: 'yes_no',
    label:
      'Ist jemand ein- oder ausgetreten oder hat sich ein Anteil geändert?',
    detail: 'Wer, wann, welcher Anteil?',
    used_in: 'Feststellungserklärung, § 10a Satz 4 und 5 GewStG',
    when: partnership,
  },
  {
    key: 'special_assets',
    group: 'shareholders',
    type: 'yes_no',
    label:
      'Nutzt die Firma Sachen, die einem Beteiligten selbst gehören, oder hatte er eigene Kosten für die Firma?',
    hint: 'Zum Beispiel sein Büro, sein Auto oder Zinsen für seine Einlage.',
    detail: 'Wer, und was genau?',
    used_in: 'Sonderbilanz, § 15 Abs. 1 Satz 1 Nr. 2 EStG',
    when: partnership,
  },
  {
    key: 'supplementary_balance',
    group: 'shareholders',
    type: 'yes_no',
    label:
      'Hat jemand seinen Anteil für mehr oder weniger als sein Kapitalkonto gekauft?',
    detail: 'Wer, wann, um wie viel wich der Preis ab?',
    used_in: 'Ergänzungsbilanz, § 24 UmwStG, § 15 Abs. 1 Satz 1 Nr. 2 EStG',
    when: partnership,
  },
  {
    key: 'private_use',
    group: 'year',
    type: 'yes_no',
    label: 'Wurde etwas aus dem Betrieb privat genutzt oder entnommen?',
    hint: 'Zum Beispiel Auto, Telefon oder Ware.',
    detail: 'Was, und wie ist es gebucht?',
    used_in: '§ 4 Abs. 1 Satz 2, § 6 Abs. 1 Nr. 4 EStG',
    when: (c) => isDirect(c.traits),
  },
  {
    key: 'exemption_notice',
    group: 'taxes',
    type: 'text',
    label: 'Letzter Bescheid über die Gemeinnützigkeit: Datum und Jahre',
    used_in: 'Anlage Gem, § 60a, § 63 Abs. 5 AO',
    when: (c) => c.traits.charitable,
  },
  {
    key: 'activity_report',
    group: 'taxes',
    type: 'yes_no',
    label: 'Liegt der Bericht über die Tätigkeit im Jahr vor?',
    detail: 'Datum des Berichts',
    used_in: 'Nachweis der Geschäftsführung, § 63 Abs. 3 AO',
    when: (c) => c.traits.charitable,
  },
  {
    key: 'economic_result',
    group: 'taxes',
    type: 'amount',
    label: 'Ergebnis des wirtschaftlichen Geschäftsbetriebs vor Steuern',
    hint: 'Nur der Teil, mit dem ihr am Markt auftretet. Ein Verlust mit Minus.',
    signed: true,
    used_in: 'Gewerbesteuer, § 2 Abs. 3 GewStG',
    when: (c) => c.traits.trade_tax === 'economic_only' && !c.traits.charitable,
  },
  {
    key: 'tax_statement',
    group: 'taxes',
    type: 'yes_no',
    label:
      'Willst du dem Finanzamt etwas erklären oder von seiner Auffassung abweichen?',
    detail: 'Text für das Finanzamt',
    used_in: 'KSt 1 Zeile 13, GewSt 1 A Zeile 21',
  },
  {
    key: 'cross_border_arrangement',
    group: 'taxes',
    type: 'yes_no',
    label:
      'Gibt es eine meldepflichtige grenzüberschreitende Steuergestaltung?',
    detail: 'Welche?',
    used_in: 'GewSt 1 A Zeile 22–25',
    when: trade,
  },
  {
    key: 'corporate_loss_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Verlustvortrag Körperschaftsteuer am Ende des Vorjahres',
    hint: 'Steht im letzten Feststellungsbescheid. Als positive Zahl eintragen.',
    used_in: 'Anlage Verluste Zeile 11',
    when: (c) => later(c) && corporate(c),
  },
  {
    key: 'trade_loss_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Verlustvortrag Gewerbesteuer am Ende des Vorjahres',
    hint: 'Steht im letzten Feststellungsbescheid. Als positive Zahl eintragen.',
    used_in: 'GewSt 1 A Zeile 129–142a',
    when: (c) => later(c) && trade(c),
  },
  {
    key: 'contribution_account',
    group: 'taxes',
    type: 'amount',
    label: 'Steuerliches Einlagekonto am Ende des Vorjahres',
    hint: 'Steht im letzten Feststellungsbescheid.',
    used_in: 'KSt 1 F Zeile 42, 43',
    when: (c) =>
      (later(c) || c.traits.corporate_tax_option) &&
      keepsContributionAccount(c),
  },
  {
    key: 'corporate_donation_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Spendenvortrag Körperschaftsteuer am Ende des Vorjahres',
    used_in: 'Anlage Z Zeile 1',
    when: (c) => later(c) && corporate(c),
  },
  {
    key: 'trade_donation_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Spendenvortrag Gewerbesteuer am Ende des Vorjahres',
    used_in: 'GewSt 1 A',
    when: (c) => later(c) && trade(c),
  },
  {
    key: 'corporate_loss_carryback',
    group: 'taxes',
    type: 'amount',
    label: 'Verlust, der ins Vorjahr zurückgetragen wird',
    hint: 'Ohne Antrag trägt das Finanzamt den Verlust zurück. Kein Rücktrag: 0.',
    used_in: 'Anlage Verluste Zeile 20',
    when: (c) => later(c) && corporate(c) && c.loss,
  },
  {
    key: 'confirmed_donations',
    group: 'taxes',
    type: 'amount',
    label: 'Spenden, für die eine Bestätigung vorliegt',
    used_in: 'Anlage Z Zeile 5, GewSt 1 A Zeile 92a–92d',
    when: (c) => c.donations && (corporate(c) || trade(c)),
  },
  {
    key: 'creditable_capital_yields_tax',
    group: 'taxes',
    type: 'amount',
    label: 'Kapitalertragsteuer laut Steuerbescheinigung der Bank',
    used_in: 'Anlage WA Zeile 2',
    when: (c) => c.capital_yields_tax && corporate(c),
  },
  {
    key: 'creditable_capital_yields_solidarity',
    group: 'taxes',
    type: 'amount',
    label:
      'Solidaritätszuschlag auf Kapitalertragsteuer laut Steuerbescheinigung',
    used_in: 'Anlage WA Zeile 3',
    when: (c) => c.capital_yields_tax && corporate(c),
  },
  {
    key: 'own_property_tax',
    group: 'taxes',
    type: 'amount',
    label: 'Grundsteuer für eigene Grundstücke der Gesellschaft',
    hint: 'Nur gemietete Räume: 0.',
    used_in: 'GewSt 1 A Zeile 87',
    when: (c) => c.property_tax && trade(c),
  },
  {
    key: 'electric_rent',
    group: 'taxes',
    type: 'amount',
    label: 'Davon Miete und Leasing für Elektrofahrzeuge und Fahrräder',
    hint: 'Gab es keine: 0.',
    used_in: 'GewSt 1 A Zeile 54',
    when: (c) => c.movable_rent && trade(c),
  },
  {
    key: 'contributions_paid',
    group: 'taxes',
    type: 'amount',
    label: 'Zuzahlungen in die Kapitalrücklage, die im Jahr geflossen sind',
    used_in: 'KSt 1 F Zeile 95',
    when: (c) => c.capital_reserve_added && keepsContributionAccount(c),
  },
  {
    key: 'account_6845',
    group: 'taxes',
    type: 'choice',
    label: 'Was ist auf Konto 6845 gebucht?',
    hint: 'Im SKR04 ist es für Werkzeuge und Kleingeräte. Hier heißt es „Nicht abzugsfähige Betriebsausgaben“.',
    options: [
      { value: 'deductible', label: 'Werkzeuge und Kleingeräte' },
      { value: 'not_deductible', label: 'Nicht abziehbare Ausgaben' },
    ],
    used_in: 'Anlage GK Zeile 90',
    when: (c) => c.ambiguous_accounts.includes('6845'),
  },
  {
    key: 'closing_costs',
    group: 'taxes',
    type: 'amount',
    label:
      'Kosten für Abschluss, Erklärungen und Hinterlegung, die noch nicht gebucht sind',
    hint: 'Zum Beispiel Programm und Gebühren. Daraus wird eine Rückstellung. Keine: 0.',
    used_in: 'Rückstellungen, § 249 Abs. 1 HGB, H 5.7 (4) EStH',
  },
  {
    key: 'closing_costs_released',
    group: 'taxes',
    type: 'amount',
    label:
      'Rückstellung für den Vorjahresabschluss, die verbraucht oder nicht mehr nötig ist',
    hint: 'Die Rechnungen dazu stehen als Kosten auf 6827. Dieser Betrag gleicht sie aus. Noch alles offen: 0.',
    used_in: 'Rückstellungen, § 249 Abs. 2 HGB',
    when: (c) => c.closing_provision,
  },
  {
    key: 'vat_advances_unfiled',
    group: 'taxes',
    type: 'amount',
    label:
      'Summe der Umsatzsteuer-Voranmeldungen, zu denen hier keine Meldung abgelegt ist',
    hint: 'Angemeldete Beträge, auch wenn nicht bezahlt. Eine Erstattung mit Minus.',
    signed: true,
    used_in: 'USt 2 A, Vorauszahlungssoll',
    when: (c) => c.vat_periods_missing.length > 0,
  },
  {
    key: 'vat_special_prepayment',
    group: 'taxes',
    type: 'amount',
    label: 'Sondervorauszahlung für die Dauerfristverlängerung',
    hint: 'Nur was nicht schon in einer Voranmeldung verrechnet ist. Sonst 0.',
    used_in: 'USt 2 A, Vorauszahlungssoll',
    when: (c) => c.vat_special_prepayment,
  },
  {
    key: 'liabilities_for_others',
    group: 'notes',
    type: 'yes_no',
    label:
      'Bürgt die Gesellschaft für jemanden oder hat sie Sicherheiten gegeben?',
    detail: 'Für wen, wofür, welcher Betrag?',
    used_in: '§ 251, § 268 Abs. 7 HGB',
  },
  {
    key: 'management_loans',
    group: 'notes',
    type: 'yes_no',
    label:
      'Hat die Geschäftsführung Vorschüsse oder Kredite von der Gesellschaft bekommen?',
    detail: 'Betrag, Zinssatz, Bedingungen, Rückzahlungen, Erlass',
    used_in: '§ 285 Nr. 9 Buchst. c HGB',
    when: (c) => c.traits.size_classes,
  },
  {
    key: 'appendix_ready',
    group: 'notes',
    type: 'yes_no',
    label: 'Ist der Anhang geschrieben?',
    hint: 'OpenFibu erstellt ihn noch nicht. Ohne ihn ist der Abschluss nicht vollständig.',
    used_in: '§ 264 Abs. 1, § 284 HGB',
    when: appendix,
  },
  {
    key: 'other_notes',
    group: 'notes',
    type: 'text',
    label: 'Weitere Angaben unter der Bilanz',
    hint: 'Nur wenn der Abschluss sonst kein zutreffendes Bild gibt.',
    used_in: '§ 264 Abs. 2 HGB',
    optional: true,
  },
];

/** The same question for a company without a balance sheet. */
export function sharedQuestion(key: string): Omit<Question, 'when'> {
  const found = QUESTIONS.find((q) => q.key === key);
  if (!found) throw new RangeError(`unknown_question:${key}`);
  const { when, ...question } = found;
  void when;
  return question;
}

/** Questions about one partner. The key ends with the id of the partner. */
const PARTNER_QUESTIONS = {
  special_result: {
    label: (name: string) =>
      `${name}: Ergebnis aus eigenen Sachen und Kosten für die Firma`,
    hint: 'Einnahmen minus Kosten laut Sonder- und Ergänzungsbilanz. Vergütungen auf Konto 6028 gehören nicht hierher.',
    used_in: 'Feststellungserklärung, § 15 Abs. 1 Satz 1 Nr. 2 EStG',
  },
  remuneration: {
    label: (name: string) =>
      `${name}: Vergütungen der Firma, die auf Konto 6028 stehen`,
    hint: 'Zum Beispiel Gehalt, Miete oder Zinsen. Zusammen ergeben sie den Saldo von 6028.',
    used_in: 'Feststellungserklärung, § 15 Abs. 1 Satz 1 Nr. 2 EStG',
  },
  tax_id: {
    label: (name: string) => `${name}: Steuer-ID oder Steuernummer`,
    hint: 'Steuer-ID mit 11 Stellen, Steuernummer mit 13 Stellen oder Wirtschafts-ID.',
    used_in: 'E-Bilanz, Feststellungserklärung',
  },
} as const;
export type PartnerQuestion = keyof typeof PARTNER_QUESTIONS;
export const partnerQuestionKey = (kind: PartnerQuestion, id: string) =>
  `${kind}:${id}`;
/** Steuer-ID, tax number in the ELSTER form or W-IdNr. */
const TAX_ID = '^(\\d{11}|\\d{13}|DE\\d{9}-\\d{5})$';
const PARTNER_KEY = new RegExp(
  `^(${Object.keys(PARTNER_QUESTIONS).join('|')}):[0-9a-f-]{36}$`,
);

export const partnerQuestion = (
  kind: PartnerQuestion,
  partner: { id: string; name: string },
): Question => ({
  key: partnerQuestionKey(kind, partner.id),
  group: 'shareholders',
  ...(kind === 'tax_id'
    ? { type: 'text' as const, pattern: TAX_ID }
    : { type: 'amount' as const, signed: true as const }),
  label: PARTNER_QUESTIONS[kind].label(partner.name),
  hint: PARTNER_QUESTIONS[kind].hint,
  used_in: PARTNER_QUESTIONS[kind].used_in,
});

function partnerQuestions(
  context: QuestionContext,
  answers: Answers,
): Question[] {
  if (!partnership(context)) return [];
  const kinds: PartnerQuestion[] = ['tax_id'];
  if (context.partner_remuneration) kinds.push('remuneration');
  if (
    yesNo(answers, 'special_assets') === true ||
    yesNo(answers, 'supplementary_balance') === true
  )
    kinds.push('special_result');
  return kinds.flatMap((kind) =>
    context.partners.map((p) => partnerQuestion(kind, p)),
  );
}

export const questionsFor = (
  context: QuestionContext,
  answers: Answers = {},
): Question[] => [
  ...QUESTIONS.filter(
    (q) =>
      (!q.when || q.when(context)) &&
      // The number of the tax office is part of the 13 digits.
      (q.key !== 'tax_office_number' ||
        !/^\d{13}$/.test(textOf(answers, 'tax_number'))),
  ),
  ...partnerQuestions(context, answers),
];

export const detailKey = (key: string): string => `${key}_detail`;

const known = (value: AnswerValue | undefined): value is AnswerValue =>
  value !== undefined && value !== '';

/** Answered completely; yes needs its explanation. */
export function answered(
  question: Omit<Question, 'when'>,
  answers: Answers,
): boolean {
  const value = answers[question.key];
  if (!known(value)) return question.optional === true;
  return !(
    question.type === 'yes_no' &&
    value === true &&
    question.detail &&
    !known(answers[detailKey(question.key)])
  );
}

export interface AnswerProblem {
  key: string;
  code: 'unknown_question' | 'wrong_type' | 'wrong_format';
  message: string;
}

/** Checks a set of answers before it is stored. */
export function answerProblems(
  answers: Answers,
  questions: ReadonlyArray<Omit<Question, 'when'>> = QUESTIONS,
): AnswerProblem[] {
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const details = new Set(
    questions.filter((q) => q.detail).map((q) => detailKey(q.key)),
  );
  const problems: AnswerProblem[] = [];
  const wrong = (key: string, message: string) =>
    problems.push({ key, code: 'wrong_type', message });
  for (const [key, value] of Object.entries(answers)) {
    if (details.has(key)) {
      if (typeof value !== 'string') wrong(key, 'Bitte einen Text eintragen.');
      continue;
    }
    if (PARTNER_KEY.test(key)) {
      if (key.startsWith('tax_id:')) {
        if (
          typeof value !== 'string' ||
          (value !== '' && !new RegExp(TAX_ID).test(value))
        )
          problems.push({
            key,
            code: 'wrong_format',
            message: 'Bitte die Steuer-ID ohne Leerzeichen eintragen.',
          });
        continue;
      }
      if (typeof value !== 'number' || !Number.isFinite(value))
        wrong(key, 'Bitte eine Zahl eintragen.');
      continue;
    }
    const q = byKey.get(key);
    if (!q) {
      problems.push({
        key,
        code: 'unknown_question',
        message: `Die Frage „${key}“ gibt es nicht.`,
      });
      continue;
    }
    if (value === '') continue;
    if (q.type === 'yes_no') {
      if (typeof value !== 'boolean') wrong(key, 'Bitte Ja oder Nein wählen.');
    } else if (q.type === 'amount' || q.type === 'number') {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (value < 0 && !q.signed)
      )
        wrong(
          key,
          q.signed
            ? 'Bitte eine Zahl eintragen.'
            : 'Bitte eine Zahl ab 0 eintragen.',
        );
    } else if (typeof value !== 'string') {
      wrong(key, 'Bitte einen Text eintragen.');
    } else if (
      (q.pattern && !new RegExp(q.pattern).test(value)) ||
      (q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) ||
      (q.options && !q.options.some((o) => o.value === value))
    )
      problems.push({
        key,
        code: 'wrong_format',
        message: `„${q.label}“ hat nicht das richtige Format.`,
      });
  }
  return problems;
}

export const amountOf = (answers: Answers, key: string): number | null => {
  const value = answers[key];
  return typeof value === 'number' ? toMinor(value) : null;
};
export const yesNo = (answers: Answers, key: string): boolean | null => {
  const value = answers[key];
  return typeof value === 'boolean' ? value : null;
};
export const textOf = (answers: Answers, key: string): string => {
  const value = answers[key];
  return typeof value === 'string' ? value.trim() : '';
};
