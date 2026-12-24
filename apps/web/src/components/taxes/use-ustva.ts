import { useResource } from "@/lib/resources"
import {confirmedRead} from "@/lib/session-check"
import { useEffect, useState } from "react"
import { authClient } from "@/lib/auth-client"
import { currentDocumentOwner } from "@/lib/document-api"
import { fetchUstvaYears, parseUstvaReport, ustvaUnavailableMessage, type TaxMethod, type UstvaReport } from "@/lib/ustva"

export function useUstva(userId: string, period: string, method: TaxMethod, revision: number) {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string } | undefined
  const identity = `${user?.id ?? ""}:${user?.tenantId ?? ""}:${session.data?.session.id ?? ""}`
  const authorized = user?.id === userId && !!user?.tenantId && !!session.data?.session.id && !session.error

  const result = useResource(["tax",identity,period,method],revision,authorized,async signal=>{
        const response = await confirmedRead(fetch(`/v1/ustva/preview?${new URLSearchParams({ month: period, method })}`, {
          method: "GET", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
        }),currentDocumentOwner(userId,{userId,tenantId:user!.tenantId!},signal))
        if (response.status === 401) throw new Error("Deine Sitzung ist abgelaufen. Bitte erneut anmelden.")
        if (response.status === 403) throw new Error("Dir fehlt die Berechtigung für die Steuerberechnung.")
        if (!response.ok) {
          // Gesperrte Formularjahre (z. B. 2027 ohne amtliches Muster) nennen ihren Grund selbst.
          const unavailable = ustvaUnavailableMessage(await response.json().catch(() => null))
          throw new Error(unavailable ?? "Die Umsatzsteuerberechnung konnte nicht geladen werden. Bitte erneut versuchen.")
        }
        return parseUstvaReport(await response.json(),period,method)
  }, error=>error instanceof Error && error.name==="Error" ? error.message : "Die Verbindung wurde unterbrochen. Versuche es erneut.")
  if (!authorized) return { data: null, error: session.isPending ? null : "Die Anmeldung konnte nicht bestätigt werden. Bitte im ursprünglichen Konto erneut anmelden.", loading: session.isPending, identity }
  return {...result,identity}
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
