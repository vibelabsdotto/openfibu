"use client"

import { useEffect, useMemo, useState } from "react"
import { authClient } from "@/lib/auth-client"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { parseTaxCaseCatalog, type TaxCaseCatalog } from "@/lib/tax-model"

export type TaxCatalogResource = { data: TaxCaseCatalog | null; loading: boolean; error: string | null }
export function useTaxCaseCatalog(userId: string, expected?: { tenantId: string; sessionId?: string }, revision = 0): TaxCatalogResource {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  const tenantId = user?.tenantId
  const sessionId = session.data?.session.id
  const authorized = !session.error && !user?.disabled && user?.id === userId && !!tenantId && !!sessionId
    && (!expected || (expected.tenantId === tenantId && (!expected.sessionId || expected.sessionId === sessionId)))
  const token = useMemo(() => ({ userId, tenantId, sessionId, authorized, revision }), [userId, tenantId, sessionId, authorized, revision])
  const [result, setResult] = useState<{ token: object; data: TaxCaseCatalog | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!authorized || !tenantId || !sessionId) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    const owner: BookkeepingOwner = { userId, tenantId, sessionId }
    void bookkeepingRequest<unknown>(owner, "/v1/bookings/tax-cases", signal).then((value) => {
      const data = parseTaxCaseCatalog(value)
      if (!controller.signal.aborted) setResult({ token, data, error: data ? null : "Der Steuerfallkatalog ist unvollständig. Kein Supportstatus ableitbar." })
    }).catch((cause) => {
      if (!controller.signal.aborted) setResult({ token, data: null, error: bookkeepingError(cause) })
    })
    return () => controller.abort()
  }, [authorized, userId, tenantId, sessionId, token])
  if (!authorized) return { data: null, loading: session.isPending, error: session.isPending ? null : "Der Steuerfallkatalog ist in dieser Sitzung nicht bestätigt." }
  return result?.token === token ? { data: result.data, loading: false, error: result.error } : { data: null, loading: true, error: null }
}
