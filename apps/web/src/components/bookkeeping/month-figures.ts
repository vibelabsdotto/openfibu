"use client"

import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { monthTaxPath } from "@/lib/queries"
import { useBookkeepingResource } from "./use-bookkeeping-resource"

type UstvaMonthRaw = Record<string, unknown> & {
  draft_totals?: Record<string, unknown>
  official_form?: { fields?: Array<{ kz?: unknown; minor?: unknown }> } | null
}
export type MonthTax = {
  /** Kz 83 of the official form when available, else the journal balance. */
  due: number
  journalDue: number
  output: number
  input: number
  draftDue: number
  draftCount: number
}

const inputFields = ["kz66_input_tax", "kz61_input_eu_acquisition", "kz62_input_eu_import", "kz67_input_rc"]
const int = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? value : null

/** Month figures from the existing UStVA preview (method of the company profile, includes drafts). */
export function monthTax(raw: UstvaMonthRaw | null): MonthTax | null {
  if (!raw) return null
  const journalDue = int(raw.kz83_balance)
  const inputs = inputFields.map((field) => int(raw[field]))
  const draftDue = int(raw.draft_totals?.kz83_balance)
  const draftCount = int(raw.draft_booking_count)
  if (journalDue === null || inputs.some((value) => value === null) || draftDue === null || draftCount === null) return null
  const input = inputs.reduce<number>((sum, value) => sum + (value ?? 0), 0)
  const form = Array.isArray(raw.official_form?.fields) ? raw.official_form.fields.find((field) => field?.kz === "83") : undefined
  const formDue = int(form?.minor)
  return { due: formDue ?? journalDue, journalDue, output: journalDue + input, input, draftDue, draftCount }
}

export function useMonthTax(owner: BookkeepingOwner, period: string | null, revision = 0) {
  const resource = useBookkeepingResource<UstvaMonthRaw>(owner, period ? monthTaxPath(period) : null, revision)
  return { tax: monthTax(resource.data), loading: resource.loading, error: resource.error }
}
