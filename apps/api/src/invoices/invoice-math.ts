import { BadRequestException } from '@nestjs/common';
import { multiply, rateToPct, roundMinor, taxFromNet } from '../money';

/**
 * Reine Rechnungs-Mathematik (nach uBuchhaltung (MIT), money SCALE=4).
 * Summen werden serverseitig recomputed: Summe qty*netto je Zeile,
 * Steuer je Zeile HALF_UP in Minor Units.
 */

export interface TotalInput {
  quantity: string | number;
  net_price: number;
  tax_rate: string | number;
}

export interface InvoiceTotals {
  net_total: number;
  tax_total: number;
  gross_total: number;
}

export function computeTotals(items: TotalInput[]): InvoiceTotals {
  const groups = new Map<number, number>();
  for (const item of items) {
    const rate = rateToPct(item.tax_rate);
    groups.set(
      rate,
      (groups.get(rate) ?? 0) + invoiceLineNet(item.net_price, item.quantity),
    );
  }
  const net = [...groups.values()].reduce((sum, value) => sum + value, 0);
  const tax = [...groups].reduce(
    (sum, [rate, value]) => sum + roundMinor(taxFromNet(value, rate), 2),
    0,
  );
  return { net_total: net, tax_total: tax, gross_total: net + tax };
}

/** EN16931 line amounts have two decimals; unit prices retain SCALE=4. */
export function invoiceLineNet(
  price: number,
  quantity: string | number,
): number {
  return roundMinor(multiply(price, quantity), 2);
}

/** Status-Flow CONTRACT §2/§4: draft→final→sent→paid, sent→partial→paid, any→cancelled. */
export const INVOICE_TRANSITIONS: Record<string, string[]> = {
  draft: ['final', 'cancelled'],
  final: ['sent', 'cancelled'],
  sent: ['partial', 'paid', 'overdue', 'cancelled'],
  overdue: ['partial', 'paid', 'cancelled'],
  partial: ['paid', 'cancelled'],
  paid: ['cancelled'],
  cancelled: [],
};

export const QUOTE_TRANSITIONS: Record<string, string[]> = {
  draft: ['sent', 'declined', 'expired'],
  sent: ['accepted', 'declined', 'expired'],
  accepted: [],
  declined: [],
  expired: [],
};

export function assertInvoiceTransition(
  from: string,
  to: string,
  documentType = 'invoice',
): void {
  if (from === to) return;
  const map =
    documentType === 'quote' ? QUOTE_TRANSITIONS : INVOICE_TRANSITIONS;
  if (!map[from]?.includes(to)) {
    throw new BadRequestException({ error: 'invalid_status_transition' });
  }
}

/** Offene-Posten-Status (GET /v1/open-items). */
export const OPEN_ITEM_STATUSES = ['final', 'sent', 'partial', 'overdue'];

/** SKR04-Kontonummern je Steuersatz (CONTRACT §8). */
export const WAITING_ACCOUNT_BY_RATE: Record<number, string> = {
  19: '4405',
  7: '4345',
  0: '4340',
};
export const REVENUE_ACCOUNT_BY_RATE: Record<number, string> = {
  19: '4400',
  7: '4300',
  0: '4185',
};
export const DEBTOR_ACCOUNT_NUMBER = '10000';

/** Steuersatz (19 | 0.19 | '19.00' | null) → 19 | 7 | 0 | null. */
export function rateKey(
  rate: string | number | null | undefined,
): number | null {
  if (rate === null || rate === undefined || rate === '') return null;
  const pct = rateToPct(rate);
  if (!Number.isFinite(pct) || pct < 0) return null;
  if (pct === 0) return 0;
  return Math.round(pct);
}
