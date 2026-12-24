/**
 * Accounts that carry open customer invoices rather than realised income:
 * 10000 is the customer receivable. 4340, 4345 and 4405 held unpaid revenue
 * per tax rate in the earlier invoice flow; existing books still contain them.
 * Reports treat all four as neutral for profit.
 */
export const NEUTRAL_ACCOUNT_NUMBERS: ReadonlySet<string> = new Set([
  '10000',
  '4340',
  '4345',
  '4405',
]);
