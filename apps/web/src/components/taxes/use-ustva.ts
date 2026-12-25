import { fixedCatalogue, useResourceQuery, type ResourceQuery } from "@/lib/resources"
import { ustvaReadError, ustvaReportQuery } from "@/lib/tax-queries"
import { useOwner } from "@/lib/use-session"
import { fetchUstvaYears, type TaxMethod } from "@/lib/ustva"

export function useUstva(userId: string, period: string, method: TaxMethod, revision: number, enabled = true) {
  const owner = useOwner(userId)
  const identity = owner ? `${owner.userId}:${owner.tenantId}:${owner.sessionId}` : ""
  const result = useResourceQuery(ustvaReportQuery(owner ?? nobody, period, method), ustvaReadError, { revision, enabled: !!owner && enabled })
  if (!owner) return { data: null, error: "Die Anmeldung konnte nicht bestätigt werden. Bitte im ursprünglichen Konto erneut anmelden.", loading: false, refreshing: false, identity }
  return { ...result, identity }
}
const nobody = { userId: "", tenantId: "", sessionId: "" }

export const ustvaYears: ResourceQuery<string[]> = { queryKey: ["tax", "/v1/ustva/cases"], load: fetchUstvaYears, staleTime: fixedCatalogue }
/** Formularjahre aus `GET /v1/ustva/cases`. Bis zur Antwort nur das Jahr des gewählten Zeitraums. */
export function useUstvaYears(year: string): string[] {
  const { data } = useResourceQuery(ustvaYears, String)
  return [...new Set([...(data ?? []), year])].sort()
}
