import { useResourceQuery, type ResourceQuery } from "@/lib/resources"
import { useOwner } from "@/lib/use-session"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { parseFiling, type Filing } from "@/lib/ustva"

export type FilingsResource = {
  owner: BookkeepingOwner | null
  filings: Filing[] | null
  /** Gesperrte Monate (YYYY-MM). Nicht gelistete Monate sind offen. */
  locked: Set<string> | null
  error: string | null
  loading: boolean
}

type Filings = { filings: Filing[]; locked: Set<string> }
export const filingsQuery = (owner: BookkeepingOwner): ResourceQuery<Filings> => ({
  queryKey: ["tax", owner, "/v1/filings"],
  load: async (signal) => {
    const [filings, periods] = await Promise.all([
      bookkeepingRequest<{ data?: unknown[] }>(owner, "/v1/filings?kind=ustva&limit=100", signal),
      bookkeepingRequest<unknown>(owner, "/v1/periods", signal),
    ])
    const rows = Array.isArray(periods) ? (periods as { period?: unknown; locked?: unknown }[]) : []
    return {
      filings: (filings?.data ?? []).map(parseFiling),
      locked: new Set(rows.filter((row) => row?.locked === true && typeof row.period === "string").map((row) => row.period as string)),
    }
  },
})
const nobody = { userId: "", tenantId: "", sessionId: "" }

/** Abgabeakten der UStVA und Monatsstatus, beides nur lesend. */
export function useFilings(userId: string, revision: number): FilingsResource {
  const owner = useOwner(userId)
  const { data, loading, error } = useResourceQuery(filingsQuery(owner ?? nobody), bookkeepingError, { revision, enabled: !!owner })
  if (!owner) return { owner: null, filings: null, locked: null, error: "Die Anmeldung konnte nicht bestätigt werden.", loading: false }
  return { owner, filings: data?.filings ?? null, locked: data?.locked ?? null, loading, error }
}
