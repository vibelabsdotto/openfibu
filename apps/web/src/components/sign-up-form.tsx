"use client"

import { useEffect, useRef, useState, type FormEvent } from "react"
import Link from "@/lib/navigation"
import { cn } from "cn"
import { authClient } from "@/lib/auth-client"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"

const PASSWORD_HINT = "12 bis 128 Zeichen."
const UNCONFIRMED_ERROR = "Die Registrierung konnte nicht bestätigt werden. Bitte prüfe zuerst die Anmeldung mit deiner E-Mail und deinem gewählten Passwort. Falls das nicht klappt, kläre den Kontostand mit der Betreiberin oder dem Betreiber, bevor du erneut sendest."
const CLOSED_ERROR = "Die Registrierung ist derzeit nicht möglich."

type StatusState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "closed" }
  /** company: own company per sign-up. member: join the existing company. */
  | { kind: "open"; company: boolean; member: boolean }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

async function loadStatus(signal: AbortSignal): Promise<StatusState> {
  const response = await fetch("/v1/users/status", {
    credentials: "same-origin",
    mode: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
  })
  if (!response.ok) throw new Error("Status nicht lesbar")
  const result: unknown = await response.json().catch(() => null)
  if (!isRecord(result) || typeof result.registrationOpen !== "boolean") throw new Error("Status unvollständig")
  const company = result.companySignUp === true
  return result.registrationOpen || company ? { kind: "open", company, member: result.registrationOpen } : { kind: "closed" }
}

function returnedEmail(result: unknown): string | null {
  if (!isRecord(result)) return null
  const email = result.email
  if (typeof email !== "string" || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null
  return email
}

export function SignUpForm({ className, ...props }: React.ComponentProps<"div">) {
  const submitting = useRef(false)
  const [status, setStatus] = useState<StatusState>({ kind: "loading" })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [email, setEmail] = useState<string | null>(null)
  const [mailSent, setMailSent] = useState(false)
  const [joining, setJoining] = useState(false)
  const own = status.kind === "open" && status.company && !joining
  const disabled = busy || unconfirmed

  useEffect(() => {
    const controller = new AbortController()
    loadStatus(controller.signal)
      .then(setStatus)
      .catch(() => { if (!controller.signal.aborted) setStatus({ kind: "error", message: "Der Status der Registrierung konnte nicht abgerufen werden. Bitte lade die Seite neu." }) })
    return () => controller.abort()
  }, [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || unconfirmed || email) return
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
      const response = await fetch(own ? "/v1/users/sign-up" : "/v1/users/register", {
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
          // A lost response can follow a committed registration. Never retry this write automatically.
          setUnconfirmed(true)
          setError(UNCONFIRMED_ERROR)
        } else if (response.status === 403) {
          if (isRecord(result) && (result.error === "registration_closed" || result.error === "sign_up_disabled")) {
            setStatus({ kind: "closed" })
          } else {
            setError("Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte öffne diese Seite über die reguläre OpenFibu-Adresse.")
          }
        } else if (response.status === 429) {
          setError(own ? "Zu viele Versuche. Bitte versuche es in einer Stunde noch einmal." : "Zu viele Versuche. Bitte warte einen Moment, bevor du erneut sendest.")
        } else if (response.status === 409) {
          setError("Diese E-Mail ist bereits registriert. Bitte melde dich mit deinem bestehenden Konto an.")
        } else if (response.status === 401) {
          setError("Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte öffne diese Seite über die reguläre OpenFibu-Adresse.")
        } else if (response.status === 400 || response.status === 422) {
          setError("Die Angaben wurden abgelehnt. Bitte prüfe E-Mail, Namen und die Passwortlänge.")
        } else {
          setError("Die Registrierung konnte nicht abgeschlossen werden. Bitte versuche es später erneut.")
        }
        return
      }
      const confirmed = returnedEmail(result)
      if (!confirmed) {
        setUnconfirmed(true)
        setError(UNCONFIRMED_ERROR)
        return
      }
      const waitsForMail = isRecord(result) && result.status === "confirm_email"
      const signedIn = own && !waitsForMail
        ? await authClient.signIn.email({ email: confirmed, password: String(data.get("password") ?? "") }).catch(() => null) : null
      form.reset()
      data.delete("email")
      data.delete("name")
      data.delete("password")
      if (signedIn?.data?.user) { window.location.replace("/onboarding"); return }
      setMailSent(waitsForMail)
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
          <CardTitle><h1>{mailSent ? "Schau in dein Postfach" : email ? "Registrierung abgeschlossen" : "Registrieren"}</h1></CardTitle>
          <CardDescription>
            {mailSent ? "Ein Klick fehlt noch."
              : email ? "Dein OpenFibu-Konto ist eingerichtet."
              : own ? "Erstelle dein Konto. Danach richtest du dein Unternehmen ein."
              : "Erstelle dein OpenFibu-Konto."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {email ? (
            <Alert role="status">
              <AlertDescription className="break-all">
                {mailSent ? `Wir haben eine Mail an ${email} geschickt. Öffne den Link darin, um fortzufahren. Er gilt 24 Stunden.`
                  : `Du kannst dich jetzt mit ${email} und deinem gewählten Passwort anmelden.`}
              </AlertDescription>
            </Alert>
          ) : status.kind === "loading" ? (
            <div role="status" className="flex flex-col gap-3">
              <span className="sr-only">Registrierungsstatus wird geprüft</span>
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : status.kind === "error" ? (
            <Alert variant="destructive">
              <AlertDescription>
                {status.message}
              </AlertDescription>
            </Alert>
          ) : status.kind === "closed" ? (
            <Alert>
              <AlertDescription>
                {CLOSED_ERROR} Neue Benutzer werden über Einladungen angelegt. Bitte melde dich mit deinem bestehenden Konto an.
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
                    aria-describedby="signup-password-hint"
                  />
                  <FieldDescription id="signup-password-hint">{PASSWORD_HINT}</FieldDescription>
                </Field>
                {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
                <Field>
                  <Button type="submit" disabled={disabled}>
                    {busy && <Spinner data-icon="inline-start" aria-label="Registrierung läuft" />}
                    {busy ? "Wird registriert…" : "Registrieren"}
                  </Button>
                </Field>
                {status.company && status.member && <Button type="button" variant="link" disabled={disabled} onClick={() => { setJoining(!joining); setError(null) }}>
                  {joining ? "Eigenes Unternehmen anlegen" : "Zum bestehenden Unternehmen dazukommen"}
                </Button>}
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