import type { BookkeepingAccount } from "@/lib/bookkeeping-api"
import { formatMinor } from "@/lib/format"

/** `GET /v1/bookings/whole-cents`: drafts with fractions of a cent and what they become. Amounts in minor units. */
export type WholeCentsPreview = {
  fingerprint: string
  count: number
  items: {
    id: string; type: string; booking_date: string; document_number: string; notes: string
    debit_account_number: string | null; credit_account_number: string | null
    amount: number; tax_amount: number; new_amount: number; new_tax_amount: number; removed: boolean
  }[]
  total_before: number
  total_after: number
  remaining: { document_number?: string; account_number?: string; bank_id?: string; amount: number }[]
  not_adjustable: { id: string; booking_date: string; document_number: string; notes: string; amount: number }[]
}
/** `GET /v1/bookings/rounding-difference?period=`: posted remainders below one cent, per account. */
export type RoundingDifference = {
  period: string; date: string; fingerprint: string
  account_number: string; account_name: string | null
  items: { account_id: BookkeepingAccount["id"]; account_number: string; account_name: string; balance: number; difference: number }[]
  blocking_issues: { code: string; message: string }[]
}

const plain = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 4 })
/** Shows the fraction of a cent, which every other view rounds away. */
export const formatExact = (minor: number) => `${plain.format(minor / 10000)} €`.replace("-", "\u2212")
/** Usual two decimals; the fraction shows where one is left. */
export const exactMoney = (minor: number, currency: string) => currency === "EUR" && minor % 100 !== 0 ? formatExact(minor) : formatMinor(minor, currency)
