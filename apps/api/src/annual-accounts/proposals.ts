import type { TaxResult } from './taxes';

/** Closing entries as proposals for the normal booking path. Nothing here is
 * written: a person or an agent creates the draft and posts it. */

/** Costs that belong to another year, entered for the fiscal year. */
export interface Deferral {
  label: string;
  /** prepaid: expense of the next year; income: revenue of the next year. */
  side: 'prepaid' | 'income';
  /** Expense or revenue account the amount is booked on. */
  account: string;
  /** Minor units. */
  amount: number;
}

export interface BookedEntry {
  id: string;
  status: string;
  amount: number;
  /** Draft written elsewhere, e.g. with the use of the result. */
  elsewhere?: boolean;
}

export interface BookingProposal {
  key: string;
  /** Work list item that asks for it. */
  item: string;
  title: string;
  reason: string;
  date: string;
  debit: string;
  credit: string;
  amount: number;
  document_number: string;
  /** Account that does not exist in the chart yet. */
  new_accounts: Array<{ number: string; name: string }>;
  /** waiting: another step comes first; draft: created, not posted. */
  status: 'open' | 'waiting' | 'draft';
  note?: string;
  /** The draft has another amount and must go first. */
  differs?: boolean;
  /** Only the lock of this month holds it up. */
  locked_period?: string;
  booking_id?: string;
}

/** Accounts of the SKR04 the entries need and the seed chart may lack. */
export const ENTRY_ACCOUNTS: Record<string, string> = {
  '1435': 'Forderungen aus Gewerbesteuerüberzahlungen',
  '1450': 'Körperschaftsteuerrückforderung',
  '1900': 'Aktive Rechnungsabgrenzung',
  '2930': 'Gesetzliche Rücklage',
  '3035': 'Gewerbesteuerrückstellung, § 4 Abs. 5b EStG',
  '3040': 'Körperschaftsteuerrückstellung',
  '3095': 'Rückstellungen für Abschluss- und Prüfungskosten',
  '3900': 'Passive Rechnungsabgrenzung',
  '6827': 'Abschluss- und Prüfungskosten',
  '7600': 'Körperschaftsteuer',
  '7608': 'Solidaritätszuschlag',
  '7610': 'Gewerbesteuer',
  '7630': 'Kapitalertragsteuer 25 %',
  '7633': 'Solidaritätszuschlag auf Kapitalertragsteuer',
  '7765': 'Einstellungen gesetzliche Rücklage',
};

/** Reserve the law or the articles demand for the year. */
export interface LegalReserve {
  required: number;
  booked: number;
  basis?: string;
}

/** Why the amount is what it is, by the law behind it. */
const RESERVE_REASONS: Record<string, string> = {
  '§ 150 Abs. 2 AktG':
    'Ein Zwanzigstel des Jahresüberschusses, vermindert um den Verlustvortrag, bis Rücklage und Kapitalrücklage zusammen ein Zehntel des Grundkapitals erreichen (§ 150 Abs. 2 AktG).',
  '§ 7 Nr. 2 GenG, Satzung':
    'Der Anteil am Jahresüberschuss, den die Satzung vorschreibt (§ 7 Nr. 2 GenG).',
};

export interface ProposalInput {
  year: number;
  /** See `FiscalYear.part`. */
  part?: number;
  from: string;
  to: string;
  chart: ReadonlySet<string>;
  /** Entries of the year by document number. */
  booked: ReadonlyMap<string, BookedEntry>;
  closing_costs: number | null;
  /** Used or superfluous part of the previous year's provision. */
  closing_costs_released: number | null;
  deferrals: readonly Deferral[];
  previous_deferrals: readonly Deferral[];
  taxes: TaxResult;
  /** null if the legal form has no such reserve. */
  reserve: LegalReserve | null;
  /** Everything before the taxes is done. */
  before_taxes_done: boolean;
}

/** Start of the document numbers of a closing. A second fiscal year in the same
 * calendar year has numbers of its own. */
export const closingPrefix = (range: { year: number; part?: number }): string =>
  `JA${range.year}${range.part ? `/${range.part + 1}` : ''}-`;

type Entry = Pick<
  BookingProposal,
  'key' | 'item' | 'title' | 'reason' | 'debit' | 'credit' | 'amount'
> & { date?: string; status?: 'open' | 'waiting'; note?: string };

/** null: the entry is booked.
 * `fixed`: fixed amounts are compared with the entry; computed ones already
 * shrink when the entry is posted. */
function proposed(
  input: Pick<ProposalInput, 'year' | 'part' | 'to' | 'chart' | 'booked'>,
  p: Entry,
  fixed: boolean,
): BookingProposal | null {
  const document_number = `${closingPrefix(input)}${p.key.toUpperCase()}`;
  const entry = input.booked.get(document_number);
  if (fixed && entry && entry.status !== 'draft' && entry.amount === p.amount)
    return null;
  const { date, status, ...rest } = p;
  const differs = fixed && entry && entry.status !== 'draft';
  return {
    ...rest,
    date: date ?? input.to,
    document_number,
    new_accounts: [p.debit, p.credit]
      .filter((n) => !input.chart.has(n))
      .map((number) => ({
        number,
        name: ENTRY_ACCOUNTS[number] ?? `Konto ${number}`,
      })),
    status:
      entry?.status === 'draft'
        ? 'draft'
        : differs
          ? 'waiting'
          : (status ?? 'open'),
    ...(differs
      ? {
          note: 'Gebucht ist ein anderer Betrag. Die alte Buchung stornieren, dann neu buchen.',
        }
      : {}),
    ...(entry?.status === 'draft' && entry.amount !== p.amount
      ? {
          differs: true,
          note: entry.elsewhere
            ? 'Ein Entwurf mit anderem Betrag steht schon, zum Beispiel aus Ergebnis verwenden. Bitte dort stornieren und neu anlegen.'
            : 'Der Entwurf hat einen anderen Betrag. Bitte löschen und neu anlegen.',
        }
      : entry?.status === 'draft' && entry.elsewhere
        ? {
            note: 'Steht schon als Entwurf, zum Beispiel aus Ergebnis verwenden. Nicht noch einmal buchen.',
          }
        : {}),
    ...(entry && (entry.status === 'draft' || differs)
      ? { booking_id: entry.id }
      : {}),
  };
}

/** Tax the bank kept back from interest, without a payment: interest counts
 * before tax, so the books take the income and the tax. */
export function withheldTaxProposals(
  input: Parameters<typeof proposed>[0],
  open: ReadonlyArray<{ account: string; interest: string; amount: number }>,
): BookingProposal[] {
  return open.flatMap(({ account, interest, amount }) => {
    const solidarity = account === '7633';
    const entry = proposed(
      input,
      {
        key: solidarity ? 'soli' : 'kapest',
        item: 'income_kinds',
        title: `Einbehaltene${solidarity ? 'r Solidaritätszuschlag' : ' Kapitalertragsteuer'} auf Zinsen`,
        reason:
          'Laut Steuerbescheinigung. Zinsen zählen vor Abzug der Steuer (§ 20 EStG).',
        debit: account,
        credit: interest,
        amount,
      },
      false,
    );
    return entry ? [entry] : [];
  });
}

export function bookingProposals(input: ProposalInput): BookingProposal[] {
  const { taxes } = input;
  const result: BookingProposal[] = [];
  const add = (p: Entry, fixed: boolean) => {
    const entry = proposed(input, p, fixed);
    if (entry) result.push(entry);
  };

  // Release what the previous year deferred.
  input.previous_deferrals.forEach((d, i) =>
    add(
      {
        key: `aufl-${i + 1}`,
        item: 'deferrals',
        title: `Abgrenzung des Vorjahres auflösen: ${d.label}`,
        reason: 'Der Betrag gehört wirtschaftlich in dieses Jahr (§ 250 HGB).',
        debit: d.side === 'prepaid' ? d.account : '3900',
        credit: d.side === 'prepaid' ? '1900' : d.account,
        amount: d.amount,
        date: input.from,
      },
      true,
    ),
  );
  input.deferrals.forEach((d, i) =>
    add(
      {
        key: `rap-${i + 1}`,
        item: 'deferrals',
        title: `Abgrenzung: ${d.label}`,
        reason:
          d.side === 'prepaid'
            ? 'Bezahlt, gehört aber ins nächste Jahr (§ 250 Abs. 1 HGB).'
            : 'Eingenommen, gehört aber ins nächste Jahr (§ 250 Abs. 2 HGB).',
        debit: d.side === 'prepaid' ? '1900' : d.account,
        credit: d.side === 'prepaid' ? d.account : '3900',
        amount: d.amount,
      },
      true,
    ),
  );
  if (input.closing_costs_released)
    add(
      {
        key: 'aufl-abschluss',
        item: 'provisions',
        title: 'Rückstellung für den Vorjahresabschluss auflösen',
        reason:
          'Die Kosten sind bezahlt oder fallen nicht mehr an (§ 249 Abs. 2 HGB).',
        debit: '3095',
        credit: '6827',
        amount: input.closing_costs_released,
      },
      true,
    );
  if (input.closing_costs)
    add(
      {
        key: 'rst-abschluss',
        item: 'provisions',
        title: 'Rückstellung für Abschluss und Steuererklärungen',
        reason:
          'Kosten für dieses Jahr, die erst später bezahlt werden (§ 249 Abs. 1 HGB, H 5.7 (4) EStH).',
        debit: '6827',
        credit: '3095',
        amount: input.closing_costs,
      },
      true,
    );

  const waiting = !input.before_taxes_done || taxes.missing.length > 0;
  const tax = (
    key: string,
    title: string,
    account: string,
    provision: string,
    claim: string,
    open: number | null,
  ) => {
    if (!open) return;
    add(
      {
        key,
        item: 'taxes',
        title,
        reason:
          open > 0
            ? 'Berechnete Steuer, die noch nicht gebucht ist.'
            : 'Es ist mehr gebucht als die berechnete Steuer. Der Rest ist eine Erstattung.',
        debit: open > 0 ? account : claim,
        credit: open > 0 ? provision : account,
        amount: Math.abs(open),
        ...(waiting
          ? {
              status: 'waiting' as const,
              note: 'Erst die offenen Punkte davor erledigen.',
            }
          : {}),
      },
      false,
    );
  };
  tax('gewst', 'Gewerbesteuer', '7610', '3035', '1435', taxes.to_book.trade);
  tax(
    'kst',
    'Körperschaftsteuer',
    '7600',
    '3040',
    '1450',
    taxes.to_book.corporate,
  );
  tax(
    'solz',
    'Solidaritätszuschlag',
    '7608',
    '3040',
    '1450',
    taxes.to_book.solidarity,
  );

  if (input.reserve !== null) {
    const open = input.reserve.required - input.reserve.booked;
    const taxesOpen =
      waiting ||
      [
        taxes.to_book.trade,
        taxes.to_book.corporate,
        taxes.to_book.solidarity,
      ].some((v) => v !== 0);
    if (open > 0)
      add(
        {
          key: 'ruecklage',
          item: 'reserve',
          title: 'Gesetzliche Rücklage',
          reason:
            RESERVE_REASONS[input.reserve.basis ?? ''] ??
            'Ein Viertel des Jahresüberschusses, vermindert um den Verlustvortrag (§ 5a Abs. 3 GmbHG).',
          debit: '7765',
          credit: '2930',
          amount: open,
          ...(taxesOpen
            ? {
                status: 'waiting' as const,
                note: waiting
                  ? 'Erst die offenen Punkte davor erledigen.'
                  : 'Erst die Steuern buchen. Sie ändern den Jahresüberschuss.',
              }
            : {}),
        },
        false,
      );
  }
  return result;
}
