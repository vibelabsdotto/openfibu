import { sameIds, type JournalRow } from "@/lib/bookkeeping-api"
import { parseDocumentAmount } from "@/lib/documents"

const CENT = BigInt(100)
const halfUp = (value: bigint, divisor: bigint) => (value * BigInt(2) + divisor) / (divisor * BigInt(2))

/** Splits a receipt total into net and VAT the way § 35 Abs. 1 UStDV reads a
 * small-amount invoice: the tax comes out of the total and is rounded once to
 * the cent. Amounts are minor units (10000 per euro). */
export function splitGross(gross: bigint, rate: number): { net: bigint; tax: bigint } {
  const hundredths = BigInt(Math.round(rate * 100))
  const net = halfUp(gross * BigInt(10000), BigInt(10000) + hundredths)
  const tax = halfUp(gross - net, CENT) * CENT
  return { net: gross - tax, tax }
}

/** Receipt amount in minor units; `null` while empty, `undefined` when unusable. */
export function parseGross(input: string): bigint | null | undefined {
  const cents = parseDocumentAmount(input)
  if (cents === null) return null
  return cents === undefined || cents <= 0 ? undefined : BigInt(cents) * CENT
}

/** Minor units as the decimal string the API takes, always with two places. */
export function amountWire(minor: bigint): string {
  const cents = minor / CENT
  return `${cents / CENT}.${String(cents % CENT).padStart(2, "0")}`
}

export type BookingPayload = {
  type: "entry"; posting_kind: "manual" | "payment"; coa_id: string; counter_coa_id: string
  booking_date: string; tax_date: string | null; amount_eur: string; tax_amount_eur?: string
  document_id?: string; notes: string; rationale?: string
}

/** The booking a lost answer may have created: new since the last look and equal in every sent fact. */
export function findCreated(rows: JournalRow[], known: string[], payload: BookingPayload, minor: { amount: bigint; tax: bigint | null }): JournalRow | undefined {
  return rows.find((row) => !known.includes(row.id) && row.lifecycle === "draft" && BigInt(row.amount) === minor.amount && (minor.tax === null || BigInt(row.tax_amount) === minor.tax) &&
    row.booking_date === payload.booking_date && row.notes === payload.notes && row.debit_account?.id === payload.coa_id && row.credit_account?.id === payload.counter_coa_id &&
    sameIds(row.documents.map((item) => item.id), payload.document_id ? [payload.document_id] : []))
}
