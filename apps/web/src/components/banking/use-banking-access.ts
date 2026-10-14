"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { BankingApiError, bankingError, bankingInvalidationEvent, bankingRequest, currentBankingOwner, invalidateBanking, type BankingOwner, type BankingStatus } from "@/lib/banking-api"
import { confirmedRead } from "@/lib/session-check"

export function useBankingAccess(userId: string) {
  const [state, setState] = useState<{ status: BankingStatus | null; owner: BankingOwner | null; loading: boolean; error: string | null; invalidated: boolean }>({ status: null, owner: null, loading: true, error: null, invalidated: false })
  const [revision, setRevision] = useState(0)
  const expected = useRef<BankingOwner | null>(null)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => {
    const controller = new AbortController()
    let checking = false
    let invalidated = false
    const invalidate = () => {
      invalidated = true
      controller.abort()
      expected.current = null
      setState({ status: null, owner: null, loading: false, error: null, invalidated: true })
    }
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("va-banking-session") : null
    if (channel) channel.onmessage = () => invalidateBanking()
    async function check() {
      if (checking || invalidated || controller.signal.aborted) return
      checking = true
      try {
        // Read only: dispatch the status first and confirm the owner right after it.
        const read = bankingRequest<BankingStatus>("/v1/banking/status", { signal: controller.signal })
        const check = currentBankingOwner(userId, expected.current ?? undefined, controller.signal)
        const status = await confirmedRead(read, check)
        const owner = await check
        controller.signal.throwIfAborted()
        if (typeof status.configured !== "boolean" || typeof status.can_manage !== "boolean") throw new Error("Die Bankberechtigung konnte nicht bestätigt werden.")
        expected.current = owner
        setState({ status, owner, loading: false, error: null, invalidated: false })
      } catch (cause) {
        if (!controller.signal.aborted) {
          // A previously opened bank form must not retain secrets when session
          // verification stops working, even during a network outage.
          if (expected.current) invalidateBanking()
          else setState({ status: null, owner: null, loading: false, error: cause instanceof BankingApiError && cause.status === 404 ? "Die Banking-API ist auf dieser Instanz noch nicht verfügbar. Bitte den Betreiber kontaktieren." : bankingError(cause), invalidated: false })
        }
      } finally { checking = false }
    }
    const visible = () => { if (document.visibilityState === "visible") void check() }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    window.addEventListener("focus", visible)
    window.addEventListener("pagehide", invalidate)
    document.addEventListener("visibilitychange", visible)
    const timer = window.setInterval(() => void check(), 30_000)
    void check()
    return () => {
      controller.abort()
      clearInterval(timer)
      channel?.close()
      window.removeEventListener(bankingInvalidationEvent, invalidate)
      window.removeEventListener("focus", visible)
      window.removeEventListener("pagehide", invalidate)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [userId, revision])
  return { ...state, refresh }
}
