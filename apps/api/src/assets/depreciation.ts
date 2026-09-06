/**
 * Supported AfA: monthly pro-rata linear; movable fixed assets under
 * EStG §7(2), acquired 2025-07-01 through 2027-12-31; eligible GWG.
 * Evidence: https://www.gesetze-im-internet.de/estg/__7.html, §7(1)-(3),
 * and https://www.gesetze-im-internet.de/estg/__6.html, §6(2). See AUDIT.md.
 * Eligibility is checked at the service boundary. Unsupported historical
 * windows, disposal and extraordinary depreciation are never guessed.
 * SCALE=4 basis is conserved exactly; annual amounts round HALF_UP to cents,
 * with the final residual preserving any sub-cent acquisition amount.
 */
export interface ScheduleInput {
  costMinor: number;
  acquiredAt: string;
  usefulLifeYears?: number | null;
  method: string;
  decliningRatePct?: number | null;
}
export interface ScheduleRow {
  year: number;
  amount: number;
  bookValueStart: number;
  bookValueEnd: number;
}
export interface FrozenPlanBasis {
  basisAmountMinor: number;
  basisYear: number;
  acquiredAt: string;
  usefulLifeYears?: number | null;
  method: string;
  decliningRatePct?: number | null;
}
export interface FrozenPlanOptions {
  planVersion: number;
  disposalYear?: number | null;
  extraDepreciation?: Array<{ year: number; amountMinor: number }>;
}
export interface FrozenPlan {
  plan_version: number;
  basis_amount: number;
  basis_year: number;
  rows: ScheduleRow[];
  disposal_year: number | null;
  disposal_residual: number | null;
}
export interface ParsedAcquired {
  year: number;
  month: number;
  monthsFirstYear: number;
}

export const DEFAULT_DECLINING_RATE_PCT = 30;
export const DECLINING_RATE_MAX_LINEAR_FACTOR = 3;

export function parseAcquiredAt(acquiredAt: string): ParsedAcquired | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(acquiredAt)) return null;
  const [year, month, day] = acquiredAt.split('-').map(Number);
  const date = new Date(`${acquiredAt}T00:00:00Z`);
  if (
    year < 1000 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day
  )
    return null;
  return { year, month, monthsFirstYear: 13 - month };
}

export function normalizeDecliningRate(
  ratePct: number | string | null | undefined,
  usefulLifeYears: number | null,
): number | null {
  if (
    !usefulLifeYears ||
    !Number.isFinite(usefulLifeYears) ||
    usefulLifeYears <= 0
  )
    return null;
  // Store at most four decimal places and never round above the legal cap.
  const cap =
    Math.floor(
      Math.min(DEFAULT_DECLINING_RATE_PCT, 300 / usefulLifeYears) * 10_000,
    ) / 10_000;
  if (ratePct === null || ratePct === undefined || ratePct === '') return cap;
  const rate = Number(ratePct);
  if (
    !Number.isFinite(rate) ||
    rate <= 0 ||
    rate > cap ||
    Number(rate.toFixed(4)) !== rate
  )
    return null;
  return rate;
}

/** Exact positive rational to cents, ROUND_HALF_UP. */
function roundedRatio(numerator: bigint, denominator: bigint): number {
  const centsDenominator = denominator * 100n;
  return Number(
    ((2n * numerator + centsDenominator) / (2n * centsDenominator)) * 100n,
  );
}

export function computeSchedule(input: ScheduleInput): ScheduleRow[] {
  const cost = input.costMinor;
  const acquired = parseAcquiredAt(input.acquiredAt);
  if (!Number.isSafeInteger(cost) || cost <= 0 || !acquired) return [];
  if (input.method === 'gwg') {
    return cost <= 8_000_000
      ? [
          {
            year: acquired.year,
            amount: cost,
            bookValueStart: cost,
            bookValueEnd: 0,
          },
        ]
      : [];
  }
  const totalMonths = Number(input.usefulLifeYears) * 12;
  if (
    !Number.isSafeInteger(totalMonths) ||
    totalMonths < 1 ||
    totalMonths > 1200
  )
    return [];
  if (input.method !== 'linear' && input.method !== 'declining') return [];
  const rate =
    input.method === 'declining'
      ? normalizeDecliningRate(input.decliningRatePct, totalMonths / 12)
      : null;
  if (
    input.method === 'declining' &&
    (rate === null ||
      input.acquiredAt < '2025-07-01' ||
      input.acquiredAt >= '2028-01-01')
  )
    return [];

  const rows: ScheduleRow[] = [];
  let remaining = cost;
  let remainingMonths = totalMonths;
  let year = acquired.year;
  let linearBasis = cost;
  let linearMonths = totalMonths;
  let linear = input.method === 'linear';
  while (remainingMonths > 0 && remaining > 0) {
    const months = Math.min(
      remainingMonths,
      year === acquired.year ? acquired.monthsFirstYear : 12,
    );
    if (!linear && rate !== null) {
      // Compare exact rates before rounding. On switching, freeze the residual
      // and remaining life so rounding does not change the subsequent annuity.
      const scaledRate = BigInt(Math.round(rate * 10_000));
      if (12n * 1_000_000n >= scaledRate * BigInt(remainingMonths)) {
        linear = true;
        linearBasis = remaining;
        linearMonths = remainingMonths;
      }
    }
    const scheduled = linear
      ? roundedRatio(BigInt(linearBasis) * BigInt(months), BigInt(linearMonths))
      : roundedRatio(
          BigInt(remaining) *
            BigInt(Math.round((rate ?? 0) * 10_000)) *
            BigInt(months),
          12n * 1_000_000n,
        );
    const amount =
      remainingMonths === months ? remaining : Math.min(remaining, scheduled);
    rows.push({
      year,
      amount,
      bookValueStart: remaining,
      bookValueEnd: remaining - amount,
    });
    remaining -= amount;
    remainingMonths -= months;
    year++;
  }
  return rows;
}

/** Compatibility wrapper. It is not a historical revision or disposal engine. */
export function scheduleFrom(
  basis: FrozenPlanBasis,
  options: FrozenPlanOptions,
): FrozenPlan {
  if (options.disposalYear != null || options.extraDepreciation?.length)
    throw new RangeError('asset_adjustment_unsupported');
  if (parseAcquiredAt(basis.acquiredAt)?.year !== basis.basisYear)
    throw new RangeError('opening_asset_basis_unsupported');
  return {
    plan_version: options.planVersion,
    basis_amount: basis.basisAmountMinor,
    basis_year: basis.basisYear,
    rows: computeSchedule({
      costMinor: basis.basisAmountMinor,
      acquiredAt: basis.acquiredAt,
      usefulLifeYears: basis.usefulLifeYears,
      method: basis.method,
      decliningRatePct: basis.decliningRatePct,
    }),
    disposal_year: null,
    disposal_residual: null,
  };
}

export function splitRows(
  rows: ScheduleRow[],
  year: number,
): { past: ScheduleRow[]; future: ScheduleRow[] } {
  return {
    past: rows.filter((row) => row.year <= year),
    future: rows.filter((row) => row.year > year),
  };
}
