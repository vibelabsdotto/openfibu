/** Monthly, separately agreed domestic EUR 19% services. Money: SCALE=4.
 * A request for an executory service is an open-item memo, not recognized AR.
 * Dates never attest delivery. All transitions need separately archived evidence.
 */
export interface ServiceItemInput {
  id: string;
  position: number;
  description: string;
  quantity: string;
  net_price: number;
  tax_rate: string;
  service_period_start: string;
  service_period_end: string;
}
export interface ContractInput {
  invoice_id: string;
  issue_date: string;
  currency: string;
  tax_method: string;
  domestic_monthly_service_confirmed: boolean;
  separately_agreed_periods_confirmed: boolean;
  items: ServiceItemInput[];
}
export interface ServiceItem extends ServiceItemInput {
  net: number;
  tax: number;
  gross: number;
  received: number;
  received_tax: number;
  completed: boolean;
  cancelled: boolean;
  last_date: string | null;
}
export interface ReceiptAllocation {
  event_id: string;
  item_id: string;
  date: string;
  gross: number;
  tax: number;
  refunded: number;
  refunded_tax: number;
}
export interface MonthlyState {
  source: ContractInput;
  items: ServiceItem[];
  receipts: ReceiptAllocation[];
}
export type MonthlyCommand = { event_id: string; date: string } & (
  | { type: 'receipt'; allocations: { item_id: string; gross: number }[] }
  | { type: 'complete'; item_id: string; completed_confirmed: boolean }
  | { type: 'cancel'; item_id: string; nonperformance_confirmed: boolean }
  | { type: 'refund'; item_id: string; source_event_id: string; gross: number }
);
export type AccountRole =
  | 'bank'
  | 'receivable'
  | 'revenue'
  | 'advances'
  | 'vat'
  | 'vat_pending'
  | 'refund_liability';
export interface Pair {
  item_id: string;
  date: string;
  debit: AccountRole;
  credit: AccountRole;
  amount: number;
}
export interface TaxFact {
  item_id: string;
  date: string;
  basis: number;
  tax: number;
  reason: 'advance' | 'completion' | 'refund';
}
export interface Transition {
  state: MonthlyState;
  pairs: Pair[];
  tax_facts: TaxFact[];
}

export class MonthlyServiceError extends Error {
  constructor(
    public readonly code: string,
    public readonly field?: string,
  ) {
    super(field ? `${code}: ${field}` : code);
  }
}
function fail(code: string, field?: string): never {
  throw new MonthlyServiceError(code, field);
}
export function day(value: string, field: string): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value) ||
    value < '1900-01-01' ||
    !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  )
    fail('invalid_date', field);
  return value;
}
function safe(value: bigint): number {
  if (
    value > BigInt(Number.MAX_SAFE_INTEGER) ||
    value < -BigInt(Number.MAX_SAFE_INTEGER)
  )
    fail('unsafe_money_amount');
  return Number(value);
}
function money(value: number, positive = false): number {
  if (!Number.isSafeInteger(value) || (positive ? value <= 0 : value < 0))
    fail('unsafe_money_amount');
  if (value % 100) fail('cent_amount_required');
  return value;
}
/** Exact nonnegative HALF_UP to whole cents, including final-allocation residual. */
function ratio(amount: number, numerator: number, denominator: number): number {
  return safe(
    ((BigInt(amount) * BigInt(numerator) * 2n + BigInt(denominator) * 100n) /
      (BigInt(denominator) * 200n)) *
      100n,
  );
}
function add(a: number, b: number): number {
  return safe(BigInt(a) + BigInt(b));
}
export function createContract(input: ContractInput): MonthlyState {
  day(input.issue_date, 'issue_date');
  if (
    input.currency !== 'EUR' ||
    input.tax_method !== 'soll' ||
    input.domestic_monthly_service_confirmed !== true ||
    input.separately_agreed_periods_confirmed !== true
  )
    fail('domestic_eur_19_soll_only');
  if (!input.items?.length || input.items.length > 200) fail('items_required');
  const seen = new Set<string>();
  let cumulativeNet = 0,
    cumulativeTax = 0;
  const items = input.items.map((i) => {
    if (seen.has(i.id)) fail('duplicate_item');
    seen.add(i.id);
    const start = day(i.service_period_start, 'service_period_start');
    const end = day(i.service_period_end, 'service_period_end');
    if (start > end) fail('invalid_service_period');
    if (start.slice(0, 7) !== end.slice(0, 7)) fail('monthly_period_required');
    if (!['19', '19.0', '19.00'].includes(i.tax_rate))
      fail('domestic_eur_19_soll_only');
    if (
      !Number.isSafeInteger(i.net_price) ||
      i.net_price < 0 ||
      !/^\d+(\.\d{1,4})?$/.test(i.quantity)
    )
      fail('invalid_item_money');
    const [whole, fraction = ''] = i.quantity.split('.');
    const quantity = BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'));
    const net = safe(
      ((BigInt(i.net_price) * quantity * 2n + 1000000n) / 2000000n) * 100n,
    );
    money(net, true);
    cumulativeNet = add(cumulativeNet, net);
    const totalTax = ratio(cumulativeNet, 19, 100);
    const tax = totalTax - cumulativeTax;
    cumulativeTax = totalTax;
    return {
      ...i,
      net,
      tax,
      gross: add(net, tax),
      received: 0,
      received_tax: 0,
      completed: false,
      cancelled: false,
      last_date: null,
    };
  });
  safe(BigInt(cumulativeNet) + BigInt(cumulativeTax));
  return { source: structuredClone(input), items, receipts: [] };
}

export function transition(
  previous: MonthlyState,
  command: MonthlyCommand,
  observedDate: string,
): Transition {
  day(command.date, 'date');
  day(observedDate, 'observed_date');
  if (command.date > observedDate) fail('future_event');
  const state = structuredClone(previous),
    pairs: Pair[] = [],
    tax_facts: TaxFact[] = [];
  const lookup = (id: string) => {
    const item = state.items.find((i) => i.id === id);
    if (!item) fail('item_not_found', 'item_id');
    if (item.last_date && command.date < item.last_date)
      fail('nonchronological_event');
    return item;
  };
  const pair = (
    i: ServiceItem,
    debit: AccountRole,
    credit: AccountRole,
    amount: number,
  ) => {
    money(amount);
    if (amount)
      pairs.push({ item_id: i.id, date: command.date, debit, credit, amount });
  };
  const tax = (
    i: ServiceItem,
    basis: number,
    value: number,
    reason: TaxFact['reason'],
  ) => {
    if (basis || value)
      tax_facts.push({
        item_id: i.id,
        date: command.date,
        basis,
        tax: value,
        reason,
      });
  };
  if (command.type === 'receipt') {
    if (command.date < state.source.issue_date)
      fail('preissue_receipt_unsupported');
    if (
      !command.allocations.length ||
      new Set(command.allocations.map((a) => a.item_id)).size !==
        command.allocations.length
    )
      fail('invalid_allocations');
    for (const a of command.allocations) {
      const i = lookup(a.item_id);
      money(a.gross, true);
      if (i.cancelled) fail('service_cancelled');
      if (!i.completed && command.date > i.service_period_end)
        fail('completion_evidence_required');
      const received = add(i.received, a.gross);
      if (received > i.gross) fail('overpayment_unsupported');
      const receivedTax = ratio(received, i.tax, i.gross),
        paidTax = receivedTax - i.received_tax;
      if (i.completed) pair(i, 'bank', 'receivable', a.gross);
      else {
        pair(i, 'bank', 'advances', a.gross - paidTax);
        pair(i, 'bank', 'vat', paidTax);
        tax(i, a.gross - paidTax, paidTax, 'advance');
      }
      i.received = received;
      i.received_tax = receivedTax;
      i.last_date = command.date;
      state.receipts.push({
        event_id: command.event_id,
        item_id: i.id,
        date: command.date,
        gross: a.gross,
        tax: paidTax,
        refunded: 0,
        refunded_tax: 0,
      });
    }
  } else {
    const i = lookup(command.item_id);
    if (command.type === 'complete') {
      if (i.completed) fail('already_completed');
      if (i.cancelled) fail('service_cancelled');
      if (command.completed_confirmed !== true)
        fail('completion_confirmation_required');
      if (command.date !== i.service_period_end)
        fail('completion_must_match_period_end');
      const advanceNet = i.received - i.received_tax;
      pair(i, 'advances', 'revenue', advanceNet);
      pair(i, 'receivable', 'revenue', i.net - advanceNet);
      pair(i, 'receivable', 'vat', i.tax - i.received_tax);
      tax(i, i.net - advanceNet, i.tax - i.received_tax, 'completion');
      i.completed = true;
    } else if (command.type === 'cancel') {
      if (i.completed) fail('completed_correction_unsupported');
      if (i.cancelled) fail('already_cancelled');
      if (command.nonperformance_confirmed !== true)
        fail('nonperformance_confirmation_required');
      if (command.date < state.source.issue_date)
        fail('preissue_correction_unsupported');
      pair(i, 'advances', 'refund_liability', i.received - i.received_tax);
      pair(i, 'vat_pending', 'refund_liability', i.received_tax);
      i.cancelled = true;
    } else if (command.type === 'refund') {
      if (!i.cancelled) fail('cancellation_required');
      money(command.gross, true);
      const receipt = state.receipts.find(
        (r) => r.item_id === i.id && r.event_id === command.source_event_id,
      );
      if (!receipt) fail('source_receipt_required');
      const refunded = add(receipt.refunded, command.gross);
      if (refunded > receipt.gross) fail('refund_exceeds_source');
      const refundedTax = ratio(refunded, receipt.tax, receipt.gross),
        delta = refundedTax - receipt.refunded_tax;
      pair(i, 'refund_liability', 'bank', command.gross);
      pair(i, 'vat', 'vat_pending', delta);
      tax(i, -(command.gross - delta), -delta, 'refund');
      receipt.refunded = refunded;
      receipt.refunded_tax = refundedTax;
    } else fail('unsupported_monthly_command');
    i.last_date = command.date;
  }
  return { state, pairs, tax_facts };
}

/** Dated movements from real planned/persisted pairs, not synthetic GL legs. */
export function summarize(
  events: Pick<Transition, 'pairs' | 'tax_facts'>[],
  period?: string,
) {
  if (period && !/^\d{4}(-((0[1-9]|1[0-2])|Q[1-4]))?$/.test(period))
    fail('invalid_period');
  const matches = (date: string) =>
    !period ||
    (period.includes('Q')
      ? `${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}` ===
        period
      : date.startsWith(period));
  const totals = {
    bank: 0,
    receivable: 0,
    revenue: 0,
    advances: 0,
    vat: 0,
    vat_pending: 0,
    refund_liability: 0,
    vat_basis: 0,
  };
  for (const e of events) {
    for (const p of e.pairs.filter((p) => matches(p.date))) {
      for (const [role, direction] of [
        [p.debit, 1],
        [p.credit, -1],
      ] as const) {
        const sign = ['bank', 'receivable', 'vat_pending'].includes(role)
          ? direction
          : -direction;
        totals[role] = add(totals[role], p.amount * sign);
      }
    }
    for (const f of e.tax_facts.filter((f) => matches(f.date)))
      totals.vat_basis = add(totals.vat_basis, f.basis);
  }
  return totals;
}
