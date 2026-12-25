import { getRouteApi } from "@tanstack/react-router"
import { dashboardQuery } from "@/lib/queries"
import { useResourceQuery } from "@/lib/resources"

export type DashboardResource<T> = {
  data: T | null
  error: string | null
  loading: boolean
}

export function useDashboardResource<T>(path: string, revision: number): DashboardResource<T> {
  const { session } = getRouteApi("/_app").useRouteContext()
  return useResourceQuery(
    dashboardQuery<T>(session, path),
    (error) =>
      error instanceof Error && error.name === "Error"
        ? error.message
        : "Die Verbindung wurde unterbrochen. Versuche es erneut.",
    { revision },
  )
}
