import { randomUUID } from 'node:crypto';
import { parseVivid } from './vivid';
const input = {
  bank_account_id: randomUUID(),
  account_id: randomUUID(),
  iban: 'DE02120300000000202051',
};
const row = {
  account_id: input.account_id,
  account_type: 'current',
  state: 'completed',
  id: 'tx-one',
  amount: '4.5000',
  currency: 'EUR',
  original_amount: '9.99',
  original_currency: 'USD',
  created_at: '2026-01-31T23:15:00Z',
  merchant: { name: 'Beispiel' },
};
const page = (transactions: unknown[], next_cursor: string | null = null) =>
  JSON.stringify({ transactions, next_cursor });
const parse = (...pages: string[]) => parseVivid({ ...input, pages });

it('keeps settled account units, falls back to created_at and retains original row positions', () => {
  const batch = parse(
    page(
      ['pending', 'declined', 'unknown', 'completed'].map((state) => ({
        ...row,
        state,
      })),
    ),
  );
  expect(batch.transactions).toEqual([
    expect.objectContaining({
      source_index: 3,
      booking_date: '2026-02-01',
      value_date: null,
      counterparty_name: 'Beispiel',
      amount_eur: '4.5000',
    }),
  ]);
});
it.each([
  { account_id: randomUUID() },
  { account_type: 'other' },
  { amount: 1 },
  { amount: '0.00001' },
  { amount: '1e2' },
  { amount: '9007199254740992' },
  { currency: 'USD' },
  { id: '' },
  { show_at: '2026-02-30T00:00:00Z' },
  { api_key: 'redacted' },
])('rejects invalid or foreign records %j', (patch) => {
  expect(() => parse(page([{ ...row, ...patch }]))).toThrow();
});
it('rejects omitted pages, cycles, conflicting IDs, malformed JSON and mixed input', () => {
  const a = page([row], 'a');
  for (const pages of [
    [a],
    [a, a, page([])],
    [page([]), page([])],
    ['{'],
    [a, page([{ ...row, amount: '4.51' }])],
  ])
    expect(() => parse(...pages)).toThrow();
  expect(() =>
    parseVivid({ ...input, pages: [page([row])], transactions: [] }),
  ).toThrow();
});
