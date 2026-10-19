// Shared display formatting for the whole web app. One empty value, one date
// style, one money style. Amounts in minor units use SCALE=4 (1 = 0,0001 EUR)
// and round half up to cents before formatting, like the API.

export const EMPTY = "–"

const dateFormat = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
})

const dateTimeFormat = new Intl.DateTimeFormat("de-DE", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Berlin",
})

const monthFormat = new Intl.DateTimeFormat("de-DE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
})

/** ISO date (YYYY-MM-DD) or timestamp → "08.10.2026". */
export function formatDate(value: string | null | undefined): string {
  if (!value) return EMPTY
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value)
  if (Number.isNaN(date.getTime())) return EMPTY
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    // Timestamps are shown in Berlin local date, not UTC.
    return new Intl.DateTimeFormat("de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      timeZone: "Europe/Berlin",
    }).format(date)
  }
  return dateFormat.format(date)
}

/** Timestamp (also raw Postgres "2026-10-04 18:57:05.64+00") → "04.10.2026, 20:57". */
export function formatDateTime(value: string | null | undefined): string {
  if (!value) return EMPTY
  const normalized = /^\d{4}-\d{2}-\d{2} \d/.test(value) ? value.replace(" ", "T").replace(/\+00$/, "Z") : value
  const date = new Date(normalized)
  return Number.isNaN(date.getTime()) ? EMPTY : dateTimeFormat.format(date)
}

/** "2026-09" → "September 2026". */
export function formatMonth(period: string | null | undefined): string {
  if (!period || !/^\d{4}-\d{2}$/.test(period)) return EMPTY
  return monthFormat.format(new Date(`${period}-01T00:00:00Z`))
}

const moneyFormats = new Map<string, Intl.NumberFormat>()
function moneyFormat(currency: string): Intl.NumberFormat {
  let format = moneyFormats.get(currency)
  if (!format) {
    format = new Intl.NumberFormat("de-DE", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 })
    moneyFormats.set(currency, format)
  }
  return format
}

/** Minor units (SCALE=4) → "1.234,50 €". Rounds half up to cents. */
export function formatMinor(
  minor: number | bigint | null | undefined,
  currency = "EUR",
): string {
  if (minor == null) return EMPTY
  if (typeof minor === "number" && !Number.isSafeInteger(minor)) return EMPTY
  const value = BigInt(minor)
  const negative = value < BigInt(0)
  const cents = ((negative ? -value : value) + BigInt(50)) / BigInt(100)
  try {
    const parts = moneyFormat(currency).formatToParts(Number(cents / BigInt(100)))
    const text = parts
      .map((part) => (part.type === "fraction" ? String(cents % BigInt(100)).padStart(2, "0") : part.value))
      .join("")
    return negative ? `−${text}` : text
  } catch {
    return EMPTY
  }
}

/** Decimal euro amount (number or "1234.5") → "1.234,50 €". */
export function formatAmount(
  value: number | string | null | undefined,
  currency = "EUR",
): string {
  if (value == null || value === "") return EMPTY
  const number = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(number)) return EMPTY
  try {
    return moneyFormat(currency).format(number)
  } catch {
    return `${number.toFixed(2).replace(".", ",")} ${currency}`
  }
}
