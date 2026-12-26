"use client"

import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { rarelyChanged, useResourceQuery, type ResourceQuery } from "@/lib/resources"
import { parseTaxCaseCatalog, type TaxCaseCatalog } from "@/lib/tax-model"
import { useOwner } from "@/lib/use-session"

export type TaxCatalogResource = { data: TaxCaseCatalog | null; loading: boolean; error: string | null }
export const taxCasesQuery = (owner: BookkeepingOwner): ResourceQuery<TaxCaseCatalog | null> => ({
  queryKey: ["tax-cases", owner, "/v1/bookings/tax-cases"],
  load: async (signal) => parseTaxCaseCatalog(await bookkeepingRequest<unknown>(owner, "/v1/bookings/tax-cases", signal)),
  staleTime: rarelyChanged,
})
const nobody = { userId: "", tenantId: "", sessionId: "" }
export function useTaxCaseCatalog(userId: string, expected?: { tenantId: string; sessionId?: string }, revision = 0): TaxCatalogResource {
  const signedIn = useOwner(userId)
  const owner = signedIn && (!expected || (expected.tenantId === signedIn.tenantId && (!expected.sessionId || expected.sessionId === signedIn.sessionId))) ? signedIn : null
  const { data, loading, error } = useResourceQuery(taxCasesQuery(owner ?? nobody), bookkeepingError, { revision, enabled: !!owner })
  if (!owner) return { data: null, loading: false, error: "Der Steuerfallkatalog ist in dieser Sitzung nicht bestätigt." }
  return { data, loading, error: error ?? (loading || data ? null : "Der Steuerfallkatalog ist unvollständig. Kein Supportstatus ableitbar.") }
}
