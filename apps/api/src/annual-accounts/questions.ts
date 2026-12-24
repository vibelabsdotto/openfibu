import { toMinor } from '../money';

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

const QUESTIONS: readonly Question[] = [
  {
    key: 'tax_number',
    group: 'company',
    type: 'text',
    label: 'Steuernummer mit 13 Stellen (ELSTER-Format)',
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
    hint: 'Ohne Geschäftsführung, wenn sie nicht angestellt ist.',
    used_in: 'Größenklasse, § 267 Abs. 5 HGB',
  },
  {
    key: 'shareholders_changed',
    group: 'shareholders',
    type: 'yes_no',
    label:
      'Hat sich an Anteilen oder Anschriften der Gesellschafter etwas geändert?',
    detail: 'Was hat sich wann geändert?',
    used_in: 'KSt 1 Zeile 21a, Anlage WA Zeile 11–11g, GewSt 1 A Zeile 123–126',
  },
  {
    key: 'loss_lost',
    group: 'shareholders',
    type: 'amount',
    label: 'Verlust, der durch einen Anteilsverkauf wegfällt',
    hint: 'Ohne Anteilsverkauf: 0.',
    used_in: 'Anlage Verluste Zeile 15, § 8c KStG',
    when: later,
  },
  {
    key: 'voting_rights_differ',
    group: 'shareholders',
    type: 'yes_no',
    label: 'Weichen Stimmrechte von den Anteilen ab?',
    detail: 'Wie?',
    used_in: 'KSt 1 Zeile 26',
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
  },
  {
    key: 'hidden_distributions',
    group: 'shareholders',
    type: 'amount',
    label:
      'Wert der Vorteile für Gesellschafter, die ein Fremder nicht bekommen hätte',
    hint: 'Gab es keine: 0.',
    used_in: 'Anlage GK Zeile 75',
  },
  {
    key: 'private_on_company',
    group: 'year',
    type: 'yes_no',
    label: 'Wurde etwas Privates von der Firma bezahlt?',
    detail: 'Was, und auf welches Konto ist es gebucht?',
    used_in: 'Verrechnungskonto des Gesellschafters',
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
  },
  {
    key: 'planned_investments',
    group: 'year',
    type: 'yes_no',
    label: 'Soll ein Investitionsabzugsbetrag gebildet werden?',
    hint: 'Das geht für geplante Anschaffungen der nächsten drei Jahre.',
    detail: 'Wofür und in welcher Höhe?',
    used_in: '§ 7g EStG',
  },
  {
    key: 'relocation',
    group: 'year',
    type: 'yes_no',
    label: 'Gab es einen Umzug oder Betriebsstätten in mehreren Gemeinden?',
    detail: 'Welche Orte, ab wann?',
    used_in: 'GewSt 1 A Zeile 26–30, GewSt 1 D',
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
  },
  {
    key: 'corporate_loss_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Verlustvortrag Körperschaftsteuer am Ende des Vorjahres',
    hint: 'Steht im letzten Feststellungsbescheid. Als positive Zahl eintragen.',
    used_in: 'Anlage Verluste Zeile 11',
    when: later,
  },
  {
    key: 'trade_loss_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Verlustvortrag Gewerbesteuer am Ende des Vorjahres',
    hint: 'Steht im letzten Feststellungsbescheid. Als positive Zahl eintragen.',
    used_in: 'GewSt 1 A Zeile 129–142a',
    when: later,
  },
  {
    key: 'contribution_account',
    group: 'taxes',
    type: 'amount',
    label: 'Steuerliches Einlagekonto am Ende des Vorjahres',
    hint: 'Steht im letzten Feststellungsbescheid.',
    used_in: 'KSt 1 F Zeile 42, 43',
    when: later,
  },
  {
    key: 'corporate_donation_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Spendenvortrag Körperschaftsteuer am Ende des Vorjahres',
    used_in: 'Anlage Z Zeile 1',
    when: later,
  },
  {
    key: 'trade_donation_carryforward',
    group: 'taxes',
    type: 'amount',
    label: 'Spendenvortrag Gewerbesteuer am Ende des Vorjahres',
    used_in: 'GewSt 1 A',
    when: later,
  },
  {
    key: 'corporate_loss_carryback',
    group: 'taxes',
    type: 'amount',
    label: 'Verlust, der ins Vorjahr zurückgetragen wird',
    hint: 'Ohne Antrag trägt das Finanzamt den Verlust zurück. Kein Rücktrag: 0.',
    used_in: 'Anlage Verluste Zeile 20',
    when: (c) => later(c) && c.loss,
  },
  {
    key: 'confirmed_donations',
    group: 'taxes',
    type: 'amount',
    label: 'Spenden, für die eine Bestätigung vorliegt',
    used_in: 'Anlage Z Zeile 5, GewSt 1 A Zeile 92a–92d',
    when: (c) => c.donations,
  },
  {
    key: 'creditable_capital_yields_tax',
    group: 'taxes',
    type: 'amount',
    label: 'Kapitalertragsteuer laut Steuerbescheinigung der Bank',
    used_in: 'Anlage WA Zeile 2',
    when: (c) => c.capital_yields_tax,
  },
  {
    key: 'creditable_capital_yields_solidarity',
    group: 'taxes',
    type: 'amount',
    label:
      'Solidaritätszuschlag auf Kapitalertragsteuer laut Steuerbescheinigung',
    used_in: 'Anlage WA Zeile 3',
    when: (c) => c.capital_yields_tax,
  },
  {
    key: 'own_property_tax',
    group: 'taxes',
    type: 'amount',
    label: 'Grundsteuer für eigene Grundstücke der Gesellschaft',
    hint: 'Nur gemietete Räume: 0.',
    used_in: 'GewSt 1 A Zeile 87',
    when: (c) => c.property_tax,
  },
  {
    key: 'electric_rent',
    group: 'taxes',
    type: 'amount',
    label: 'Davon Miete und Leasing für Elektrofahrzeuge und Fahrräder',
    hint: 'Gab es keine: 0.',
    used_in: 'GewSt 1 A Zeile 54',
    when: (c) => c.movable_rent,
  },
  {
    key: 'contributions_paid',
    group: 'taxes',
    type: 'amount',
    label: 'Zuzahlungen in die Kapitalrücklage, die im Jahr geflossen sind',
    used_in: 'KSt 1 F Zeile 95',
    when: (c) => c.capital_reserve_added,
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

export const questionsFor = (context: QuestionContext): Question[] =>
  QUESTIONS.filter((q) => !q.when || q.when(context));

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
