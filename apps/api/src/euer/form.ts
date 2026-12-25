import { toEur } from '../money';

/** Anlage EÜR 2026: BMF, 1.9.2026, IV C 6 - S 2142/00024/010/001 with
 * instructions. The file read for this mapping has the SHA-256
 * 03d3033acc5c5a126729e58743128596ae39193759c55b207872da9432b83a8f.
 * Another year gets its own mapping; line numbers change every year. */
const SOURCE_2026 = {
  title: 'Anlage EÜR 2026, BMF-Schreiben vom 1.9.2026',
  url: 'https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2026-09-01-anlage-EUER-2026.pdf?__blob=publicationFile&v=4',
};

interface LineRule {
  line: number;
  code: string;
  title: string;
  accounts: readonly string[];
  /** Accounts of the column "nicht abziehbar" (§ 4 Abs. 5 EStG). */
  rest?: readonly string[];
}

const INCOME_2026: readonly LineRule[] = [
  {
    line: 12,
    code: '111',
    title: 'Betriebseinnahmen als Kleinunternehmer',
    accounts: ['4185'],
  },
  {
    line: 15,
    code: '112',
    title: 'Umsatzsteuerpflichtige Betriebseinnahmen',
    accounts: ['4300', '4400', '4570', '4720', '4736', '4836'],
  },
  {
    line: 16,
    code: '103',
    title: 'Umsatzsteuerfreie und nicht umsatzsteuerbare Betriebseinnahmen',
    accounts: ['4100', '4120', '4336', '4840', '4970', '4975', '7000', '7100'],
  },
  {
    line: 17,
    code: '140',
    title: 'Vereinnahmte Umsatzsteuer',
    accounts: ['vat-received', '3801', '3806', '3837'],
  },
  {
    line: 18,
    code: '141',
    title: 'Vom Finanzamt erstattete Umsatzsteuer',
    accounts: [],
  },
  {
    line: 19,
    code: '102',
    title: 'Veräußerung oder Entnahme von Anlagevermögen',
    accounts: ['4845', '4849', '6885'],
  },
  {
    line: 20,
    code: '106',
    title: 'Private Kfz-Nutzung',
    accounts: ['4639', '4645'],
  },
  {
    line: 21,
    code: '108',
    title: 'Sonstige Sach-, Nutzungs- und Leistungsentnahmen',
    accounts: ['4640'],
  },
];

const EXPENSES_2026: readonly LineRule[] = [
  {
    line: 29,
    code: '100',
    title: 'Waren, Rohstoffe und Hilfsstoffe',
    accounts: ['5200', '5300', '5400', '5730', '5800'],
  },
  {
    line: 30,
    code: '110',
    title: 'Bezogene Fremdleistungen',
    accounts: ['5900'],
  },
  {
    line: 31,
    code: '120',
    title: 'Ausgaben für eigenes Personal',
    accounts: ['6020', '6024', '6027', '6100', '6110', '6120', '6130'],
  },
  {
    line: 32,
    code: '136',
    title: 'AfA auf Grundstücke und grundstücksgleiche Rechte',
    accounts: ['6221'],
  },
  {
    line: 33,
    code: '131',
    title: 'AfA auf immaterielle Wirtschaftsgüter',
    accounts: ['6226'],
  },
  {
    line: 34,
    code: '130',
    title: 'AfA auf bewegliche Wirtschaftsgüter',
    accounts: ['6220', '6222'],
  },
  {
    line: 37,
    code: '132',
    title: 'Geringwertige Wirtschaftsgüter',
    accounts: ['6260'],
  },
  {
    line: 39,
    code: '135',
    title: 'Restbuchwerte der ausgeschiedenen Anlagegüter',
    accounts: ['4855', '6895'],
  },
  {
    line: 40,
    code: '150',
    title: 'Miete und Pacht für Geschäftsräume',
    accounts: ['6310'],
  },
  {
    line: 42,
    code: '151',
    title: 'Sonstige Aufwendungen für betrieblich genutzte Grundstücke',
    accounts: ['6325', '6330', '6335', '6345', '7680'],
  },
  {
    line: 44,
    code: '280',
    title: 'Telekommunikation',
    accounts: ['6805', '6810'],
  },
  {
    line: 46,
    code: '281',
    title: 'Fortbildungskosten',
    accounts: ['6821'],
  },
  {
    line: 47,
    code: '194',
    title: 'Rechts- und Steuerberatung, Buchführung',
    accounts: ['6825', '6827', '6830'],
  },
  {
    line: 48,
    code: '222',
    title: 'Miete und Leasing für bewegliche Wirtschaftsgüter',
    accounts: ['6835'],
  },
  {
    line: 50,
    code: '223',
    title: 'Beiträge, Gebühren, Abgaben und Versicherungen',
    accounts: ['6400', '6420', '6430'],
  },
  {
    line: 51,
    code: '228',
    title: 'Laufende EDV-Kosten',
    accounts: ['6495'],
  },
  {
    line: 52,
    code: '229',
    title: 'Arbeitsmittel',
    accounts: ['6800', '6815', '6820'],
  },
  {
    line: 53,
    code: '226',
    title: 'Abfallbeseitigung und Entsorgung',
    accounts: ['6859'],
  },
  { line: 55, code: '224', title: 'Werbekosten', accounts: ['6600'] },
  {
    line: 57,
    code: '234',
    title: 'Übrige Schuldzinsen',
    accounts: ['7300', '7310', '7316', '7320'],
  },
  {
    line: 58,
    code: '185',
    title: 'Gezahlte abziehbare Vorsteuerbeträge',
    accounts: ['1400', '1401', '1406', '1407'],
  },
  {
    line: 59,
    code: '186',
    title: 'An das Finanzamt gezahlte Umsatzsteuer',
    accounts: [],
  },
  {
    line: 61,
    code: '183',
    title: 'Übrige unbeschränkt abziehbare Betriebsausgaben',
    accounts: ['6300', '6643', '6850', '6855', '6860', '6880', '6960', '7355'],
  },
  {
    line: 64,
    code: '175',
    title: 'Bewirtungsaufwendungen',
    accounts: ['6640'],
    rest: ['6644'],
  },
  {
    line: 68,
    code: '177',
    title: 'Sonstige beschränkt abziehbare Betriebsausgaben',
    accounts: ['6641'],
    rest: ['6845', '7610'],
  },
  {
    line: 70,
    code: '145',
    title: 'Kfz-Steuern, Versicherungen und Maut',
    accounts: ['6520', '7685'],
  },
  {
    line: 71,
    code: '146',
    title: 'Sonstige tatsächliche Fahrtkosten',
    accounts: ['6500', '6530', '6540', '6570', '6673'],
  },
];

/** Payments to and refunds from the tax office. */
export const VAT_OFFICE_ACCOUNTS = ['3820', '3830', '3840', '3841'];
/** Depreciation is an expense without a payment (§ 4 Abs. 3 Satz 3 EStG). */
export const DEPRECIATION_ACCOUNTS = [
  '6220',
  '6221',
  '6222',
  '6225',
  '6226',
  '6260',
];
/** Where the bookings of an account without a line belong. */
const OTHER_ACCOUNT: Readonly<Record<string, string>> = {
  '4200': '4400, 4300 oder 4185',
  '4960': 'das Konto der ursprünglichen Einnahme',
  '6028':
    '2100 bis 2179 als Entnahme. Den Betrag beim Gesellschafter als Vorab eintragen',
  '6225': '6221 für Gebäude oder 6222 für Fahrzeuge',
  '6630': '6600 für Werbung oder 6845, wenn nicht abziehbar',
};
/** What to do with accounts the form has no line for. */
export const openAccountsText = (
  open: ReadonlyArray<{ account: string; name: string }>,
): string =>
  `Ohne Zeile in der Anlage EÜR: ${open.map((a) => `${a.account} ${a.name}${OTHER_ACCOUNT[a.account] ? ` (umbuchen auf ${OTHER_ACCOUNT[a.account]})` : ''}`).join(', ')}. Buche sie auf ein Konto um, das nur eine Art von Einnahmen oder Ausgaben enthält.`;

interface Amount {
  account: string;
  name: string;
  amount: number;
}
export interface VatOfficeMovement {
  id: string;
  date: string;
  /** Positive: refund. */
  amount: number;
}
export interface EuerFormLine {
  line: number;
  code: string;
  title: string;
  section: 'income' | 'expense';
  /** Expenses are positive here, as on the form. */
  amount: number;
  amount_eur: string;
  not_deductible: number;
  accounts: string[];
}
export interface EuerForm {
  year: number;
  source: { title: string; url: string };
  lines: EuerFormLine[];
  /** Accounts without a certain line. The form is not complete with them. */
  open: Array<Amount & { amount_eur: string }>;
  income: number;
  expenses: number;
  result: number;
  notes: string[];
}

export const euerFormYear = (year: number) => year === 2026;

export function euerForm(input: {
  year: number;
  /** Signed cash effect: income positive, expense negative. */
  accounts: readonly Amount[];
  vat_office: { refunded: number; paid: number };
  /** § 19 UStG in the whole year. */
  small_business: boolean;
}): EuerForm | null {
  if (!euerFormYear(input.year)) return null;
  const amounts = new Map(input.accounts.map((a) => [a.account, a]));
  const used = new Set<string>(VAT_OFFICE_ACCOUNTS);
  const lines: EuerFormLine[] = [];
  const add = (
    rule: LineRule,
    section: 'income' | 'expense',
    amount: number,
    rest: number,
    accounts: string[],
  ) => {
    if (accounts.length === 0 || (amount === 0 && rest === 0)) return;
    lines.push({
      line: rule.line,
      code: rule.code,
      title: rule.title,
      section,
      amount,
      amount_eur: toEur(amount),
      not_deductible: rest,
      accounts,
    });
  };
  const take = (list: readonly string[], sign: 1 | -1) => {
    const found = list.filter((n) => amounts.has(n) && !used.has(n));
    found.forEach((n) => used.add(n));
    return {
      found,
      sum: found.reduce((a, n) => a + sign * amounts.get(n)!.amount, 0),
    };
  };
  for (const rule of INCOME_2026) {
    if (rule.line === 18) {
      add(rule, 'income', input.vat_office.refunded, 0, ['3820']);
      continue;
    }
    // A small business puts all its receipts except lines 18 to 22 in line 12.
    const accounts =
      rule.line === 12 && input.small_business
        ? INCOME_2026.filter((r) => [12, 15, 16].includes(r.line)).flatMap(
            (r) => r.accounts,
          )
        : rule.accounts;
    const { found, sum } = take(accounts, 1);
    add(rule, 'income', sum, 0, found);
  }
  for (const rule of EXPENSES_2026) {
    if (rule.line === 59) {
      add(rule, 'expense', input.vat_office.paid, 0, ['3820']);
      continue;
    }
    // Without input tax deduction the gross amount belongs to its own line.
    if (rule.line === 58 && input.small_business) continue;
    const main = take(rule.accounts, -1);
    const rest = take(rule.rest ?? [], -1);
    add(rule, 'expense', main.sum, rest.sum, [...main.found, ...rest.found]);
  }
  const open = input.accounts
    .filter((a) => !used.has(a.account) && a.amount !== 0)
    .map((a) => ({ ...a, amount_eur: toEur(a.amount) }));
  const total = (section: 'income' | 'expense') =>
    lines
      .filter((l) => l.section === section)
      .reduce((a, l) => a + l.amount, 0);
  const income = total('income');
  const expenses = total('expense');
  const meals = -(amounts.get('6640')?.amount ?? 0);
  const mealsRest = -(amounts.get('6644')?.amount ?? 0);
  const notes: string[] = [];
  // § 4 Abs. 5 Satz 1 Nr. 2 EStG; one cent is rounding.
  if (Math.abs((meals + mealsRest) * 0.3 - mealsRest) >= 100)
    notes.push(
      'Von der Bewirtung müssen 30 Prozent auf Konto 6644 stehen. Bitte umbuchen.',
    );
  return {
    year: input.year,
    source: SOURCE_2026,
    lines,
    open,
    income,
    expenses,
    result: income - expenses,
    notes,
  };
}

export interface TenDayNote {
  booking_id: string;
  date: string;
  amount: number;
  amount_eur: string;
  /** Year it belongs to if it was also due in these ten days. */
  belongs_to: number;
  message: string;
}

/** § 11 Abs. 1 Satz 2, Abs. 2 Satz 2 EStG: recurring payments up to ten days
 * after the turn of the year. A VAT payment only moves if it was also due in
 * these days (H 11 EStH); the weekend rule does not extend the ten days. The
 * journal does not say which month was paid, so this is a note, not a change. */
export function tenDayNotes(
  year: number,
  movements: readonly VatOfficeMovement[],
): TenDayNote[] {
  return movements
    .filter((m) =>
      [year, year + 1].some(
        (y) => m.date >= `${y}-01-01` && m.date <= `${y}-01-10`,
      ),
    )
    .map((m) => {
      const belongs = Number(m.date.slice(0, 4)) - 1;
      const kind = m.amount < 0 ? 'Zahlung' : 'Erstattung';
      return {
        booking_id: m.id,
        date: m.date,
        amount: m.amount,
        amount_eur: toEur(m.amount),
        belongs_to: belongs,
        message: `Diese ${kind} gehört ins Jahr ${belongs}, wenn sie bis zum 10. Januar fällig war (§ 11 EStG). Fällt der 10. Januar auf ein Wochenende, zählt trotzdem der 10. Januar.`,
      };
    });
}
