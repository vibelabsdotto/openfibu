import {
  partnerAccounts,
  type PartnerAccountFacts,
} from '../legal-forms/accounts';
import { capitalNumbers } from './form-statements';

/** Kapitalkontenentwicklung: opening, deposits, withdrawals, result, closing
 * per partner. Pure function, minor units, capital positive. */

export interface CapitalPosting {
  date: string;
  account: string;
  counterparty: string | null;
  soll: number;
  haben: number;
}

export interface CapitalPartner extends PartnerAccountFacts {
  id: string | null;
  contribution: number;
  contribution_paid: number | null;
  liability_amount: number | null;
}

export interface CapitalColumns {
  opening: number;
  contributions: number;
  withdrawals: number;
  /** Remuneration for work, loans and leases (account 6028). */
  remuneration: number;
  result: number;
  closing: number;
}

export interface PartnerDevelopment {
  partner_id: string | null;
  name: string;
  role: string;
  accounts: string[];
  capital: CapitalColumns;
  /** Loans and current accounts, a debt towards the partner. */
  current: (CapitalColumns & { accounts: string[] }) | null;
  /** Share in the result of the year, on whatever account it stands. */
  result_share: number;
  hints: { code: string; message: string }[];
}

export interface CapitalDevelopment {
  partners: PartnerDevelopment[];
  total: CapitalColumns;
  /** Result of the year that no partner has yet. */
  undistributed: number;
  /** Partner accounts with bookings that belong to nobody. */
  unassigned: string[];
}

const EMPTY: CapitalColumns = {
  opening: 0,
  contributions: 0,
  withdrawals: 0,
  remuneration: 0,
  result: 0,
  closing: 0,
};
export const REMUNERATION_ACCOUNT = '6028';
const isResult = (number: string | null) => /^7[78]\d\d$/.test(number ?? '');
const isPartnerAccount = (number: string) =>
  /^2(?:0[0-2]|0[5-7]|[1-7]\d)\d$/.test(number);

export function capitalDevelopment(input: {
  from: string;
  to: string;
  /** Result of the fiscal year. */
  result: number;
  partners: readonly CapitalPartner[];
  /** Every posting on class 2 accounts up to `to`. */
  postings: readonly CapitalPosting[];
}): CapitalDevelopment {
  const known = new Set<string>();
  const columnsOf = (numbers: readonly string[]): CapitalColumns => {
    const own = new Set(numbers);
    const c = { ...EMPTY };
    for (const p of input.postings) {
      if (!own.has(p.account) || p.date > input.to) continue;
      const value = p.haben - p.soll;
      c.closing += value;
      if (p.date < input.from) c.opening += value;
      // A transfer between accounts of one partner moves nothing.
      else if (p.counterparty !== null && own.has(p.counterparty)) continue;
      else if (isResult(p.counterparty)) c.result += value;
      else if (p.counterparty === REMUNERATION_ACCOUNT) c.remuneration += value;
      // By side, not by sign: a reversal reduces the column it came from.
      else if (p.haben !== 0) c.contributions += p.haben;
      else c.withdrawals += p.soll;
    }
    if (Object.values(c).some((v) => !Number.isSafeInteger(v)))
      throw new RangeError('unsafe_money_amount');
    return c;
  };

  const partners = input.partners.map((partner): PartnerDevelopment => {
    const accounts = capitalNumbers(partner);
    const all = Object.values(partnerAccounts(partner)).map((a) => a.number);
    const others = all.filter((n) => !accounts.includes(n));
    all.forEach((n) => known.add(n));
    const capital = columnsOf(accounts);
    const current = others.length ? columnsOf(others) : null;
    const used = current && Object.values(current).some((v) => v !== 0);
    const hints: PartnerDevelopment['hints'] = [];
    if (all.length === 0)
      hints.push({
        code: 'accounts_missing',
        message: 'Noch keine Konten. Trage sie beim Gesellschafter ein.',
      });
    if (partner.role === 'limited_partner') {
      const paid = partner.contribution_paid ?? partner.contribution;
      if (capital.closing < paid)
        hints.push({
          code: 'profit_not_payable',
          message:
            'Das Kapital liegt unter der geleisteten Einlage. Gewinne füllen es zuerst auf (§ 169 Abs. 1 HGB).',
        });
      if (capital.closing < 0)
        hints.push({
          code: 'negative_capital',
          message:
            'Das Kapitalkonto ist negativ. Verluste sind dann nur begrenzt abziehbar (§ 15a EStG).',
        });
    }
    return {
      partner_id: partner.id,
      name: partner.name,
      role: partner.role,
      accounts,
      capital,
      current: used ? { ...current, accounts: others } : null,
      result_share: capital.result + (current?.result ?? 0),
      hints,
    };
  });
  const total = { ...EMPTY };
  for (const p of partners)
    for (const key of Object.keys(EMPTY) as (keyof CapitalColumns)[])
      total[key] += p.capital[key];
  return {
    partners,
    total,
    undistributed:
      input.result - partners.reduce((a, p) => a + p.result_share, 0) || 0,
    unassigned: [
      ...new Set(
        input.postings
          .filter(
            (p) =>
              p.date <= input.to &&
              isPartnerAccount(p.account) &&
              !known.has(p.account),
          )
          .map((p) => p.account),
      ),
    ].sort(),
  };
}

/** What happened on one account of an owner in the fiscal year; capital
 * positive. The parts always add up to the balance at the end. */
export interface AccountMovement extends CapitalColumns {
  owner: string;
  number: string;
  name: string;
  /** Equity; otherwise a loan or current account, a debt of the company. */
  equity: boolean;
  /** Between two accounts of the same owner, zero in total. */
  transfers: number;
}

export function accountMovements(input: {
  from: string;
  to: string;
  /** Bookings of the first day are the opening balance sheet. */
  founding: boolean;
  owners: ReadonlyArray<PartnerAccountFacts & { id: string }>;
  postings: readonly CapitalPosting[];
}): AccountMovement[] {
  return input.owners.flatMap((owner) => {
    const equity = new Set(capitalNumbers(owner));
    const accounts = Object.values(partnerAccounts(owner));
    const own = new Set(accounts.map((a) => a.number));
    return accounts.map(({ number, name }): AccountMovement => {
      const m = {
        ...EMPTY,
        owner: owner.id,
        number,
        name,
        equity: equity.has(number),
        transfers: 0,
      };
      for (const p of input.postings) {
        if (p.account !== number || p.date > input.to) continue;
        const value = p.haben - p.soll;
        m.closing += value;
        if (p.date < input.from || (input.founding && p.date === input.from))
          m.opening += value;
        else if (p.counterparty !== null && own.has(p.counterparty)) {
          // To a loan it leaves the capital, otherwise it only moves.
          if (equity.has(p.counterparty) === m.equity) m.transfers += value;
          else if (value > 0) m.contributions += value;
          else m.withdrawals -= value;
        } else if (isResult(p.counterparty)) m.result += value;
        else if (p.counterparty === REMUNERATION_ACCOUNT)
          m.remuneration += value;
        else if (p.haben !== 0) m.contributions += p.haben;
        else m.withdrawals += p.soll;
      }
      return m;
    });
  });
}
