import { randomUUID } from 'node:crypto';
import { vividTransactions } from './vivid';

const account = randomUUID();
const row = {
  account_id: account,
  account_type: 'current',
  state: 'completed',
  id: 'tx-one',
  amount: '4.50',
  currency: 'EUR',
  original_amount: '9.99',
  original_currency: 'USD',
  show_at: null as string | null,
  created_at: '2026-01-31T23:15:00Z',
  updated_at: '2026-02-01T08:00:00Z',
  merchant: { name: 'Beispiel' },
};
const read = (...pages: unknown[][]) =>
  vividTransactions(
    account,
    pages.map((transactions, index) => ({
      source_key: 'page-' + index,
      bytes: Buffer.from(
        JSON.stringify({ transactions, next_cursor: null, added_later: 1 }),
      ),
    })),
    '2026-02-01',
    '2026-02-28',
  );

it('keeps only settled movements, books by German day and remembers their place in the original', () => {
  const states = ['pending', 'declined', 'unknown', 'completed'];
  expect(read(states.map((state) => ({ ...row, state })))).toEqual([
    expect.objectContaining({
      source_index: 3,
      booking_date: '2026-02-01',
      counterparty_name: 'Beispiel',
      amount_eur: '4.50',
      bank_reference: 'vivid:tx-one',
    }),
  ]);
});
it('takes a card hold that settled in the period and leaves older and later movements alone', () => {
  const days = [
    { id: 'settled-late', show_at: '2026-01-20T12:00:00Z' },
    {
      id: 'old',
      show_at: '2026-01-20T12:00:00Z',
      updated_at: '2026-01-21T12:00:00Z',
    },
    { id: 'after', show_at: '2026-03-02T12:00:00Z' },
    { id: 'zero', amount: '0.00' },
  ];
  expect(
    read(days.map((patch) => ({ ...row, ...patch }))).map(
      (t) => t.bank_reference,
    ),
  ).toEqual(['vivid:settled-late']);
});
it.each([
  { account_id: randomUUID() },
  { amount: 1 },
  { amount: '0.00001' },
  { amount: '1e2' },
  { amount: '9007199254740992' },
  { currency: 'USD' },
  { id: '' },
  { show_at: '2026-02-30T00:00:00Z' },
  { api_key: 'redacted' },
])('rejects invalid or foreign records %j', (patch) => {
  expect(() => read([{ ...row, ...patch }])).toThrow();
});
it('counts a record on two pages once, but not with two amounts', () => {
  expect(read([row], [row])).toHaveLength(1);
  expect(() => read([row], [{ ...row, amount: '4.51' }])).toThrow();
});
