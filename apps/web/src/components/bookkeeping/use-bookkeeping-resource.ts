"use client"

import { useEffect, useMemo, useState } from "react"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"

export function useBookkeepingResource<T>(owner: BookkeepingOwner, path: string | null, revision = 0) {
  // Each transition owns a distinct token, including A → B → A.
  const token = useMemo(() => ({ userId: owner.userId, tenantId: owner.tenantId, sessionId: owner.sessionId, path, revision }), [owner.userId, owner.tenantId, owner.sessionId, path, revision])
  const [result, setResult] = useState<{ token: object; data: T | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    void bookkeepingRequest<T>(owner, path, signal).then((data) => {
      if (!controller.signal.aborted) setResult({ token, data, error: null })
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ token, data: null, error: bookkeepingError(error) })
    })
    return () => controller.abort()
  }, [owner, path, token])
  const current = result?.token === token ? result : null
  return { data: current?.data ?? null, error: current?.error ?? null, loading: !!path && !current }
}
