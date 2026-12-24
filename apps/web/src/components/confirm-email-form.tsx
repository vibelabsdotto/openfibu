import { useState } from "react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import Link from "@/lib/navigation"

/** A click, not the page view, uses up the link: mail scanners open links. */
export function ConfirmEmailForm({ token }: { token: string }) {
  const [state, setState] = useState<"ready" | "busy" | "done">("ready")
  const [error, setError] = useState<string | null>(token ? null : "Dieser Link ist unvollständig. Öffne ihn noch einmal aus der Mail.")
  async function confirm() {
    setState("busy")
    setError(null)
    try {
      const response = await fetch("/v1/users/sign-up/confirm", {
        method: "POST", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
      })
      if (response.ok) { setState("done"); return }
      setError(response.status === 429 ? "Zu viele Versuche. Bitte versuche es in einer Stunde noch einmal."
        : response.status === 409 ? "Zu dieser E-Mail gibt es schon ein Konto. Bitte melde dich an."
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
      <CardDescription>{state === "done" ? "Melde dich an und richte dein Unternehmen ein." : "Damit ist dein OpenFibu-Konto fertig."}</CardDescription>
    </CardHeader>
    <CardContent className="flex flex-col gap-4">
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {state === "done" ? <Link href="/sign-in" className={buttonVariants()}>Anmelden</Link>
        : <>
          <Button disabled={!token || state === "busy"} onClick={() => void confirm()}>{state === "busy" && <Spinner data-icon="inline-start" aria-hidden />}E-Mail bestätigen</Button>
          {error && <Link href="/sign-in" className={buttonVariants({ variant: "link" })}>Zur Anmeldung</Link>}
        </>}
    </CardContent>
  </Card>
}
