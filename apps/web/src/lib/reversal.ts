/** The day of a reversal without a choice: the day of the booking while its
 * month is open, else the first day of the first open month after it. Same rule
 * as the server (`bookings/reversal.ts`). */
export function reversalDay(original: string, locked: ReadonlySet<string>): string {
  if (!locked.has(original.slice(0, 7))) return original
  let [year, month] = original.split("-").map(Number)
  let period: string
  do {
    month += 1
    if (month > 12) { month = 1; year += 1 }
    period = `${year}-${String(month).padStart(2, "0")}`
  } while (locked.has(period))
  return `${period}-01`
}
