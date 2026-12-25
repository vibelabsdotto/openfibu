"use client"

import { useQuery } from "@tanstack/react-query"
import { useCallback, useEffect, useState } from "react"
import { BankingApiError, bankingError, bankingInvalidationEvent, invalidateBanking, type BankingStatus } from "@/lib/banking-api"
import { bankingStatusQuery } from "@/lib/queries"
import { queryOptions } from "@/lib/resources"
import { useOwner, type SessionOwner } from "@/lib/use-session"

const nobody = { userId: "", tenantId: "", sessionId: "" }
export type BankingAccess = { status: BankingStatus | null; owner: SessionOwner | null; loading: boolean; error: string | null; invalidated: boolean; refresh: () => void }

/** Who may manage the bank access. The sign-in behind it is checked again every 30 seconds and whenever the window comes back. */
export function useBankingAccess(userId: string): BankingAccess {
  const owner = useOwner(userId)
  const [invalidated, setInvalidated] = useState(false)
  const { data, error, isPending, refetch } = useQuery({
    ...queryOptions(bankingStatusQuery(owner ?? nobody)),
    enabled: !!owner && !invalidated && !import.meta.env.SSR,
    refetchInterval: 30_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: "always",
  })
  // A previously opened bank form must not retain secrets when session
  // verification stops working, even during a network outage.
  const lost = !!error && !!data
  useEffect(() => { if (lost) invalidateBanking() }, [lost])
  useEffect(() => {
    const invalidate = () => setInvalidated(true)
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("va-banking-session") : null
    if (channel) channel.onmessage = () => invalidateBanking()
    window.addEventListener(bankingInvalidationEvent, invalidate)
    window.addEventListener("pagehide", invalidate)
    return () => {
      channel?.close()
      window.removeEventListener(bankingInvalidationEvent, invalidate)
      window.removeEventListener("pagehide", invalidate)
    }
  }, [])
  const refresh = useCallback(() => { void refetch() }, [refetch])
  if (invalidated) return { status: null, owner: null, loading: false, error: null, invalidated, refresh }
  return {
    status: error ? null : (data ?? null), owner, loading: !!owner && isPending, invalidated, refresh,
    error: !owner ? "Die Anmeldung hat sich geändert. Bitte die Seite neu öffnen."
      : !error ? null : error instanceof BankingApiError && error.status === 404 ? "Bankabruf ist auf diesem Server nicht eingerichtet." : bankingError(error),
  }
}
