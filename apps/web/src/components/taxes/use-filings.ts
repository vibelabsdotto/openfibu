"use client"

import { useEffect, useMemo, useState } from "react"
import { authClient } from "@/lib/auth-client"
import { bookkeepingError, bookkeepingRequest, ownerKey, type BookkeepingOwner } from "@/lib/bookkeeping-api"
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
  const key = owner ? `${ownerKey(owner)}:${revision}` : ""
  const [result, setResult] = useState<{ key: string; filings: Filing[] | null; locked: Set<string> | null; error: string | null } | null>(null)

  useEffect(() => {
    if (!owner) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
    Promise.all([
      bookkeepingRequest<{ data?: unknown[] }>(owner, "/v1/filings?kind=ustva&limit=100", signal),
      bookkeepingRequest<unknown>(owner, "/v1/periods", signal),
    ]).then(([filings, periods]) => {
      if (controller.signal.aborted) return
      const rows = Array.isArray(periods) ? periods as { period?: unknown; locked?: unknown }[] : []
      setResult({
        key,
        filings: (filings?.data ?? []).map(parseFiling),
        locked: new Set(rows.filter((row) => row?.locked === true && typeof row.period === "string").map((row) => row.period as string)),
        error: null,
      })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setResult({ key, filings: null, locked: null, error: bookkeepingError(cause) })
    })
    return () => controller.abort()
  }, [owner, key])

  if (!owner) return { owner: null, filings: null, locked: null, error: session.isPending ? null : "Die Anmeldung konnte nicht bestätigt werden.", loading: session.isPending }
  if (result?.key !== key) return { owner, filings: null, locked: null, error: null, loading: true }
  return { owner, filings: result.filings, locked: result.locked, error: result.error, loading: false }
}
