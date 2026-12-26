import type { AssetScheduleRow } from './asset-schedule';
import { lineTarget, type AppropriationKind } from './skr04';
import type {
  AccountBalance,
  AccountShare,
  AnnualStatements,
} from './statements';
import {
  accountPosition,
  EQUITY_POSITIONS,
  POSITIONS,
  TAXONOMY_VERSION,
  TAXONOMY_YEARS,
  VAT_POSITIONS,
  type MappingOptions,
} from './taxonomy';

/** Import files for myebilanz BASIS (INI and CSV) as described in its manual.
 * The program sends them with the ELSTER certificate of the user; OpenFibu
 * sends nothing. */

export const EBILANZ_FORMAT_VERSION = 'myebilanz-basis-6.9-v1';

export interface EBilanzPerson {
  name: string;
  street: string;
  house_no: string;
  zip_code: string;
  city: string;
  country: string;
  phone: string;
  email: string;
}

export interface EBilanzCompany {
  name: string;
  street: string;
  house_no: string;
  zip_code: string;
  city: string;
  country: string;
  /** 13 digits, ELSTER form. */
  tax_number: string;
  /** Four digits. */
  tax_office_number: string;
  /** W-IdNr., empty if not assigned yet. */
  economic_id: string;
  business: string;
}

export interface EBilanzPeriod {
  /** Year in which the fiscal year ends. */
  year: number;
  from: string;
  to: string;
  previous: { from: string; to: string } | null;
}

export interface EBilanzInput {
  statements: AnnualStatements;
  balances: readonly AccountBalance[];
  period: EBilanzPeriod;
  company: EBilanzCompany;
  sender: EBilanzPerson | null;
  asset_schedule: readonly AssetScheduleRow[];
  /** Equity at the end of the previous year, in the first year the capital of
   * the opening balance sheet; null: not known. */
  previous_equity: number | null;
  /** Paid-in capital of the year beyond the opening balance sheet. */
  contributions: number;
  /** Number of deviations between commercial and tax balance sheet. */
  deviations: number | null;
  mapping: MappingOptions;
  /** Set for a corrected transmission. */
  corrected: boolean;
}

export interface EBilanzIssue {
  code: string;
  message: string;
  accounts?: AccountShare[];
}

export interface PositionAmount {
  id: string;
  label: string;
  amount: number;
  accounts: AccountShare[];
}

export interface EBilanzFiles {
  format_version: string;
  taxonomy: string;
  ini: string;
  csv: string;
  csv_name: string;
  positions: PositionAmount[];
  issues: EBilanzIssue[];
}

/** Pseudo account of the program for the result of the income statement. */
const RESULT = '0';
const CARRY_PROFIT = { number: '2970', name: 'Gewinnvortrag vor Verwendung' };
const CARRY_LOSS = { number: '2978', name: 'Verlustvortrag vor Verwendung' };

/** 1234.5 in minor units as "1234,50". */
const german = (minor: number): string => {
  const cents = Math.round(minor / 100);
  const abs = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
};
const direct = (minor: number) => `"[${german(minor)}]"`;

const REPLACEMENTS: Array<[RegExp, string]> = [
  [/[–—−]/g, '-'],
  [/["„“”«»]/g, "'"],
  [/[‚‘’]/g, "'"],
  [/€/g, 'EUR'],
  [/;/g, ','],
  [/[\r\n\t]+/g, ' '],
];
/** Only characters of Windows-1252 that the program accepts in names. */
export function plainText(value: string): string {
  let text = value;
  for (const [pattern, replacement] of REPLACEMENTS)
    text = text.replace(pattern, replacement);
  return text
    .normalize('NFC')
    .replace(/[^\x20-\x7e\xa1-\xff]/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
}
/** Values in the INI file, without its control characters. */
const iniText = (value: string) => plainText(value).replace(/[[\]=]/g, ' ');

/** plainText leaves only characters below 256, so Latin-1 is identical. */
export const encodeWindows1252 = (text: string): Buffer =>
  Buffer.from(text, 'latin1');

const personLine = (p: EBilanzPerson) =>
  [
    p.name,
    p.street,
    p.house_no,
    '',
    '',
    p.zip_code,
    p.city,
    p.country,
    p.phone,
    p.email,
  ]
    .map(iniText)
    .join(';');

const companyIssues = (company: EBilanzCompany): EBilanzIssue[] => {
  const issues: EBilanzIssue[] = [];
  const need = (ok: boolean, code: string, message: string) => {
    if (!ok) issues.push({ code, message });
  };
  need(!!company.name.trim(), 'company_name', 'Der Firmenname fehlt.');
  need(
    !!company.street.trim() &&
      !!company.house_no.trim() &&
      /^\d{5}$/.test(company.zip_code) &&
      !!company.city.trim(),
    'company_address',
    'Die Anschrift ist nicht vollständig (Straße, Hausnummer, PLZ, Ort).',
  );
  need(
    /^\d{13}$/.test(company.tax_number),
    'tax_number_13',
    'Die 13-stellige ELSTER-Steuernummer fehlt.',
  );
  need(
    /^\d{4}$/.test(company.tax_office_number),
    'tax_office_number',
    'Die vierstellige Nummer des Finanzamts fehlt.',
  );
  need(
    !!company.business.trim(),
    'business',
    'Der Gegenstand des Unternehmens fehlt.',
  );
  return issues;
};

interface Entry {
  /** Number in the two files. Every number stands there once, but an account
   * can belong to two positions, see `splitByPartner`. */
  file_number: string;
  account: AccountShare;
  /** Debit positive. */
  balance: number;
}

const section = (name: string, lines: readonly string[]) =>
  [`[${name}]`, ...lines, ''].join('\r\n');
const key = (position: string) => `de-gaap-ci:${position}`;

/** Balance sheet, income statement, use of the result, account balances,
 * asset schedule and comparison of the business assets of one year. */
export function annualEBilanz(input: EBilanzInput): EBilanzFiles {
  const { statements, period, company } = input;
  const issues = companyIssues(company);
  const issue = (code: string, message: string, accounts?: AccountShare[]) =>
    issues.push({ code, message, ...(accounts ? { accounts } : {}) });

  if (!TAXONOMY_YEARS.includes(period.year))
    issue(
      'taxonomy_year',
      `Für ${period.year} ist noch keine Taxonomie hinterlegt. Vorhanden: ${TAXONOMY_YEARS.join(', ')} mit Version ${TAXONOMY_VERSION}.`,
    );
  if (!input.sender)
    issue('sender', 'Wer sendet die E-Bilanz? Name und Anschrift fehlen.');
  if (input.deviations === null)
    issue(
      'deviations_unknown',
      'Gibt es Abweichungen zwischen Handelsbilanz und Steuerbilanz? Bitte beantworten.',
    );
  else if (input.deviations > 0)
    issue(
      'deviations_unsupported',
      'Die Steuerbilanz weicht ab. Die Datei mit steuerlicher Überleitung wird noch nicht erzeugt.',
    );

  const entries = new Map<string, Entry>();
  const vat: string[] = [];
  const carry: string[] = [];
  const appropriation: Array<{ number: string; use: AppropriationKind }> = [];
  const assigned = new Map<string, string[]>();
  const assign = (position: string, number: string) =>
    assigned.set(position, [...(assigned.get(position) ?? []), number]);
  const missing: AccountShare[] = [];
  const undecided: AccountShare[] = [];
  let bookedCarry = 0;

  for (const a of input.balances) {
    const target = lineTarget(a.number);
    const result =
      target?.kind === 'income' || target?.kind === 'appropriation';
    const balance = result ? a.closing - a.opening : a.closing;
    if (balance === 0) continue;
    const account = { number: a.number, name: a.name, amount: balance };
    const file_number = entries.has(a.number) ? `${a.number}0001` : a.number;
    entries.set(file_number, { file_number, account, balance });
    if (target?.kind === 'must_be_zero') continue;
    if (target?.kind === 'carry_forward') {
      carry.push(a.number);
      bookedCarry -= balance;
      continue;
    }
    const position = accountPosition(a.number, input.mapping);
    if (position.kind === 'vat') {
      vat.push(a.number);
      continue;
    }
    if (position.kind === 'none') {
      (position.reason === 'decision_needed' ? undecided : missing).push(
        account,
      );
      continue;
    }
    if (target?.kind === 'appropriation')
      appropriation.push({ number: a.number, use: target.use });
    const definition = POSITIONS.get(position.position)!;
    const natural = definition.balance === 'debit' ? balance : -balance;
    assign(
      natural < 0 && position.opposite ? position.opposite : position.position,
      file_number,
    );
  }
  if (missing.length)
    issue(
      'account_without_position',
      'Diese Konten gehören noch zu keiner Position der E-Bilanz.',
      missing,
    );
  if (undecided.length)
    issue(
      'account_decision',
      'Bei diesen Konten entscheidet die Buchung über die Position.',
      undecided,
    );
  if (statements.issues.length)
    issue('statements_open', 'Der Jahresabschluss hat noch offene Punkte.');

  // Results of earlier years without a carry-forward entry are shown on the
  // carry-forward account, as in every opening of a new year.
  const openCarry = statements.equity.carry_forward - bookedCarry;
  if (openCarry !== 0) {
    const target = openCarry > 0 ? CARRY_PROFIT : CARRY_LOSS;
    const existing = entries.get(target.number);
    const balance = (existing?.balance ?? 0) - openCarry;
    if (!carry.includes(target.number)) carry.push(target.number);
    entries.set(target.number, {
      file_number: target.number,
      account: {
        ...target,
        name: existing?.account.name ?? target.name,
        amount: balance,
      },
      balance,
    });
  }

  const sumOf = (numbers: readonly string[]) =>
    numbers.reduce((a, n) => a + (entries.get(n)?.balance ?? 0), 0);
  if (vat.length)
    assigned.set(sumOf(vat) >= 0 ? VAT_POSITIONS.debit : VAT_POSITIONS.credit, [
      ...(assigned.get(
        sumOf(vat) >= 0 ? VAT_POSITIONS.debit : VAT_POSITIONS.credit,
      ) ?? []),
      ...vat,
    ]);

  const used = statements.equity.after_appropriation;
  if (used) {
    assigned.set(EQUITY_POSITIONS.balance_profit, [
      RESULT,
      ...carry,
      ...appropriation.map((a) => a.number),
    ]);
    assigned.set(EQUITY_POSITIONS.use_net_income, [RESULT]);
    if (carry.length)
      assigned.set(
        statements.equity.carry_forward >= 0
          ? EQUITY_POSITIONS.use_profit_brought_forward
          : EQUITY_POSITIONS.use_loss_brought_forward,
        carry,
      );
  } else {
    assigned.set(EQUITY_POSITIONS.net_income, [RESULT]);
    if (carry.length) assigned.set(EQUITY_POSITIONS.carry_forward, carry);
  }

  const equity = statements.equity.total;
  const netIncome = statements.equity.net_income;
  const bvv: string[] = [];
  if (input.previous_equity === null)
    issue(
      'opening_equity',
      'Das Eigenkapital am Anfang des Geschäftsjahres ist nicht bekannt.',
    );
  else {
    const distributions =
      input.previous_equity + netIncome + input.contributions - equity;
    if (distributions < 0)
      issue(
        'equity_comparison',
        'Die Entwicklung des Eigenkapitals passt nicht zum Jahresergebnis.',
      );
    const bvvLine = (field: string, amount: number) =>
      bvv.push(`${key(`BVV.profitLoss.${field}`)}=${direct(amount)}`);
    bvvLine('assetsCurrentYear', equity);
    bvvLine('assetsPreviousYear.assets', input.previous_equity);
    if (distributions > 0) bvvLine('withdrawalDistrib', distributions);
    if (input.contributions !== 0) bvvLine('contribution', input.contributions);
  }

  const bal: string[] = [];
  for (const row of input.asset_schedule) {
    const position = accountPosition(row.account, input.mapping);
    if (position.kind !== 'position') continue;
    const field = (name: string, amount: number) => {
      if (amount !== 0)
        bal.push(`${key(position.position)}!${key(name)}=${direct(amount)}`);
    };
    field('grossCost.beginning', row.cost_start);
    field('gross.addition', row.additions);
    field('gross.release', row.disposals);
    field('accDepr.beginning', row.depreciation_start);
    field('accDepr.DeprPeriod.regular', row.depreciation_year);
    field('accDepr.release', row.depreciation_disposals);
    field('all_Prev_period', row.book_value_start);
  }
  const mergedBal = mergeAmounts(bal);

  const positions: PositionAmount[] = [...assigned]
    .filter(([id]) => !id.startsWith('incomeUse.') || used)
    .map(([id, numbers]) => {
      const definition = POSITIONS.get(id)!;
      const accounts = numbers.map((n) =>
        n === RESULT
          ? { number: n, name: 'Jahresergebnis', amount: -netIncome }
          : entries.get(n)!.account,
      );
      const debit = accounts.reduce((a, b) => a + b.amount, 0);
      return {
        id,
        label: definition.label,
        amount: (definition.balance === 'debit' ? debit : -debit) || 0,
        accounts,
      };
    });
  // Negative equity moves to the asset side; the counterpart keeps the sum of
  // the liabilities side right.
  const deficit = statements.equity.deficit;
  const deficitPositions =
    deficit > 0
      ? [EQUITY_POSITIONS.deficit_assets, EQUITY_POSITIONS.deficit_equity]
      : [];
  for (const id of deficitPositions)
    positions.push({
      id,
      label: POSITIONS.get(id)!.label,
      amount: deficit,
      accounts: [],
    });
  const totals = positionTotals(positions);
  if (
    totals.assets !== totals.liabilities ||
    totals.assets !== statements.totals.assets
  )
    issue(
      'position_totals',
      'Die Summe der Positionen stimmt nicht mit der Bilanz überein.',
    );
  if (totals.result !== netIncome)
    issue(
      'position_result',
      'Das Ergebnis aus den Positionen stimmt nicht mit der GuV überein.',
    );

  const rows = [...entries.values()].sort(
    (a, b) => Number(a.account.number) - Number(b.account.number),
  );
  const csvName = `openfibu-saldenliste-${period.year}.csv`;
  const ini = [
    section('magic', ['myebilanz=true']),
    generalSection(input.sender),
    csvSection(csvName),
    section('period', [
      `balSheetClosingDate=${period.to}`,
      `fiscalYearBegin=${period.from}`,
      `fiscalYearEnd=${period.to}`,
      `balSheetClosingDatePreviousYear=${period.previous?.to ?? 'nil'}`,
      `fiscalPreviousYearBegin=${period.previous?.from ?? 'nil'}`,
      `fiscalPreviousYearEnd=${period.previous?.to ?? 'nil'}`,
      `reportPeriodBegin=${period.from}`,
      `reportPeriodEnd=${period.to}`,
    ]),
    section('report', [
      'reportType=JA',
      'reportStatus=E',
      `revisionStatus=${input.corrected ? 'B' : 'E'}`,
      `reportElements=GuV,-GuVMicroBilG,B,-SGE,KS,-STU,-EB,${used ? '' : '-'}EV,-SGEP,-KKE,${mergedBal.length ? '' : '-'}BAL,-SGEB,BVV,-SA,-AV`,
      'statementType=E',
      'statementTypeTax=-GHB',
      `incomeStatementendswithBalProfit=${used}`,
      ...REPORT_CONSTANTS,
    ]),
    companySection(company),
    section('xbrl', [
      ...positions.map(
        (p) =>
          `${key(p.id)}=${p.accounts.length ? assigned.get(p.id)!.join(',') : direct(p.amount)}`,
      ),
      ...bvv,
    ]),
    ...(mergedBal.length ? [section('bal', mergedBal)] : []),
    section('ini', ['AutoSum=1']),
  ].join('\r\n');

  return {
    format_version: EBILANZ_FORMAT_VERSION,
    taxonomy: TAXONOMY_VERSION,
    ini,
    csv: csvOf(rows),
    csv_name: csvName,
    positions,
    issues,
  };
}

/** Opening balance sheet of the first fiscal year as a report of its own. */
export function openingEBilanz(input: {
  date: string;
  year: number;
  /** Balances at the end of the opening day. */
  balances: ReadonlyArray<{ number: string; name: string; balance: number }>;
  company: EBilanzCompany;
  sender: EBilanzPerson | null;
  mapping: MappingOptions;
  corrected?: boolean;
}): EBilanzFiles {
  const issues = companyIssues(input.company).filter(
    // The tax office number is enough as long as there is no tax number yet.
    (i) => i.code !== 'tax_number_13',
  );
  if (!TAXONOMY_YEARS.includes(input.year))
    issues.push({
      code: 'taxonomy_year',
      message: `Für ${input.year} ist noch keine Taxonomie hinterlegt.`,
    });
  if (!input.sender)
    issues.push({
      code: 'sender',
      message: 'Wer sendet die E-Bilanz? Name und Anschrift fehlen.',
    });
  const rows: Entry[] = [];
  const assigned = new Map<string, AccountShare[]>();
  const wrong: AccountShare[] = [];
  const vat: AccountShare[] = [];
  for (const a of input.balances) {
    if (a.balance === 0) continue;
    const account = { number: a.number, name: a.name, amount: a.balance };
    const file_number = rows.some((r) => r.file_number === a.number)
      ? `${a.number}0001`
      : a.number;
    rows.push({ file_number, account, balance: a.balance });
    const target = lineTarget(a.number);
    const position = accountPosition(a.number, input.mapping);
    if (position.kind === 'vat') {
      vat.push(account);
      continue;
    }
    if (
      position.kind !== 'position' ||
      (target?.kind !== 'balance' &&
        target?.kind !== 'uncalled_capital' &&
        target?.kind !== 'carry_forward')
    ) {
      wrong.push(account);
      continue;
    }
    const debit = POSITIONS.get(position.position)!.balance === 'debit';
    const natural = debit ? a.balance : -a.balance;
    const id =
      natural < 0 && position.opposite ? position.opposite : position.position;
    assigned.set(id, [...(assigned.get(id) ?? []), account]);
  }
  if (vat.length) {
    const id =
      vat.reduce((s, a) => s + a.amount, 0) >= 0
        ? VAT_POSITIONS.debit
        : VAT_POSITIONS.credit;
    assigned.set(id, [...(assigned.get(id) ?? []), ...vat]);
  }
  if (wrong.length)
    issues.push({
      code: 'account_without_position',
      message:
        'In die Eröffnungsbilanz gehören nur Bestandskonten mit einer Position.',
      accounts: wrong,
    });
  if (!rows.some((r) => r.account.number.startsWith('290')))
    issues.push({
      code: 'opening_capital',
      message: 'Am Eröffnungstag ist kein Stammkapital gebucht.',
    });
  const positions = [...assigned].map(([id, accounts]) => {
    const definition = POSITIONS.get(id)!;
    const debit = accounts.reduce((a, b) => a + b.amount, 0);
    return {
      id,
      label: definition.label,
      amount: (definition.balance === 'debit' ? debit : -debit) || 0,
      accounts,
    };
  });
  const totals = positionTotals(positions);
  if (totals.assets !== totals.liabilities)
    issues.push({
      code: 'position_totals',
      message: 'Aktiva und Passiva der Eröffnungsbilanz sind nicht gleich.',
    });
  const csvName = `openfibu-eroeffnungsbilanz-${input.date}.csv`;
  const ini = [
    section('magic', ['myebilanz=true']),
    generalSection(input.sender),
    csvSection(csvName),
    section('period', [
      `balSheetClosingDate=${input.date}`,
      `fiscalYearBegin=${input.date}`,
      'balSheetClosingDatePreviousYear=nil',
      'fiscalPreviousYearBegin=nil',
      'fiscalPreviousYearEnd=nil',
    ]),
    section('report', [
      'reportType=S',
      'reportStatus=E',
      `revisionStatus=${input.corrected ? 'B' : 'E'}`,
      'reportElements=-GuV,-GuVMicroBilG,-B,-SGE,KS,-STU,EB,-EV,-SGEP,-KKE,-BAL,-SGEB,-BVV,-SA,-AV',
      'statementType=EB',
      'statementTypeTax=-GHB',
      ...REPORT_CONSTANTS,
    ]),
    companySection(input.company),
    section(
      'xbrl',
      positions.map(
        (p) =>
          `${key(p.id)}=${p.accounts.map((a) => rows.find((r) => r.account === a)!.file_number).join(',')}`,
      ),
    ),
    section('ini', ['AutoSum=1']),
  ].join('\r\n');
  return {
    format_version: EBILANZ_FORMAT_VERSION,
    taxonomy: TAXONOMY_VERSION,
    ini,
    csv: csvOf(rows),
    csv_name: csvName,
    positions,
    issues,
  };
}

const REPORT_CONSTANTS = [
  'accountingStandard=HAOE',
  'specialAccountingStandard=K',
  'incomeStatementFormat=GKV',
  'consolidationRange=EA',
  `taxonomy=${TAXONOMY_VERSION}`,
  // The tax office needs the full income statement, also from the smallest.
  'MicroBilG=0',
];

const generalSection = (sender: EBilanzPerson | null) =>
  section(
    'general',
    sender
      ? [
          `Transferdatenlieferant=${personLine(sender)}`,
          `Nutzdatenlieferant=${personLine(sender)}`,
        ]
      : [],
  );

const csvSection = (name: string) =>
  section('csv', [
    `filename=${name}`,
    'delimiter=;',
    'fieldKto=1',
    'fieldValue=2',
    'fieldName=3',
    'fieldValueDebit=0',
    'fieldValueCredit=0',
    'fieldSH=0',
    'fieldXBRL=0',
  ]);

/** The key of the program for the legal form UG is not documented, so it is
 * selected in the program. */
const companySection = (c: EBilanzCompany) =>
  section('company', [
    `name=${iniText(c.name)}`,
    `street=${iniText(c.street)}`,
    `houseNo=${iniText(c.house_no)}`,
    `zipCode=${iniText(c.zip_code)}`,
    `city=${iniText(c.city)}`,
    `country=${iniText(c.country)}`,
    `ST13=${iniText(c.tax_number)}`,
    `STWID=${iniText(c.economic_id)}`,
    `BF4=${iniText(c.tax_office_number)}`,
    'incomeClassification=trade',
    `business=${iniText(c.business)}`,
  ]);

/** Account; balance (debit positive); name. No heading line. */
const csvOf = (rows: readonly Entry[]) =>
  rows
    .map(
      ({ file_number, account, balance }) =>
        `${file_number};${german(balance)};"${plainText(account.name) || `Konto ${account.number}`}"\r\n`,
    )
    .join('');

/** Two accounts of one position share the lines of the asset schedule. */
function mergeAmounts(lines: readonly string[]): string[] {
  const sums = new Map<string, number>();
  for (const line of lines) {
    const at = line.indexOf('="[');
    const cents = Number(line.slice(at + 3, -2).replace(',', ''));
    const name = line.slice(0, at);
    sums.set(name, (sums.get(name) ?? 0) + cents);
  }
  return [...sums].map(([name, cents]) => `${name}=${direct(cents * 100)}`);
}

/** Totals as the program adds them up from the positions. */
export function positionTotals(positions: readonly PositionAmount[]): {
  assets: number;
  liabilities: number;
  result: number;
} {
  let assets = 0;
  let liabilities = 0;
  let result = 0;
  for (const p of positions) {
    const debit = POSITIONS.get(p.id)!.balance === 'debit';
    if (p.id.startsWith('bs.ass.')) assets += debit ? p.amount : -p.amount;
    else if (p.id.startsWith('bs.eqLiab.'))
      liabilities += debit ? -p.amount : p.amount;
    else if (p.id.startsWith('is.')) result += debit ? -p.amount : p.amount;
  }
  return { assets, liabilities, result };
}
