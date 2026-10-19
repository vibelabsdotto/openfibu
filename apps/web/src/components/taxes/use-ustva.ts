"use client"

import { useEffect, useState } from "react"
import { authClient } from "@/lib/auth-client"
import { currentDocumentOwner } from "@/lib/document-api"
import { fetchUstvaYears, parseUstvaReport, ustvaUnavailableMessage, type TaxMethod, type UstvaReport } from "@/lib/ustva"

export function useUstva(userId: string, period: string, method: TaxMethod, revision: number) {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string } | undefined
  const identity = `${user?.id ?? ""}:${user?.tenantId ?? ""}:${session.data?.session.id ?? ""}`
  const parameters = `${userId}:${identity}:${period}:${method}:${revision}`
  const [request, setRequest] = useState({ parameters, generation: 0 })
  // A → B → A is a new read, even if the last completed result belongs to A.
  // Reset the identity during render so stale totals never reach the screen.
  if (request.parameters !== parameters)
    setRequest({ parameters, generation: request.generation + 1 })
  const key = `${parameters}:${request.generation}`
  const [result, setResult] = useState<{ key: string; data: UstvaReport | null; error: string | null } | null>(null)
  const authorized = user?.id === userId && !!user?.tenantId && !!session.data?.session.id && !session.error

  useEffect(() => {
    if (!authorized) return
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    let active = true
    async function load() {
      try {
        const owner = await currentDocumentOwner(userId, undefined, controller.signal)
        if (`${owner.userId}:${owner.tenantId}` !== `${user?.id}:${user?.tenantId}`)
          throw new Error("Konto oder Unternehmen gewechselt. Bitte die Seite erneut öffnen.")
        const response = await fetch(`/v1/ustva/preview?${new URLSearchParams({ month: period, method })}`, {
          method: "GET", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal,
        })
        if (response.status === 401) throw new Error("Deine Sitzung ist abgelaufen. Bitte erneut anmelden.")
        if (response.status === 403) throw new Error("Dir fehlt die Berechtigung für die Steuerberechnung.")
        if (!response.ok) {
          // Gesperrte Formularjahre (z. B. 2027 ohne amtliches Muster) nennen ihren Grund selbst.
          const unavailable = ustvaUnavailableMessage(await response.json().catch(() => null))
          throw new Error(unavailable ?? "Die Umsatzsteuerberechnung konnte nicht geladen werden. Bitte erneut versuchen.")
        }
        const data = parseUstvaReport(await response.json(), period, method)
        await currentDocumentOwner(userId, owner, controller.signal)
        if (active) setResult({ key, data, error: null })
      } catch (error) {
        if (active) setResult({ key, data: null, error: error instanceof Error && error.name === "Error"
          ? error.message : "Die Verbindung wurde unterbrochen oder hat zu lange gedauert. Bitte erneut versuchen." })
      } finally { clearTimeout(timeout) }
    }
    void load()
    return () => { active = false; clearTimeout(timeout); controller.abort() }
  }, [authorized, key, userId, user?.id, user?.tenantId, period, method])

  if (!authorized) return { data: null, error: session.isPending ? null : "Die Anmeldung konnte nicht bestätigt werden. Bitte im ursprünglichen Konto erneut anmelden.", loading: session.isPending, identity }
  if (request.parameters !== parameters || result?.key !== key) return { data: null, error: null, loading: true, identity }
  return { data: result.data, error: result.error, loading: false, identity }
}

/** Formularjahre aus `GET /v1/ustva/cases`. Bis zur Antwort nur das Jahr des gewählten Zeitraums. */
export function useUstvaYears(userId: string, year: string): string[] {
  const [supported, setSupported] = useState<string[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetchUstvaYears(controller.signal).then(setSupported, () => undefined)
    return () => controller.abort()
  }, [userId])
  return [...new Set([...(supported ?? []), year])].sort()
}
