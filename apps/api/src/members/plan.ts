/** Pure rules for Wirtschaftsplan and Jahresabrechnung (§ 28 WEG) and for fee
 * runs. Money in minor units (SCALE 4). */

export const DISTRIBUTION_KEYS = [
  {
    key: 'shares',
    label: 'Miteigentumsanteile',
    basis: '§ 16 Abs. 2 Satz 1 WEG',
  },
  { key: 'units', label: 'Einheiten', basis: '§ 16 Abs. 2 Satz 2 WEG' },
  {
    key: 'usage',
    label: 'Verbrauch oder eigene Werte',
    basis: '§ 16 Abs. 2 Satz 2 WEG',
  },
] as const;
export type DistributionKey = (typeof DISTRIBUTION_KEYS)[number]['key'];

export class PlanError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const CENT = 100;

/** Splits an amount by weights to whole cents; the parts always add up to the
 * amount. Leftover cents go to the largest remainders, then in given order. */
export function distribute(
  amount: number,
  weights: readonly number[],
): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (weights.some((w) => !(w >= 0)) || !(sum > 0))
    throw new PlanError('weights_missing', 'Der Verteilschlüssel ist leer.');
  if (amount % CENT !== 0) throw new RangeError('amount_not_in_cents');
  const sign = amount < 0 ? -1 : 1;
  const cents = Math.abs(amount) / CENT;
  // Integer arithmetic; weights carry at most four decimals.
  const scaled = weights.map((w) => BigInt(Math.round(w * 10_000)));
  const total = scaled.reduce((a, b) => a + b, 0n);
  const shares = scaled.map((w, index) => {
    const product = BigInt(cents) * w;
    return {
      index,
      cents: Number(product / total),
      remainder: product % total,
    };
  });
  let left = cents - shares.reduce((n, s) => n + s.cents, 0);
  for (const share of [...shares].sort((a, b) =>
    a.remainder === b.remainder
      ? a.index - b.index
      : a.remainder > b.remainder
        ? -1
        : 1,
  )) {
    if (left === 0) break;
    share.cents++;
    left--;
  }
  return shares.map((s) => (s.cents === 0 ? 0 : sign * s.cents * CENT));
}

export interface PlanUnit {
  /** Unit label, or the partner when no label is given. */
  key: string;
  partner_id: string;
  name: string;
  unit_label: string;
  shares: number;
  units: number;
  /** Costs are charged with VAT (§ 9 Abs. 1 UStG); absent otherwise. */
  vat_option?: true;
}
export interface PlanPosition {
  cost_type: string;
  amount: number;
  distribution_key: DistributionKey;
  /** Weight per unit key; only for `usage`. */
  values?: Record<string, number>;
  /** Paid from the maintenance reserve, so not charged to the owners. */
  from_reserve?: boolean;
  /** VAT the suppliers charged, contained in the amount. */
  input_tax?: number;
  /** Rate of the community's supply to owners with VAT; default 19. */
  tax_rate?: VatRate;
}
export type VatRate = 7 | 19;
/** What an owner with VAT is charged per rate. */
export interface VatShare {
  rate: VatRate;
  net: number;
  tax: number;
}
export interface Allocation {
  key: string;
  partner_id: string;
  name: string;
  unit_label: string;
  /** With VAT: net amounts and the owner's part of the input tax. */
  costs: { cost_type: string; amount: number; input_tax?: number }[];
  cost_total: number;
  reserve: number;
  total: number;
  /** Only owners with VAT; contained in cost_total. */
  vat?: VatShare[];
}

export function weightsFor(
  position: Pick<PlanPosition, 'distribution_key' | 'values' | 'cost_type'>,
  units: readonly PlanUnit[],
): number[] {
  const weights = units.map((u) =>
    position.distribution_key === 'shares'
      ? u.shares
      : position.distribution_key === 'units'
        ? u.units
        : (position.values?.[u.key] ?? 0),
  );
  if (!(weights.reduce((a, b) => a + b, 0) > 0))
    throw new PlanError(
      'weights_missing',
      position.distribution_key === 'shares'
        ? 'Trage bei jedem Eigentümer die Miteigentumsanteile ein.'
        : `„${position.cost_type}“: Trage die Werte je Eigentümer ein.`,
    );
  return weights;
}

/** Shares of every owner. The sum over all owners equals each cost type and
 * the reserve contribution exactly. */
export function allocate(
  positions: readonly PlanPosition[],
  reserve: number,
  units: readonly PlanUnit[],
): Allocation[] {
  if (units.length === 0)
    throw new PlanError('owners_missing', 'Lege zuerst die Eigentümer an.');
  const charged = positions.filter((p) => !p.from_reserve);
  const parts = charged.map((p) => distribute(p.amount, weightsFor(p, units)));
  // An owner with VAT pays the costs without the input tax the community gets
  // back for them (§ 15 Abs. 4 UStG), plus VAT (UStAE 4.13.1 Abs. 2).
  const option = units.some((u) => u.vat_option);
  const inputTax = charged.map((p) =>
    option && p.input_tax
      ? distribute(p.input_tax, weightsFor(p, units))
      : units.map(() => 0),
  );
  const reserves =
    reserve === 0
      ? units.map(() => 0)
      : distribute(
          reserve,
          weightsFor(
            { distribution_key: 'shares', cost_type: 'Erhaltungsrücklage' },
            units,
          ),
        );
  return units.map((u, i) => {
    const costs = charged.map((p, n) => ({
      cost_type: p.cost_type,
      amount: u.vat_option ? parts[n][i] - inputTax[n][i] : parts[n][i],
      ...(u.vat_option ? { input_tax: inputTax[n][i] } : {}),
    }));
    const net = costs.reduce((sum, c) => sum + c.amount, 0);
    const vat = u.vat_option
      ? ([19, 7] as const).flatMap((rate): VatShare[] => {
          const base = costs.reduce(
            (sum, c, n) =>
              (charged[n].tax_rate ?? 19) === rate ? sum + c.amount : sum,
            0,
          );
          return base ? [{ rate, net: base, tax: vatOn(base, rate) }] : [];
        })
      : null;
    const costTotal = net + (vat ?? []).reduce((sum, v) => sum + v.tax, 0);
    return {
      key: u.key,
      partner_id: u.partner_id,
      name: u.name,
      unit_label: u.unit_label,
      costs,
      cost_total: costTotal,
      reserve: reserves[i],
      total: costTotal + reserves[i],
      ...(vat ? { vat } : {}),
    };
  });
}

/** VAT on a net amount, rounded to the cent. */
const vatOn = (net: number, rate: VatRate) =>
  Math.round((net * rate) / 100 / CENT) * CENT;
/** Net amount and VAT of a payment that contains VAT. */
export function vatWithin(gross: number, rate: VatRate): VatShare {
  const tax = Math.round((gross * rate) / (100 + rate) / CENT) * CENT;
  return { rate, net: gross - tax, tax };
}
/** Advances of owners with VAT for some months, per rate. */
export const vatMonths = (
  vat: readonly VatShare[],
  from: number,
  to: number,
): VatShare[] =>
  vat.map((v) => vatWithin(monthsPart(v.net + v.tax, from, to), v.rate));

/** Part of a yearly amount due for months `from` to `to` (1 to 12). All twelve
 * months together always give the yearly amount. */
export function monthsPart(yearly: number, from: number, to: number): number {
  const until = (month: number) =>
    Math.round((yearly / CENT) * (month / 12)) * CENT;
  return until(to) - until(from - 1);
}

export interface StatementAllocation extends Allocation {
  /** Advances for costs that were resolved for the year. */
  advance_due: number;
  /** Positive: Nachschuss. Negative: Anpassung zugunsten des Eigentümers. */
  adjustment: number;
  /** The adjustment per rate; only owners with VAT. */
  adjustment_vat?: VatShare[];
  reserve_due: number;
  /** Paid in the year, costs and reserve together. */
  paid: number;
  /** Resolved advances not paid yet. */
  arrears: number;
}
/** Jahresabrechnung (§ 28 Abs. 2 WEG): the resolution covers only the
 * difference between the costs and the resolved advances. Unpaid advances
 * remain owed under the Wirtschaftsplan and are shown separately. */
export function settle(
  allocations: readonly Allocation[],
  advances: ReadonlyMap<
    string,
    { costs: number; reserve: number; paid: number; vat?: readonly VatShare[] }
  >,
): StatementAllocation[] {
  return allocations.map((a) => {
    const due = advances.get(a.key) ?? { costs: 0, reserve: 0, paid: 0 };
    const gross = (list: readonly VatShare[] | undefined, rate: VatRate) =>
      (list ?? []).reduce(
        (n, v) => (v.rate === rate ? n + v.net + v.tax : n),
        0,
      );
    return {
      ...a,
      advance_due: due.costs,
      adjustment: a.cost_total - due.costs,
      ...(a.vat
        ? {
            adjustment_vat: ([19, 7] as const)
              .map((rate) =>
                vatWithin(gross(a.vat, rate) - gross(due.vat, rate), rate),
              )
              .filter((v) => v.net !== 0),
          }
        : {}),
      reserve_due: due.reserve,
      paid: due.paid,
      arrears: due.costs + due.reserve - due.paid,
    };
  });
}

// -- fee runs --------------------------------------------------------------

const INTERVAL_MONTHS = {
  monthly: 1,
  quarterly: 3,
  half_yearly: 6,
  yearly: 12,
} as const;
export type FeeInterval = keyof typeof INTERVAL_MONTHS;

const monthIndex = (date: string) =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

/** Fee of one member for a run: every interval that begins in the period, or in
 * which the member joins during the period, counts in full. Intervals follow
 * the calendar, so several runs in a year charge each of them once. */
export function feeFor(
  member: {
    fee_amount: number | null;
    fee_interval: string | null;
    joined_on: string | null;
    left_on: string | null;
  },
  from: string,
  to: string,
): number {
  if (!member.fee_amount) return 0;
  const step =
    INTERVAL_MONTHS[(member.fee_interval ?? 'yearly') as FeeInterval] ?? 12;
  const joined = member.joined_on ? monthIndex(member.joined_on) : -Infinity;
  const left = member.left_on ? monthIndex(member.left_on) : Infinity;
  const [first, last] = [monthIndex(from), monthIndex(to)];
  let count = 0;
  for (let m = first - (first % step); m <= last; m += step) {
    const due = Math.max(m, joined);
    if (due >= first && due <= last && due < m + step && left >= due) count++;
  }
  return member.fee_amount * count;
}
