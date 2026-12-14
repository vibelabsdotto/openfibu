import { vividPage } from '../documents/bank-source';
import { toMinor } from '../money';
import { fail, fields, text, uuid, validDate } from './banking.validation';
import type { FintsTransaction, FintsBalance } from './fints/types';

const berlin = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Berlin',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function bookingDate(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    fail('vivid_date_invalid');
  validDate(value.slice(0, 10));
  return berlin.format(new Date(value));
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    fail('vivid_record_invalid');
  return value as Record<string, unknown>;
}

function label(value: unknown): string {
  if (value == null) return '';
  if (typeof value !== 'string' || value.includes('\0'))
    fail('vivid_text_invalid');
  return value;
}

export function parseVivid(input: unknown) {
  fields(input, ['bank_account_id', 'account_id', 'iban', 'pages']);
  const { bank_account_id, account_id, iban, pages } = input;
  uuid(bank_account_id);
  uuid(account_id);
  if (typeof iban !== 'string' || !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban))
    fail('vivid_iban_invalid');
  if (!Array.isArray(pages) || !pages.length || pages.length > 500)
    fail('vivid_pages_invalid');
  const transactions: FintsTransaction[] = [];
  const seen = new Map<string, FintsTransaction>();
  const cursors = new Set<string>();
  const sources = pages.map((raw: unknown, index: number) => {
    if (typeof raw !== 'string') fail('vivid_pages_invalid');
    const bytes = Buffer.from(raw, 'utf8');
    const { transactions: rows, next } = vividPage(bytes);
    if (
      (next === null) !== (index === pages.length - 1) ||
      (next !== null && cursors.has(next))
    )
      fail('vivid_pages_incomplete');
    if (next !== null) cursors.add(next);
    const source_key = 'vivid-' + index;
    for (const [source_index, row] of rows.entries()) {
      const t = record(row);
      if (t.account_id !== account_id || t.account_type !== 'current')
        fail('vivid_account_mismatch');
      if (t.state !== 'completed') continue;
      text(t.id);
      if (
        t.id.trim() !== t.id ||
        t.currency !== 'EUR' ||
        typeof t.amount !== 'string' ||
        !/^-?\d+(?:\.\d{1,4}0*)?$/.test(t.amount) ||
        t.amount.length > 100
      )
        fail('vivid_transaction_invalid');
      let amount: number;
      try {
        amount = toMinor(t.amount);
      } catch {
        fail('vivid_amount_invalid');
      }
      if (!amount) fail('vivid_amount_invalid');
      const counterparty = record(t.counterparty ?? {});
      const account = label(counterparty.account_number)
        .replace(/\s/g, '')
        .toUpperCase();
      const transaction: FintsTransaction = {
        account_key: account_id,
        booking_date: bookingDate(t.show_at ?? t.created_at),
        value_date: null,
        amount_eur: t.amount,
        currency: 'EUR',
        counterparty_name: label(
          counterparty.name ?? record(t.merchant ?? {}).name,
        ),
        counterparty_iban: /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(account)
          ? account
          : '',
        purpose: label(t.reference),
        bank_reference: 'vivid:' + t.id,
        end_to_end_id: '',
        source_key,
        source_index,
        booked: true,
      };
      const previous = seen.get(t.id);
      if (previous) {
        if (
          toMinor(previous.amount_eur) !== amount ||
          previous.booking_date !== transaction.booking_date
        )
          fail('vivid_conflicting_transaction');
        continue;
      }
      seen.set(t.id, transaction);
      transactions.push(transaction);
    }
    return {
      account_key: account_id,
      source_key,
      bytes,
      format: 'vivid' as const,
    };
  });
  const dates = transactions.map((t) => t.booking_date).sort();
  return {
    bank_account_id,
    account_id,
    iban,
    from: dates[0],
    to: dates[dates.length - 1],
    transactions,
    sources,
    balances: [] as FintsBalance[],
  };
}
export type VividBatch = ReturnType<typeof parseVivid>;
