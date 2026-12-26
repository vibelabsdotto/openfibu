import { closingRequest, yearPath, type YearKey } from "./annual-closing"

/** GET /v1/closings/years/:year/ebilanz/:report. Amounts are minor units. The
 * API decides what is valid and whether anything can be sent. */
export type EBilanzReportKey = "annual" | "opening"
/** Packages of the closing that are an E-Bilanz. */
export const EBILANZ_REPORT: Partial<Record<string, EBilanzReportKey>> = { ebilanz: "annual", opening_ebilanz: "opening" }
export type EBilanzRow = {
  id: string
  label: string
  depth: number
  amount: number
  previous: number | null
  tax_amount: number | null
  total: boolean
  accounts: { number: string; name: string; amount: number }[]
}
export type EBilanzTransmission = {
  id: string
  report: EBilanzReportKey
  closing_id: string
  closing_version: number
  test: boolean
  state: "sending" | "accepted" | "failed" | "refused" | "unclear" | "not_arrived"
  started_at: string
  by: string
  text: string
  messages: { text: string }[]
  ticket: string
  document_id: string | null
  reason: string
  /** The submission of this version is recorded. */
  recorded: boolean
}
export type PositionOption = { position: string; label: string }
export type EBilanzYear = {
  year: number
  report: EBilanzReportKey
  file: string
  taxonomy: string
  taxonomy_date: string
  revision: string
  period: { from: string; to: string }
  company: { name: string }
  sections: { key: string; title: string; rows: EBilanzRow[] }[]
  capital: { owner: string; kind: string; start: number; contributions: number; withdrawals: number; result: number; other: number; end: number }[]
  assets: { id: string; label: string; cost_start: number; additions: number; disposals: number; depreciation: number; end: number }[]
  transfers: { id: string; label: string; current: number; earlier: number }[]
  issues: { level: "error" | "warning"; code: string; message: string }[]
  valid: boolean
  adjustment_positions: PositionOption[]
  sending: { ready: boolean; missing: string[] }
  transmissions: EBilanzTransmission[]
}
/** valid is null while the official check is not set up on the server. */
export type EBilanzCheck = { valid: boolean | null; code: number | null; text: string; messages: { level: "error" | "warning"; text: string }[]; eric_version: string | null; missing: string[] }

const path = (year: YearKey, report: EBilanzReportKey, action = "") => yearPath(year, `/ebilanz/${report}${action}`)
/** The official program may take its time limit. */
const LONG = 180_000

export const readEBilanz = (year: YearKey, report: EBilanzReportKey) => closingRequest<EBilanzYear>(path(year, report))
export const checkEBilanz = (year: YearKey, report: EBilanzReportKey) => closingRequest<EBilanzCheck>(path(year, report, "/check"), "POST", undefined, LONG)
export function sendEBilanz(closingId: string, report: EBilanzReportKey, input: { certificate: File; pin: string; real: boolean }) {
  const body = new FormData()
  body.set("pin", input.pin)
  body.set("mode", input.real ? "real" : "test")
  if (input.real) body.set("confirm", "send")
  body.set("certificate", input.certificate)
  return closingRequest<{ transmission: EBilanzTransmission; note: string }>(`/v1/closings/${closingId}/ebilanz/${report}/send`, "POST", body, LONG)
}
export const clearEBilanz = (year: YearKey, id: string, reason: string) =>
  closingRequest<{ transmissions: EBilanzTransmission[] }>(yearPath(year, `/ebilanz/transmissions/${id}/not-arrived`), "POST", { reason })
