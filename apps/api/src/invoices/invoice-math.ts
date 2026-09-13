import { BadRequestException } from '@nestjs/common';
import { rateToPct } from '../money';

/** Amount discounts are major-unit decimals, percentages are literal percent. */
export interface InvoiceDiscount {
  kind: 'percent' | 'amount';
  value: string;
}

export interface TotalInput {
  quantity: string | number | null;
  net_price: number | null;
  tax_rate: string | number | null;
  discount?: InvoiceDiscount | null;
}

export interface InvoiceTotals {
  net_total: number;
  tax_total: number;
  gross_total: number;
}

/** All amounts are safe SCALE4 integers rounded to cents. */
export interface InvoiceLineAmounts {
  base_net: number;
  discount_amount: number;
  document_discount_amount: number;
  line_net: number;
  line_tax: number;
  line_gross: number;
}

export interface InvoiceTaxGroup {
  rate: number;
  net: number;
  tax: number;
  gross: number;
}

export interface InvoiceAmounts extends InvoiceTotals {
  lines: InvoiceLineAmounts[];
  /** Groups retain the first occurrence order of their tax rate. */
  groups: InvoiceTaxGroup[];
}

const SCALE4 = 10000n;
const CENT = 100n;
const PERCENT_SCALE4 = 100n * SCALE4;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function invalid(path: string, code: string): never {
  throw new BadRequestException({ error: 'invalid_invoice_math', path, code });
}

function safeAmount(amount: bigint, path: string): number {
  if (amount < -MAX_SAFE || amount > MAX_SAFE) invalid(path, 'unsafe_amount');
  return Number(amount);
}

/** Strict dot notation, no grouping, whitespace, exponents or coercion. */
function decimal4(input: unknown, path: string, allowNumber = false): bigint {
  const text = allowNumber && typeof input === 'number' ? String(input) : input;
  if (
    typeof text !== 'string' ||
    text.length > 128 ||
    !/^-?\d+(?:\.\d{1,4})?$/.test(text)
  ) {
    invalid(path, 'invalid_decimal');
  }
  const negative = text.startsWith('-');
  const [integer, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const amount = BigInt(integer) * SCALE4 + BigInt(fraction.padEnd(4, '0'));
  return negative ? -amount : amount;
}

/** ROUND_HALF_UP, including negative legacy correction lines. */
function halfUp(numerator: bigint, denominator: bigint): bigint {
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  return sign * ((absolute + denominator / 2n) / denominator);
}

function baseCents(
  price: number,
  quantity: string | number,
  path: string,
): bigint {
  if (!Number.isSafeInteger(price))
    invalid(`${path}.net_price`, 'unsafe_amount');
  const factor = decimal4(quantity, `${path}.quantity`, true);
  const minor = halfUp(BigInt(price) * factor, SCALE4);
  safeAmount(minor, `${path}.base_net`);
  const cents = halfUp(minor, CENT);
  safeAmount(cents * CENT, `${path}.base_net`);
  return cents;
}

function discountCents(
  base: bigint,
  discount: InvoiceDiscount | null | undefined,
  path: string,
): bigint {
  if (discount === null || discount === undefined) return 0n;
  if (
    typeof discount !== 'object' ||
    Array.isArray(discount) ||
    !['percent', 'amount'].includes(discount.kind) ||
    Object.keys(discount).some((key) => key !== 'kind' && key !== 'value')
  ) {
    invalid(path, 'invalid_discount');
  }
  const amount = decimal4(discount.value, `${path}.value`);
  if (amount < 0n || discount.value.startsWith('-')) {
    invalid(`${path}.value`, 'negative_discount');
  }
  if (base < 0n) invalid(path, 'negative_discount_base');
  if (discount.kind === 'percent') {
    if (amount > PERCENT_SCALE4)
      invalid(`${path}.value`, 'discount_exceeds_100');
    return halfUp(base * amount, PERCENT_SCALE4);
  }
  // Compare the unrounded input, not a rounded amount that could hide an excess.
  if (amount > base * CENT) invalid(`${path}.value`, 'discount_exceeds_base');
  return halfUp(amount, CENT);
}

/**
 * Proportionate cent allocation by largest remainder; equal remainders use
 * input order. Signed weights also preserve undiscounted correction groups.
 */
function allocate(total: bigint, weights: bigint[]): bigint[] {
  const sum = weights.reduce((result, weight) => result + weight, 0n);
  if (sum === 0n) return weights.map(() => 0n);
  const denominator = sum < 0n ? -sum : sum;
  const shares = weights.map((weight, index) => {
    const numerator = total * weight * (sum < 0n ? -1n : 1n);
    let amount = numerator / denominator;
    let remainder = numerator % denominator;
    if (remainder < 0n) {
      amount -= 1n;
      remainder += denominator;
    }
    return { index, amount, remainder };
  });
  let remaining =
    total - shares.reduce((result, share) => result + share.amount, 0n);
  const ranked = [...shares].sort((a, b) =>
    a.remainder === b.remainder
      ? a.index - b.index
      : a.remainder > b.remainder
        ? -1
        : 1,
  );
  for (const share of ranked) {
    if (remaining === 0n) break;
    share.amount += 1n;
    remaining -= 1n;
  }
  return shares.map((share) => share.amount);
}

/**
 * Pure invoice math. Base price * quantity rounds to SCALE4, then cents.
 * Line discounts precede the document discount. Tax rounds once per group
 * (SCALE4, then cents); allocations never change its total. No cash discount.
 * Numeric quantity/rate inputs remain supported; discount values must be strings.
 */
export function computeInvoiceAmounts(
  items: readonly TotalInput[],
  globalDiscount?: InvoiceDiscount | null,
): InvoiceAmounts {
  if (!Array.isArray(items)) invalid('items', 'invalid_items');
  const prepared = Array.from(items, (item: TotalInput, index) => {
    const path = `items.${index}`;
    if (!item || typeof item !== 'object') invalid(path, 'invalid_item');
    if (
      item.net_price === null ||
      item.quantity === null ||
      item.tax_rate === null
    )
      invalid(path, 'incomplete_amounts');
    const base = baseCents(item.net_price, item.quantity, path);
    const discount = discountCents(base, item.discount, `${path}.discount`);
    const rate = decimal4(item.tax_rate, `${path}.tax_rate`, true);
    if (rate < 0n || rate > PERCENT_SCALE4)
      invalid(`${path}.tax_rate`, 'invalid_tax_rate');
    return { base, discount, net: base - discount, rate };
  });
  const discountedNets = prepared.map((item) => item.net);
  if (globalDiscount != null && discountedNets.some((net) => net < 0n)) {
    invalid('discount', 'negative_discount_base');
  }
  const documentDiscount = discountCents(
    discountedNets.reduce((sum, net) => sum + net, 0n),
    globalDiscount,
    'discount',
  );
  const allocations = allocate(documentDiscount, discountedNets);
  const grouped = new Map<bigint, { indices: number[]; net: bigint }>();
  const lines = prepared.map((item, index) => {
    const net = item.net - allocations[index];
    const group = grouped.get(item.rate) ?? { indices: [], net: 0n };
    group.indices.push(index);
    group.net += net;
    grouped.set(item.rate, group);
    const path = `items.${index}`;
    return {
      base_net: safeAmount(item.base * CENT, `${path}.base_net`),
      discount_amount: safeAmount(
        item.discount * CENT,
        `${path}.discount_amount`,
      ),
      document_discount_amount: safeAmount(
        allocations[index] * CENT,
        `${path}.document_discount_amount`,
      ),
      line_net: safeAmount(net * CENT, `${path}.line_net`),
      line_tax: 0,
      line_gross: 0,
    };
  });
  let netTotal = 0n;
  let taxTotal = 0n;
  const groups = [...grouped].map(([rate, group], index) => {
    const tax = halfUp(halfUp(group.net * CENT * rate, PERCENT_SCALE4), CENT);
    const taxes = allocate(
      tax,
      group.indices.map((line) => BigInt(lines[line].line_net) / CENT),
    );
    group.indices.forEach((line, offset) => {
      lines[line].line_tax = safeAmount(
        taxes[offset] * CENT,
        `items.${line}.line_tax`,
      );
      lines[line].line_gross = safeAmount(
        BigInt(lines[line].line_net) + taxes[offset] * CENT,
        `items.${line}.line_gross`,
      );
    });
    netTotal += group.net * CENT;
    taxTotal += tax * CENT;
    return {
      rate: Number(rate) / Number(SCALE4),
      net: safeAmount(group.net * CENT, `groups.${index}.net`),
      tax: safeAmount(tax * CENT, `groups.${index}.tax`),
      gross: safeAmount((group.net + tax) * CENT, `groups.${index}.gross`),
    };
  });
  return {
    net_total: safeAmount(netTotal, 'net_total'),
    tax_total: safeAmount(taxTotal, 'tax_total'),
    gross_total: safeAmount(netTotal + taxTotal, 'gross_total'),
    lines,
    groups,
  };
}

export function computeTotals(
  items: readonly TotalInput[],
  globalDiscount?: InvoiceDiscount | null,
): InvoiceTotals {
  const { net_total, tax_total, gross_total } = computeInvoiceAmounts(
    items,
    globalDiscount,
  );
  return { net_total, tax_total, gross_total };
}

/** Net after the line discount only; document allocations require all lines. */
export function invoiceLineNet(
  price: number,
  quantity: string | number,
  lineDiscount?: InvoiceDiscount | null,
): number {
  const base = baseCents(price, quantity, 'item');
  return safeAmount(
    (base - discountCents(base, lineDiscount, 'item.discount')) * CENT,
    'item.line_net',
  );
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

/** SKR04-Erlöskontonummern je Steuersatz. */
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
