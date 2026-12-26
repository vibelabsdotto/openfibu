import { DEBTOR_ACCOUNT_NUMBER } from '../invoices/invoice-math';
import { lineTarget, SKR04_LINES_VERSION } from './skr04';
import type { AccountBalance, AnnualStatements } from './statements';

/** § 246 Abs. 2 HGB: what one customer has paid too much is a debt and never
 * reduces what another customer still owes. The account stays as it is booked.
 * Only its share for partners on the other side is shown in the other line.
 * Pure functions, balances are debit minus credit in minor units. */
export const PARTNER_LINES_VERSION = 'skr04-2026-hgb-v2-partners';

/** One booking on a receivable or payable account. */
export interface PartnerEntry {
  account: string;
  date: string;
  amount: number;
  /** Contact of the entry, of its bank line or of its invoice. */
  contact: string | null;
  documents: string[];
  /** The entry this one belongs to, e.g. the net entry of its tax entry. */
  source: string;
}

/** Share of one account that belongs to partners on the other side. */
export interface PartnerShares {
  /** Account to balance, always on the unusual side of the account. */
  opposite: ReadonlyMap<string, number>;
  /** The same for entries without a contact, one sum per document. They stay
   * netted, because the partner behind them is not known. A payment and a
   * document over the same amount settle each other and are left out. */
  unassigned: ReadonlyMap<string, number>;
}

const TRADE_LINES = /^(a\.B\.II\.[123]|l\.C\.[467])$/;

/** Trade receivables and payables; allowances reduce what they belong to.
 * Every invoice books to the one account for all customers, while any other
 * personal account belongs to a single partner. */
export function isPartnerAccount(number: string): boolean {
  if (number.length !== 4 && number !== DEBTOR_ACCOUNT_NUMBER) return false;
  const target = lineTarget(number);
  return (
    target?.kind === 'balance' &&
    target.opposite !== undefined &&
    TRADE_LINES.test(target.line)
  );
}

const isReceivable = (number: string): boolean => {
  const target = lineTarget(number);
  return target?.kind === 'balance' && target.line.startsWith('a.');
};

export function partnerShares(
  entries: readonly PartnerEntry[],
  until: string,
): PartnerShares {
  const contactsOf = new Map<string, Set<string>>();
  for (const e of entries)
    if (e.contact)
      for (const d of e.documents) {
        const known = contactsOf.get(d) ?? new Set<string>();
        contactsOf.set(d, known.add(e.contact));
      }
  const contactOf = (e: PartnerEntry): string | null => {
    if (e.contact) return e.contact;
    // A payment belongs to the partner of the document it settles.
    const found = new Set(
      e.documents.flatMap((d) => [...(contactsOf.get(d) ?? [])]),
    );
    return found.size === 1 ? [...found][0] : null;
  };
  const known = new Map<string, Map<string, number>>();
  const unknown = new Map<string, Map<string, number>>();
  for (const e of entries) {
    if (e.date > until) continue;
    const contact = contactOf(e);
    const target = contact ? known : unknown;
    const sums = target.get(e.account) ?? new Map<string, number>();
    const key = contact ?? [...e.documents].sort()[0] ?? e.source;
    sums.set(key, (sums.get(key) ?? 0) + e.amount);
    target.set(e.account, sums);
  }
  const unusual = (
    groups: ReadonlyMap<string, Map<string, number>>,
    amounts: (sums: Map<string, number>) => number[],
  ) =>
    new Map(
      [...groups].flatMap(([account, sums]): Array<[string, number]> => {
        const receivable = isReceivable(account);
        const sum = amounts(sums)
          .filter((v) => (receivable ? v < 0 : v > 0))
          .reduce((a, b) => a + b, 0);
        return sum === 0 ? [] : [[account, sum]];
      }),
    );
  return {
    opposite: unusual(known, (sums) => [...sums.values()]),
    unassigned: unusual(unknown, (sums) => unsettled([...sums.values()])),
  };
}

/** Amounts without the pairs that cancel each other out. */
function unsettled(amounts: readonly number[]): number[] {
  const open: number[] = [];
  for (const amount of amounts) {
    const pair = open.indexOf(-amount);
    if (pair < 0) open.push(amount);
    else open.splice(pair, 1);
  }
  return open;
}

/** The same balances with the share of the other side in a row of its own. */
export function splitByPartner(
  balances: readonly AccountBalance[],
  opening: ReadonlyMap<string, number>,
  closing: ReadonlyMap<string, number>,
): AccountBalance[] {
  return balances.flatMap((a): AccountBalance[] => {
    const other = {
      opening: opening.get(a.number) ?? 0,
      closing: closing.get(a.number) ?? 0,
    };
    // An account that is on the other side as a whole is shown there anyway.
    if (other.closing === 0 || other.closing === a.closing) return [a];
    return [
      {
        ...a,
        opening: a.opening - other.opening,
        closing: a.closing - other.closing,
      },
      { number: a.number, name: oppositeName(a), ...other },
    ];
  });
}

export const oppositeName = (a: { number: string; name: string }): string =>
  `${a.name} (${isReceivable(a.number) ? 'Guthaben von Kunden' : 'Guthaben bei Lieferanten'})`;

/** Says in the version that a line holds shares of another account. Versions
 * without such a share stay as they were. */
export const linesVersion = (balances: readonly AccountBalance[]): string => {
  const numbers = balances.map((a) => a.number);
  return new Set(numbers).size === numbers.length
    ? SKR04_LINES_VERSION
    : PARTNER_LINES_VERSION;
};

/** Do both show the same trade receivables and payables? */
export const sameTradeLines = (
  a: Pick<AnnualStatements, 'assets' | 'liabilities'>,
  b: Pick<AnnualStatements, 'assets' | 'liabilities'>,
): boolean => {
  const amounts = (s: typeof a) =>
    [...s.assets, ...s.liabilities]
      .filter((l) => TRADE_LINES.test(l.key))
      .map((l) => `${l.key}:${l.amount}`)
      .join();
  return amounts(a) === amounts(b);
};
