const currencyFormat = new Intl.NumberFormat("de-DE", {
  style: "currency",
  currency: "EUR",
})

/** SCALE=4, round half up before formatting. Never sum rounded euro values. */
export function money(minor: number): string {
  if (!Number.isSafeInteger(minor)) return "Nicht verfügbar"
  const absolute = BigInt(Math.abs(minor))
  const cents = (absolute + BigInt(50)) / BigInt(100)
  return currencyFormat.format((Number(cents) / 100) * (minor < 0 ? -1 : 1))
}

export function sumMoney(values: number[]): number {
  if (!values.every(Number.isSafeInteger)) throw new Error("Ungültiger Geldbetrag")
  const result = Number(values.reduce((total, value) => total + BigInt(value), BigInt(0)))
  if (!Number.isSafeInteger(result))
    throw new Error("Ungültiger Geldbetrag")
  return result
}

export function shortDate(value: string): string {
  const date = new Date(value.length === 10 ? `${value}T12:00:00Z` : value)
  if (Number.isNaN(date.getTime())) return "Datum unbekannt"
  return new Intl.DateTimeFormat("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Europe/Berlin",
  }).format(date)
}
