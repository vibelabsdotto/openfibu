/** Sums minor units (SCALE=4) exactly. Never sum rounded euro values. */
export function sumMoney(values: number[]): number {
  if (!values.every(Number.isSafeInteger)) throw new Error("Ungültiger Geldbetrag")
  const result = Number(values.reduce((total, value) => total + BigInt(value), BigInt(0)))
  if (!Number.isSafeInteger(result))
    throw new Error("Ungültiger Geldbetrag")
  return result
}

/** Decimal euro string from the API ("4922.9") → minor units (SCALE=4). */
export function decimalToMinor(value: string | null | undefined): number | null {
  if (value == null || !/^-?\d+(\.\d+)?$/.test(value)) return null
  const minor = Math.round(Number(value) * 10000)
  return Number.isSafeInteger(minor) ? minor : null
}

/** "2026-Q3" → "3. Quartal 2026". */
export function quarterLabel(period: string): string {
  const match = /^(\d{4})-Q([1-4])$/.exec(period)
  return match ? `${match[2]}. Quartal ${match[1]}` : period
}

export function draftsLabel(count: number): string {
  return count === 1 ? "1 Entwurf" : `${count} Entwürfe`
}

/**
 * Round Y axis in whole euros: step 1, 2, 2.5 or 5 × 10^n, always including 0.
 * 2.5 only where it stays a whole euro (25, 250, …), the axis shows no cents.
 */
export function niceAxis(
  values: number[],
  intervals = 4,
): { domain: [number, number]; ticks: number[] } {
  const finite = values.filter(Number.isFinite)
  const min = Math.min(0, ...finite)
  let max = Math.max(0, ...finite)
  if (max - min < intervals) max = min + intervals
  const raw = (max - min) / intervals
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const step =
    [1, 2, 2.5, 5, 10]
      .map((factor) => factor * magnitude)
      .find((candidate) => candidate >= raw && Number.isInteger(candidate)) ??
    10 * magnitude
  const low = Math.floor(min / step) * step || 0
  const high = Math.ceil(max / step) * step || 0
  const ticks: number[] = []
  for (let tick = low; tick <= high + step / 2; tick += step) ticks.push(Math.round(tick))
  return { domain: [low, high], ticks }
}

/** Same basis everywhere on the overview: journal numbers include active drafts. */
export const MONTHS_HREF = "/bookkeeping?tab=months"
