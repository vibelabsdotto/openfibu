import { apiFetch } from "@/lib/changes"
import { confirmedRead } from "@/lib/session-check"
import { currentBankingOwner } from "@/lib/banking-api"
import { getRouteApi } from "@tanstack/react-router"
import { useResource } from "@/lib/resources"

export type DashboardResource<T> = {
  data: T | null
  error: string | null
  loading: boolean
}

export function useDashboardResource<T>(path: string, revision: number): DashboardResource<T> {
  const { session } = getRouteApi("/_app").useRouteContext()
  return useResource(
    ["dashboard", session.scope, path],
    revision,
    true,
    async (signal) => {
      const pending = apiFetch(path, { credentials: "same-origin", cache: "no-store", redirect: "error", signal })
      const response = path.startsWith("/v1/bank")
        ? await confirmedRead(pending, currentBankingOwner(session.user.id, session.owner, signal))
        : await pending
      if (response.status === 401) throw new Error("Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.")
      if (response.status === 403) throw new Error("Dir fehlt die Berechtigung für diese Daten.")
      if (!response.ok) throw new Error("Die Daten konnten nicht geladen werden. Bitte versuche es erneut.")
      return (await response.json()) as T
    },
    (error) =>
      error instanceof Error && error.name === "Error"
        ? error.message
        : "Die Verbindung wurde unterbrochen. Versuche es erneut.",
  )
}
