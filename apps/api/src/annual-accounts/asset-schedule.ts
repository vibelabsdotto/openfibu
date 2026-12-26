/** Anlagenspiegel: gross cost, depreciation and book values per account.
 * Amounts in minor units. */

export interface AssetFacts {
  account: string;
  cost: number;
  acquired_at: string;
  /** Leaves the schedule only when the disposal is booked. */
  disposed_at: string | null;
  depreciation_year: number;
  /** All years up to the balance sheet date, including the year itself. */
  depreciation_total: number;
}

export interface AssetScheduleRow {
  account: string;
  name: string;
  cost_start: number;
  additions: number;
  disposals: number;
  cost_end: number;
  depreciation_start: number;
  depreciation_year: number;
  depreciation_disposals: number;
  depreciation_end: number;
  book_value_start: number;
  book_value_end: number;
}

const KEYS = [
  'cost_start',
  'additions',
  'disposals',
  'cost_end',
  'depreciation_start',
  'depreciation_year',
  'depreciation_disposals',
  'depreciation_end',
  'book_value_start',
  'book_value_end',
] as const;

const empty = (account: string, name: string): AssetScheduleRow => ({
  account,
  name,
  cost_start: 0,
  additions: 0,
  disposals: 0,
  cost_end: 0,
  depreciation_start: 0,
  depreciation_year: 0,
  depreciation_disposals: 0,
  depreciation_end: 0,
  book_value_start: 0,
  book_value_end: 0,
});

export function assetSchedule(
  assets: readonly AssetFacts[],
  period: { from: string; to: string },
  names: ReadonlyMap<string, string>,
): { rows: AssetScheduleRow[]; total: AssetScheduleRow } {
  const rows = new Map<string, AssetScheduleRow>();
  for (const a of assets) {
    if (a.acquired_at > period.to) continue;
    if (a.disposed_at && a.disposed_at < period.from) continue;
    const row =
      rows.get(a.account) ??
      empty(a.account, names.get(a.account) ?? `Konto ${a.account}`);
    rows.set(a.account, row);
    if (a.acquired_at < period.from) row.cost_start += a.cost;
    else row.additions += a.cost;
    row.depreciation_start += a.depreciation_total - a.depreciation_year;
    row.depreciation_year += a.depreciation_year;
    if (a.disposed_at && a.disposed_at <= period.to) {
      row.disposals += a.cost;
      row.depreciation_disposals += a.depreciation_total;
    }
  }
  const total = empty('', 'Summe');
  const list = [...rows.values()].sort((a, b) =>
    a.account.padStart(5, '0').localeCompare(b.account.padStart(5, '0')),
  );
  for (const row of list) {
    row.cost_end = row.cost_start + row.additions - row.disposals;
    row.depreciation_end =
      row.depreciation_start +
      row.depreciation_year -
      row.depreciation_disposals;
    row.book_value_start = row.cost_start - row.depreciation_start;
    row.book_value_end = row.cost_end - row.depreciation_end;
    for (const key of KEYS) total[key] += row[key];
  }
  return { rows: list, total };
}
