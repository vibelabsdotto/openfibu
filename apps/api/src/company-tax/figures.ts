import type { SusaAccount } from '../bilanz/bilanz.service';
import { INTERIM_ACCOUNTS, isTurnoverAccount } from './turnover';

export interface AccountMovement {
  number: string;
  name: string;
  kind: string;
  /** Debit minus credit of the period, minor units. */
  amount: number;
}

/** Movements of a period from two trial balances. */
export function movements(
  before: readonly SusaAccount[],
  until: readonly SusaAccount[],
): AccountMovement[] {
  const opening = new Map(before.map((a) => [a.number, a.balance]));
  return until
    .map((a) => ({
      number: a.number,
      name: a.name,
      kind: a.kind,
      amount: a.balance - (opening.get(a.number) ?? 0),
    }))
    .filter((a) => a.amount !== 0);
}

/** Revenue and result of the income statement, minor units. */
export function results(list: readonly AccountMovement[]) {
  let revenue = 0;
  let profit = 0;
  for (const a of list) {
    if (
      INTERIM_ACCOUNTS.has(a.number) ||
      (a.kind !== 'ertrag' && a.kind !== 'aufwand')
    )
      continue;
    profit -= a.amount;
    if (isTurnoverAccount(a.number)) revenue -= a.amount;
  }
  return { revenue, profit };
}
