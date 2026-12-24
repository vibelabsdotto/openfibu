import { useResource } from "@/lib/resources"
import { useMemo } from "react"
import { authClient } from "@/lib/auth-client"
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

/** Abgabeakten der UStVA und Monatsstatus, beides nur lesend. */
export function useFilings(userId: string, revision: number): FilingsResource {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  const tenantId = user?.tenantId
  const sessionId = session.data?.session.id
  const authenticated = !session.error && !user?.disabled && user?.id === userId && !!tenantId && !!sessionId
  const owner = useMemo(() => authenticated && tenantId && sessionId ? { userId, tenantId, sessionId } : null, [authenticated, userId, tenantId, sessionId])
  const result = useResource(["tax",owner,"filings"],revision,!!owner,async signal=>{
    if(!owner) throw Error()
    const [filings,periods] = await Promise.all([
      bookkeepingRequest<{ data?: unknown[] }>(owner, "/v1/filings?kind=ustva&limit=100", signal),
      bookkeepingRequest<unknown>(owner, "/v1/periods", signal),
    ])
      const rows = Array.isArray(periods) ? periods as { period?: unknown; locked?: unknown }[] : []
      return {
        filings: (filings?.data ?? []).map(parseFiling),
        locked: new Set(rows.filter((row) => row?.locked === true && typeof row.period === "string").map((row) => row.period as string)),
      }
  },bookkeepingError)
  if (!owner) return { owner: null, filings: null, locked: null, error: session.isPending ? null : "Die Anmeldung konnte nicht bestätigt werden.", loading: session.isPending }
  return {owner,filings:result.data?.filings??null,locked:result.data?.locked??null,loading:result.loading,error:result.error}
}
