import { useState, type FormEvent } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { authClient } from "@/lib/auth-client"
import Link from "@/lib/navigation"

/** A click, not the page view, uses up the link: mail scanners open links.
 * The password proves that the same person signed up. */
export function ConfirmEmailForm({ token }: { token: string }) {
  const [state, setState] = useState<"ready" | "busy" | "done">("ready")
  const [error, setError] = useState<string | null>(token ? null : "Dieser Link ist unvollständig. Öffne ihn noch einmal aus der Mail.")
  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const password = String(new FormData(event.currentTarget).get("password") ?? "")
    setState("busy")
    setError(null)
    try {
      const response = await fetch("/v1/users/sign-up/confirm", {
        method: "POST", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }),
      })
      const result = await response.json().catch(() => null) as { email?: string; error?: string; message?: string } | null
      if (response.ok) {
        const signedIn = result?.email ? await authClient.signIn.email({ email: result.email, password }).catch(() => null) : null
        if (signedIn?.data?.user) { window.location.replace("/onboarding"); return }
        setState("done")
        return
      }
      setError(response.status === 429 ? "Zu viele Versuche. Bitte versuche es in einer Stunde noch einmal."
        : response.status === 409 ? "Zu dieser E-Mail gibt es schon ein Konto. Bitte melde dich an."
        : result?.error === "wrong_password" && result.message ? result.message
        : response.status >= 500 ? "Das hat nicht geklappt. Bitte versuche es gleich noch einmal."
        : "Dieser Link ist abgelaufen oder wurde schon benutzt. Melde dich an oder registriere dich noch einmal.")
    } catch {
      setError("Keine Verbindung. Bitte versuche es gleich noch einmal.")
    }
    setState("ready")
  }
  return <Card>
    <CardHeader>
      <CardTitle><h1>{state === "done" ? "E-Mail bestätigt" : "E-Mail bestätigen"}</h1></CardTitle>
      <CardDescription>{state === "done" ? "Melde dich an und richte dein Unternehmen ein." : "Gib das Passwort ein, das du bei der Registrierung gewählt hast."}</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-4">
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {state === "done" ? <Link href="/sign-in" className={buttonVariants()}>Anmelden</Link>
        : <form onSubmit={(event) => void confirm(event)} aria-busy={state === "busy"}>
          <FieldGroup>
            <Field data-disabled={!token || state === "busy" || undefined}>
              <FieldLabel htmlFor="password">Passwort</FieldLabel>
              <Input id="password" name="password" type="password" autoComplete="current-password" maxLength={128} disabled={!token || state === "busy"} required />
            </Field>
            <Button type="submit" disabled={!token || state === "busy"}>{state === "busy" && <Spinner data-icon="inline-start" aria-hidden />}E-Mail bestätigen</Button>
            {error && <Link href="/sign-in" className={buttonVariants({ variant: "link" })}>Zur Anmeldung</Link>}
          </FieldGroup>
        </form>}
    </CardContent>
  </Card>
}
