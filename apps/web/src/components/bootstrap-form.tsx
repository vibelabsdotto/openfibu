"use client"

import { useRef, useState, type FormEvent } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { authClient } from "@/lib/auth-client"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"

const PASSWORD_HINT = "12 bis 128 Zeichen."
const UNCONFIRMED_ERROR = "Die Einrichtung konnte nicht bestätigt werden. Bitte prüfe zuerst die Anmeldung mit deiner E-Mail und deinem gewählten Passwort. Falls das nicht klappt, versuche es später erneut."

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function returnedEmail(result: unknown): string | null {
  if (!isRecord(result)) return null
  const email = result.email
  if (typeof email !== "string" || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  return email
}

export function BootstrapForm({ alreadySetUp = false, className, ...props }: React.ComponentProps<"div"> & { alreadySetUp?: boolean }) {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [exists, setExists] = useState(alreadySetUp)
  const [email, setEmail] = useState<string | null>(null)
  const disabled = busy || unconfirmed

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || unconfirmed || exists || email) return
    const form = event.currentTarget
    if (!form.checkValidity()) return
    // Read the native fields at submission, including vault autofill without change events.
    const data = new FormData(form)
    const emailValue = String(data.get("email") ?? "").trim()
    const name = data.get("name")
    const nameValue = typeof name === "string" ? name.trim() : ""
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      // Values go straight from the form into the request body: the password is
      // never copied into component state or logs.
      const response = await fetch("/v1/users/bootstrap", {
        method: "POST",
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: emailValue,
          ...(nameValue ? { name: nameValue } : {}),
          password: data.get("password"),
        }),
      })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        if (response.status >= 500 || response.status === 408) {
          // A lost response can follow a committed creation. Never retry this write automatically.
          setUnconfirmed(true)
          setError(UNCONFIRMED_ERROR)
        } else if (response.status === 409) {
          setExists(true)
        } else if (response.status === 429) {
          setError("Zu viele Versuche. Bitte warte einen Moment, bevor du es erneut versuchst.")
        } else if (response.status === 401 || response.status === 403) {
          setError("Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte öffne diese Seite über die reguläre OpenFibu-Adresse.")
        } else if (response.status === 400 || response.status === 422) {
          setError("Die Angaben wurden abgelehnt. Bitte prüfe E-Mail, Namen und die Passwortlänge.")
        } else {
          setError("Der Benutzer konnte nicht erstellt werden. Bitte versuche es später erneut.")
        }
        return
      }
      const confirmed = returnedEmail(result)
      if (!confirmed) {
        setUnconfirmed(true)
        setError(UNCONFIRMED_ERROR)
        return
      }
      // Straight on to the setup; without a sign-in the login page takes over.
      const signedIn = await authClient.signIn.email({ email: confirmed, password: String(data.get("password") ?? "") }).catch(() => null)
      form.reset()
      data.delete("email")
      data.delete("name")
      data.delete("password")
      if (signedIn?.data?.user) { window.location.replace("/onboarding"); return }
      setEmail(confirmed)
    } catch {
      setUnconfirmed(true)
      setError(UNCONFIRMED_ERROR)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <div className={cn("flex flex-col gap-6", className)} {...props}>
      <Card>
        <CardHeader>
          <CardTitle><h1>{email ? "Benutzer erstellt" : exists ? "OpenFibu ist eingerichtet" : "Ersten Benutzer erstellen"}</h1></CardTitle>
          <CardDescription>
            {email ? "Dein Konto ist eingerichtet. Du bist Inhaber."
              : exists ? "Es gibt schon einen Benutzer."
              : "Lege das erste Konto an. Es wird Inhaber und kann weitere Benutzer einladen."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {email ? (
            <Alert role="status">
              <AlertDescription className="break-all">
                Du kannst dich jetzt mit {email} und deinem gewählten Passwort anmelden.
              </AlertDescription>
            </Alert>
          ) : exists ? (
            <Alert>
              <AlertDescription>
                Melde dich mit deinem Konto an. Neue Benutzer lädt ein Inhaber unter Einstellungen, Benutzer und Zugriff ein.
              </AlertDescription>
            </Alert>
          ) : (
            <form onSubmit={handleSubmit} aria-busy={busy}>
              <FieldGroup>
                <Field data-disabled={disabled || undefined}>
                  <FieldLabel htmlFor="email">E-Mail</FieldLabel>
                  <Input
                    id="email" name="email" type="email" autoComplete="email" autoCapitalize="none" spellCheck={false}
                    placeholder="name@beispiel.de" maxLength={320} disabled={disabled} required
                  />
                </Field>
                <Field data-disabled={disabled || undefined}>
                  <FieldLabel htmlFor="name">Name (optional)</FieldLabel>
                  <Input id="name" name="name" type="text" autoComplete="name" maxLength={100} disabled={disabled} />
                </Field>
                <Field data-disabled={disabled || undefined}>
                  <FieldLabel htmlFor="password">Passwort</FieldLabel>
                  <Input
                    id="password" name="password" type="password" autoComplete="new-password"
                    minLength={12} maxLength={128} required disabled={disabled}
                    aria-describedby="bootstrap-password-hint"
                  />
                  <FieldDescription id="bootstrap-password-hint">{PASSWORD_HINT}</FieldDescription>
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <Field>
                  <Button type="submit" disabled={disabled}>
                    {busy && <Spinner data-icon="inline-start" aria-label="Benutzer wird erstellt" />}
                    {busy ? "Wird erstellt…" : "Benutzer erstellen"}
                  </Button>
                </Field>
              </FieldGroup>
            </form>
          )}
        </CardContent>
        <CardFooter>
          <Link href="/sign-in" className={cn(buttonVariants({ variant: "link" }), "w-full")}>
            Zur Anmeldung
          </Link>
        </CardFooter>
      </Card>
    </div>
  )
}