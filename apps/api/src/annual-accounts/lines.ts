/** Statutory lines of balance sheet and income statement, § 266 Abs. 2 and 3,
 * § 275 Abs. 2 and 5 HGB. Keys are stable identifiers, labels follow the law. */

export type BalanceSide = 'assets' | 'liabilities';

export interface BalanceLineDefinition {
  key: string;
  side: BalanceSide;
  number: string;
  label: string;
  /** 1: letter, 2: Roman number, 3: Arabic number. */
  depth: 1 | 2 | 3;
  parent: string | null;
}

const line = (
  key: string,
  number: string,
  label: string,
): BalanceLineDefinition => {
  const parts = key.split('.');
  return {
    key,
    side: parts[0] === 'a' ? 'assets' : 'liabilities',
    number,
    label,
    depth: (parts.length - 1) as 1 | 2 | 3,
    parent: parts.length > 2 ? parts.slice(0, -1).join('.') : null,
  };
};

export const BALANCE_LINES: readonly BalanceLineDefinition[] = [
  line('a.A', 'A.', 'Anlagevermögen'),
  line('a.A.I', 'I.', 'Immaterielle Vermögensgegenstände'),
  line(
    'a.A.I.1',
    '1.',
    'Selbst geschaffene gewerbliche Schutzrechte und ähnliche Rechte und Werte',
  ),
  line(
    'a.A.I.2',
    '2.',
    'Entgeltlich erworbene Konzessionen, gewerbliche Schutzrechte und ähnliche Rechte und Werte sowie Lizenzen an solchen Rechten und Werten',
  ),
  line('a.A.I.3', '3.', 'Geschäfts- oder Firmenwert'),
  line('a.A.I.4', '4.', 'Geleistete Anzahlungen'),
  line('a.A.II', 'II.', 'Sachanlagen'),
  line(
    'a.A.II.1',
    '1.',
    'Grundstücke, grundstücksgleiche Rechte und Bauten einschließlich der Bauten auf fremden Grundstücken',
  ),
  line('a.A.II.2', '2.', 'Technische Anlagen und Maschinen'),
  line('a.A.II.3', '3.', 'Andere Anlagen, Betriebs- und Geschäftsausstattung'),
  line('a.A.II.4', '4.', 'Geleistete Anzahlungen und Anlagen im Bau'),
  line('a.A.III', 'III.', 'Finanzanlagen'),
  line('a.A.III.1', '1.', 'Anteile an verbundenen Unternehmen'),
  line('a.A.III.2', '2.', 'Ausleihungen an verbundene Unternehmen'),
  line('a.A.III.3', '3.', 'Beteiligungen'),
  line(
    'a.A.III.4',
    '4.',
    'Ausleihungen an Unternehmen, mit denen ein Beteiligungsverhältnis besteht',
  ),
  line('a.A.III.5', '5.', 'Wertpapiere des Anlagevermögens'),
  line('a.A.III.6', '6.', 'Sonstige Ausleihungen'),
  line('a.B', 'B.', 'Umlaufvermögen'),
  line('a.B.I', 'I.', 'Vorräte'),
  line('a.B.I.1', '1.', 'Roh-, Hilfs- und Betriebsstoffe'),
  line('a.B.I.2', '2.', 'Unfertige Erzeugnisse, unfertige Leistungen'),
  line('a.B.I.3', '3.', 'Fertige Erzeugnisse und Waren'),
  line('a.B.I.4', '4.', 'Geleistete Anzahlungen'),
  line('a.B.II', 'II.', 'Forderungen und sonstige Vermögensgegenstände'),
  line('a.B.II.1', '1.', 'Forderungen aus Lieferungen und Leistungen'),
  line('a.B.II.2', '2.', 'Forderungen gegen verbundene Unternehmen'),
  line(
    'a.B.II.3',
    '3.',
    'Forderungen gegen Unternehmen, mit denen ein Beteiligungsverhältnis besteht',
  ),
  // § 272 Abs. 1 Satz 3 HGB: shown separately among the receivables.
  line(
    'a.B.II.capital',
    '',
    'Eingeforderte, noch ausstehende Einlagen auf das gezeichnete Kapital',
  ),
  line('a.B.II.4', '4.', 'Sonstige Vermögensgegenstände'),
  line('a.B.III', 'III.', 'Wertpapiere'),
  line('a.B.III.1', '1.', 'Anteile an verbundenen Unternehmen'),
  line('a.B.III.2', '2.', 'Sonstige Wertpapiere'),
  line(
    'a.B.IV',
    'IV.',
    'Kassenbestand, Bundesbankguthaben, Guthaben bei Kreditinstituten und Schecks',
  ),
  line('a.C', 'C.', 'Rechnungsabgrenzungsposten'),
  line('a.D', 'D.', 'Aktive latente Steuern'),
  line('a.E', 'E.', 'Aktiver Unterschiedsbetrag aus der Vermögensverrechnung'),
  // § 268 Abs. 3 HGB, always last on the asset side.
  line('a.deficit', '', 'Nicht durch Eigenkapital gedeckter Fehlbetrag'),

  line('l.A', 'A.', 'Eigenkapital'),
  line('l.A.I', 'I.', 'Gezeichnetes Kapital'),
  line('l.A.II', 'II.', 'Kapitalrücklage'),
  line('l.A.III', 'III.', 'Gewinnrücklagen'),
  line('l.A.III.1', '1.', 'Gesetzliche Rücklage'),
  line(
    'l.A.III.2',
    '2.',
    'Rücklage für Anteile an einem herrschenden oder mehrheitlich beteiligten Unternehmen',
  ),
  line('l.A.III.3', '3.', 'Satzungsmäßige Rücklagen'),
  line('l.A.III.4', '4.', 'Andere Gewinnrücklagen'),
  line('l.A.IV', 'IV.', 'Gewinnvortrag/Verlustvortrag'),
  line('l.A.V', 'V.', 'Jahresüberschuss/Jahresfehlbetrag'),
  // § 268 Abs. 1 Satz 2 HGB: replaces IV. and V. after partial appropriation.
  line('l.A.profit', 'IV.', 'Bilanzgewinn/Bilanzverlust'),
  line('l.B', 'B.', 'Rückstellungen'),
  // Provisions and liabilities have Arabic numbers directly below the letter.
  {
    ...line(
      'l.B.1',
      '1.',
      'Rückstellungen für Pensionen und ähnliche Verpflichtungen',
    ),
    depth: 3,
  },
  { ...line('l.B.2', '2.', 'Steuerrückstellungen'), depth: 3 },
  { ...line('l.B.3', '3.', 'Sonstige Rückstellungen'), depth: 3 },
  line('l.C', 'C.', 'Verbindlichkeiten'),
  { ...line('l.C.1', '1.', 'Anleihen'), depth: 3 },
  {
    ...line('l.C.2', '2.', 'Verbindlichkeiten gegenüber Kreditinstituten'),
    depth: 3,
  },
  {
    ...line('l.C.3', '3.', 'Erhaltene Anzahlungen auf Bestellungen'),
    depth: 3,
  },
  {
    ...line('l.C.4', '4.', 'Verbindlichkeiten aus Lieferungen und Leistungen'),
    depth: 3,
  },
  {
    ...line(
      'l.C.5',
      '5.',
      'Verbindlichkeiten aus der Annahme gezogener Wechsel und der Ausstellung eigener Wechsel',
    ),
    depth: 3,
  },
  {
    ...line(
      'l.C.6',
      '6.',
      'Verbindlichkeiten gegenüber verbundenen Unternehmen',
    ),
    depth: 3,
  },
  {
    ...line(
      'l.C.7',
      '7.',
      'Verbindlichkeiten gegenüber Unternehmen, mit denen ein Beteiligungsverhältnis besteht',
    ),
    depth: 3,
  },
  { ...line('l.C.8', '8.', 'Sonstige Verbindlichkeiten'), depth: 3 },
  line('l.D', 'D.', 'Rechnungsabgrenzungsposten'),
  line('l.E', 'E.', 'Passive latente Steuern'),
];

export type IncomeKey =
  | '1'
  | '2'
  | '3'
  | '4'
  | '5a'
  | '5b'
  | '6a'
  | '6b'
  | '7a'
  | '7b'
  | '8'
  | '9'
  | '10'
  | '11'
  | '12'
  | '13'
  | '14'
  | '15'
  | '16'
  | '17';

export interface IncomeLineDefinition {
  key: string;
  number: string;
  label: string;
  /** Expenses are shown as positive numbers and subtracted. */
  sign: 1 | -1;
}

/** § 275 Abs. 2 HGB, total cost method. 15 and 17 are results. */
export const INCOME_LINES: ReadonlyArray<
  IncomeLineDefinition & { key: IncomeKey; heading?: string }
> = [
  { key: '1', number: '1.', label: 'Umsatzerlöse', sign: 1 },
  {
    key: '2',
    number: '2.',
    label:
      'Erhöhung oder Verminderung des Bestands an fertigen und unfertigen Erzeugnissen',
    sign: 1,
  },
  {
    key: '3',
    number: '3.',
    label: 'Andere aktivierte Eigenleistungen',
    sign: 1,
  },
  { key: '4', number: '4.', label: 'Sonstige betriebliche Erträge', sign: 1 },
  {
    key: '5a',
    number: '5. a)',
    heading: 'Materialaufwand',
    label:
      'Aufwendungen für Roh-, Hilfs- und Betriebsstoffe und für bezogene Waren',
    sign: -1,
  },
  {
    key: '5b',
    number: 'b)',
    label: 'Aufwendungen für bezogene Leistungen',
    sign: -1,
  },
  {
    key: '6a',
    number: '6. a)',
    heading: 'Personalaufwand',
    label: 'Löhne und Gehälter',
    sign: -1,
  },
  {
    key: '6b',
    number: 'b)',
    label:
      'Soziale Abgaben und Aufwendungen für Altersversorgung und für Unterstützung',
    sign: -1,
  },
  {
    key: '7a',
    number: '7. a)',
    heading: 'Abschreibungen',
    label:
      'Auf immaterielle Vermögensgegenstände des Anlagevermögens und Sachanlagen',
    sign: -1,
  },
  {
    key: '7b',
    number: 'b)',
    label:
      'Auf Vermögensgegenstände des Umlaufvermögens, soweit diese die in der Kapitalgesellschaft üblichen Abschreibungen überschreiten',
    sign: -1,
  },
  {
    key: '8',
    number: '8.',
    label: 'Sonstige betriebliche Aufwendungen',
    sign: -1,
  },
  { key: '9', number: '9.', label: 'Erträge aus Beteiligungen', sign: 1 },
  {
    key: '10',
    number: '10.',
    label:
      'Erträge aus anderen Wertpapieren und Ausleihungen des Finanzanlagevermögens',
    sign: 1,
  },
  {
    key: '11',
    number: '11.',
    label: 'Sonstige Zinsen und ähnliche Erträge',
    sign: 1,
  },
  {
    key: '12',
    number: '12.',
    label:
      'Abschreibungen auf Finanzanlagen und auf Wertpapiere des Umlaufvermögens',
    sign: -1,
  },
  {
    key: '13',
    number: '13.',
    label: 'Zinsen und ähnliche Aufwendungen',
    sign: -1,
  },
  {
    key: '14',
    number: '14.',
    label: 'Steuern vom Einkommen und vom Ertrag',
    sign: -1,
  },
  { key: '15', number: '15.', label: 'Ergebnis nach Steuern', sign: 1 },
  { key: '16', number: '16.', label: 'Sonstige Steuern', sign: -1 },
  {
    key: '17',
    number: '17.',
    label: 'Jahresüberschuss/Jahresfehlbetrag',
    sign: 1,
  },
];

/** § 275 Abs. 5 HGB, for the smallest corporations. */
export const MICRO_INCOME_LINES: ReadonlyArray<
  IncomeLineDefinition & { from: IncomeKey[] }
> = [
  { key: 'm1', number: '1.', label: 'Umsatzerlöse', sign: 1, from: ['1'] },
  {
    key: 'm2',
    number: '2.',
    label: 'Sonstige Erträge',
    sign: 1,
    // Lines 2 and 3 are income in the sense of § 275 Abs. 2 HGB; a decrease in
    // inventory is added to other expenses instead (see microIncome).
    from: ['2', '3', '4', '9', '10', '11'],
  },
  {
    key: 'm3',
    number: '3.',
    label: 'Materialaufwand',
    sign: -1,
    from: ['5a', '5b'],
  },
  {
    key: 'm4',
    number: '4.',
    label: 'Personalaufwand',
    sign: -1,
    from: ['6a', '6b'],
  },
  {
    key: 'm5',
    number: '5.',
    label: 'Abschreibungen',
    sign: -1,
    from: ['7a', '7b', '12'],
  },
  {
    key: 'm6',
    number: '6.',
    label: 'Sonstige Aufwendungen',
    sign: -1,
    from: ['8', '13'],
  },
  { key: 'm7', number: '7.', label: 'Steuern', sign: -1, from: ['14', '16'] },
  {
    key: 'm8',
    number: '8.',
    label: 'Jahresüberschuss/Jahresfehlbetrag',
    sign: 1,
    from: ['17'],
  },
];
