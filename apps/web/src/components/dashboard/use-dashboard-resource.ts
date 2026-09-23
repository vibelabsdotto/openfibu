"use client"

import { useEffect, useMemo, useState } from "react"

export type DashboardResource<T> = {
  data: T | null
  error: string | null
  loading: boolean
}

/** Same-origin reads only. A previous filter's result is never shown as current. */
export function useDashboardResource<T>(
  path: string,
  revision: number,
): DashboardResource<T> {
  // A → B → A is a new request, not a return to A's previous result.
  const key = useMemo(() => ({ path, revision }), [path, revision])
  const [result, setResult] = useState<{
    key: typeof key
    data: T | null
    error: string | null
  } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    let active = true

    async function load() {
      try {
        const response = await fetch(path, {
          credentials: "same-origin",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        })
        if (response.status === 401)
          throw new Error(
            "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an.",
          )
        if (response.status === 403)
          throw new Error("Dir fehlt die Berechtigung für diese Daten.")
        if (!response.ok)
          throw new Error(
            "Die Daten konnten nicht geladen werden. Bitte versuche es erneut.",
          )
        const data: T = await response.json()
        controller.signal.throwIfAborted()
        if (active) setResult({ key, data, error: null })
      } catch (error) {
        if (active)
          setResult({
            key,
            data: null,
            error:
              error instanceof Error && error.name === "Error"
                ? error.message
                : "Die Verbindung wurde unterbrochen. Bitte versuche es erneut.",
          })
      } finally {
        clearTimeout(timeout)
      }
    }

    void load()
    return () => {
      active = false
      clearTimeout(timeout)
      controller.abort()
    }
  }, [path, key])

  if (result?.key !== key) return { data: null, error: null, loading: true }
  return { data: result.data, error: result.error, loading: false }
}
