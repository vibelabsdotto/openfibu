"use client"

import { useRef, useState } from "react"
import { useRouter } from "@tanstack/react-router"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { authClient } from "@/lib/auth-client"
import { reloadSession } from "@/lib/session"

export function ProfileSettings() {
  const session = authClient.useSession()
  // A 401 empties the session. Any other failed check keeps the confirmed one.
  const user = session.data?.user ?? null

  if (session.isPending) {
    return (
      <div role="status" className="flex flex-col gap-4">
        <span className="sr-only">Profil wird geladen</span>
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }
  if (!user) {
    return <Alert variant="destructive"><AlertDescription>Deine Anmeldung ließ sich nicht bestätigen. Lade die Seite neu.</AlertDescription></Alert>
  }
  return (
    <>
      <NameForm key={`${user.id}:${user.name}`} name={user.name} email={user.email} />
      <PasswordForm key={user.id} />
    </>
  )
}

function NameForm({ name, email }: { name: string; email: string }) {
  const router = useRouter()
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    const value = String(new FormData(event.currentTarget).get("name") ?? "").trim()
    if (!value) {
      setError("Gib einen Namen ein.")
      return
    }
    if (value === name) return
    submitting.current = true
    setBusy(true)
    setError(null)
    try {
      const result = await authClient.updateUser({ name: value })
      if (result.error) {
        setError(result.error.status === 429 ? "Zu viele Versuche. Warte einen Moment." : "Der Name ließ sich nicht speichern. Versuche es noch einmal.")
        return
      }
      toast.add({ title: "Name gespeichert", type: "success", timeout: 4000 })
      void reloadSession(router)
    } catch {
      setError("Der Name ließ sich nicht speichern. Prüfe deine Verbindung und versuche es noch einmal.")
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <Card>
      <form onSubmit={handleSubmit} noValidate aria-busy={busy} className="flex flex-col gap-6">
        <CardHeader>
          <CardTitle><h2>Profil</h2></CardTitle>
          <CardDescription>So erscheinst du in OpenFibu.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field data-disabled={busy || undefined} data-invalid={!!error || undefined}>
              <FieldLabel htmlFor="profile-name">Name</FieldLabel>
              <Input
                id="profile-name" name="name" type="text" autoComplete="name" maxLength={100}
                defaultValue={name === email ? "" : name} placeholder="Vor- und Nachname" disabled={busy}
                aria-invalid={!!error || undefined} aria-describedby={error ? "profile-name-error" : undefined}
                onChange={() => setError(null)}
              />
              {error && <FieldError id="profile-name-error">{error}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor="profile-email">E-Mail</FieldLabel>
              <Input id="profile-email" type="email" value={email} readOnly disabled aria-describedby="profile-email-hint" />
              <FieldDescription id="profile-email-hint">Mit dieser Adresse meldest du dich an. Sie lässt sich hier nicht ändern.</FieldDescription>
            </Field>
          </FieldGroup>
        </CardContent>
        <CardFooter className="justify-end">
          <Button type="submit" disabled={busy}>
            {busy && <Spinner data-icon="inline-start" aria-hidden />}
            Name speichern
          </Button>
        </CardFooter>
      </form>
    </Card>
  )
}

type PasswordErrors = { current?: string; next?: string; confirm?: string; form?: string }

function PasswordForm() {
  const submitting = useRef(false)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<PasswordErrors>({})
  const [revokeOthers, setRevokeOthers] = useState(true)

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    const form = event.currentTarget
    // Values stay in the form until the request; they are never copied into state.
    const data = new FormData(form)
    const currentPassword = String(data.get("currentPassword") ?? "")
    const newPassword = String(data.get("newPassword") ?? "")
    const confirmation = String(data.get("confirmPassword") ?? "")
    const next: PasswordErrors = {}
    if (!currentPassword) next.current = "Gib dein aktuelles Passwort ein."
    if (newPassword.length < 12 || newPassword.length > 128) next.next = "Das neue Passwort muss 12 bis 128 Zeichen lang sein."
    else if (newPassword === currentPassword) next.next = "Das neue Passwort muss sich vom aktuellen unterscheiden."
    if (!next.next && confirmation !== newPassword) next.confirm = "Die Passwörter stimmen nicht überein."
    setErrors(next)
    if (next.current || next.next || next.confirm) {
      const field = next.current ? "currentPassword" : next.next ? "newPassword" : "confirmPassword"
      const input = form.elements.namedItem(field)
      if (input instanceof HTMLInputElement) input.focus()
      return
    }
    submitting.current = true
    setBusy(true)
    try {
      const result = await authClient.changePassword({ currentPassword, newPassword, revokeOtherSessions: revokeOthers })
      if (result.error) {
        const code = result.error.code
        if (code === "INVALID_PASSWORD") setErrors({ current: "Das aktuelle Passwort stimmt nicht." })
        else if (code === "CREDENTIAL_ACCOUNT_NOT_FOUND") setErrors({ form: "Dein Konto hat kein Passwort, du meldest dich anders an." })
        else if (result.error.status === 429) setErrors({ form: "Zu viele Versuche. Warte einen Moment." })
        else setErrors({ form: "Das Passwort ließ sich nicht ändern. Versuche es noch einmal." })
        return
      }
      form.reset()
      toast.add({ title: "Passwort geändert", type: "success", timeout: 4000 })
    } catch {
      setErrors({ form: "Ob das Passwort geändert wurde, ist unklar. Prüfe es mit einer neuen Anmeldung in einem privaten Fenster." })
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  function clear(key: keyof PasswordErrors) {
    setErrors((current) => (current[key] || current.form ? { ...current, [key]: undefined, form: undefined } : current))
  }

  return (
    <Card>
      <form onSubmit={handleSubmit} noValidate aria-busy={busy} className="flex flex-col gap-6">
        <CardHeader>
          <CardTitle><h2>Passwort ändern</h2></CardTitle>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field data-disabled={busy || undefined} data-invalid={!!errors.current || undefined}>
              <FieldLabel htmlFor="password-current">Aktuelles Passwort</FieldLabel>
              <Input
                id="password-current" name="currentPassword" type="password" autoComplete="current-password" maxLength={128}
                disabled={busy} aria-invalid={!!errors.current || undefined}
                aria-describedby={errors.current ? "password-current-error" : undefined}
                onChange={() => clear("current")}
              />
              {errors.current && <FieldError id="password-current-error">{errors.current}</FieldError>}
            </Field>
            <Field data-disabled={busy || undefined} data-invalid={!!errors.next || undefined}>
              <FieldLabel htmlFor="password-new">Neues Passwort</FieldLabel>
              <Input
                id="password-new" name="newPassword" type="password" autoComplete="new-password" maxLength={128}
                disabled={busy} aria-invalid={!!errors.next || undefined}
                aria-describedby={errors.next ? "password-new-hint password-new-error" : "password-new-hint"}
                onChange={() => clear("next")}
              />
              <FieldDescription id="password-new-hint">12 bis 128 Zeichen.</FieldDescription>
              {errors.next && <FieldError id="password-new-error">{errors.next}</FieldError>}
            </Field>
            <Field data-disabled={busy || undefined} data-invalid={!!errors.confirm || undefined}>
              <FieldLabel htmlFor="password-confirm">Neues Passwort wiederholen</FieldLabel>
              <Input
                id="password-confirm" name="confirmPassword" type="password" autoComplete="new-password" maxLength={128}
                disabled={busy} aria-invalid={!!errors.confirm || undefined}
                aria-describedby={errors.confirm ? "password-confirm-error" : undefined}
                onChange={() => clear("confirm")}
              />
              {errors.confirm && <FieldError id="password-confirm-error">{errors.confirm}</FieldError>}
            </Field>
            <Field orientation="horizontal" data-disabled={busy || undefined}>
              <Checkbox id="password-revoke" checked={revokeOthers} onCheckedChange={setRevokeOthers} disabled={busy} />
              <FieldLabel htmlFor="password-revoke" className="font-normal">Auf allen anderen Geräten abmelden</FieldLabel>
            </Field>
            {errors.form && <Alert variant="destructive"><AlertDescription>{errors.form}</AlertDescription></Alert>}
          </FieldGroup>
        </CardContent>
        <CardFooter className="justify-end">
          <Button type="submit" disabled={busy}>
            {busy && <Spinner data-icon="inline-start" aria-hidden />}
            Passwort ändern
          </Button>
        </CardFooter>
      </form>
    </Card>
  )
}
