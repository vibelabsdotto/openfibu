"use client"

import { useEffect, useState } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { connectRequest, resumeConnect } from "@/lib/connect-request"

type DevUser = {
  id: string
  name: string
  email: string
  role: string
}

/** Local passwordless sign-in. The API only exposes the endpoints in development. */
export function DevLogin() {
  const [users, setUsers] = useState<DevUser[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    fetch("/api/auth/dev-login/users", {
      credentials: "include",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { users?: DevUser[] } | null) => setUsers(data?.users ?? []))
      .catch(() => {
        if (!controller.signal.aborted) setUsers([])
      })
    return () => controller.abort()
  }, [])

  async function signIn(userId: string) {
    setBusy(userId)
    setError(null)
    try {
      const response = await fetch("/api/auth/dev-login", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId }),
      })
      if (!response.ok) throw new Error(String(response.status))
      const request = connectRequest(window.location.search)
      window.location.replace((request && resumeConnect(request)) || "/")
    } catch {
      setError("Dev-Anmeldung fehlgeschlagen. Läuft die API im Dev-Modus?")
      setBusy(null)
    }
  }

  if (!users?.length) return null

  return (
    <section aria-labelledby="dev-login-title" className="flex flex-col gap-2 rounded-lg border border-dashed p-3">
      <h2 id="dev-login-title" className="text-xs font-medium text-muted-foreground">Dev-Zugang, nur lokal, ohne Passwort</h2>
      <div className="flex flex-col gap-1">
        {users.map((user) => (
          <Button
            key={user.id}
            variant="ghost"
            size="sm"
            className="h-auto justify-start py-1.5 text-left"
            disabled={busy !== null}
            onClick={() => signIn(user.id)}
          >
            {busy === user.id && <Spinner />}
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{user.name}</span>
              <span className="truncate text-xs text-muted-foreground">
                {user.email}
              </span>
            </span>
          </Button>
        ))}
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </section>
  )
}
