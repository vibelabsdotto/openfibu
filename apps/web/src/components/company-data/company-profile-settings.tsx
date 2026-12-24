"use client"

import { useEffect, useState } from "react"
import { flushSync } from "react-dom"
import Link from "@/lib/navigation"
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { FieldDescription, FieldGroup, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { authClient } from "@/lib/auth-client"
import { currentInvoiceOwner, invoiceRequest, useInvoiceOwner, type InvoiceOwner } from "@/lib/invoice-api"
import { confirmedRead } from "@/lib/session-check"
import {
  companyDetailLabels, contactForm, contactIssues, contactPayload, sameCompanyData,
  type CompanyDetailField, type Contact, type ContactAddress, type ContactForm,
} from "@/lib/company-data"
import { EditorCountry, EditorInput, EditorSelect } from "./editor-fields"
import { EditorLogo, LOGO_FILE_INPUT_ID, type LogoState } from "./editor-logo"
import { useEditorSession, type EditorSession } from "./editor-session"
import { EditorFeedback } from "./editor-shell"

// Display mirror of the issuing checks (apps/api/src/invoices/pdf-invoice-policy.ts,
// required-fields/validation.ts). The API stays authoritative; nothing here blocks saving.
const TAX_NUMBER_RE = /^(?:\d{2,3}\/\d{3}\/\d{4,5}|\d{13})$/
const VAT_ID_RE = /^DE\d{9}$/
const taxNumberHint = "Format 123/456/78901 oder 13 Ziffern ohne Leerzeichen."
const vatIdHint = "Format DE und 9 Ziffern, zum Beispiel DE123456789."

type Check = { label: string; ok: boolean; detail?: string; optional?: boolean; upload?: boolean }
/** none: no logo stored. pending: the stored file is still loading. */
type LogoCheck = "none" | "pending" | LogoState
function logoCheck(logo: LogoCheck): Check {
  // An unreadable stored logo blocks issuing (API 422 invoice_logo_invalid_reference).
  if (logo === "unreadable") return { label: "Logo", ok: false, upload: true, detail: "Logo nicht lesbar. Ohne lesbares Logo lässt sich keine Rechnung ausstellen." }
  if (logo === "unknown") return { label: "Logo", ok: false, optional: true, detail: "Konnte nicht geladen werden. Lade die Seite neu, um es zu prüfen." }
  if (logo === "pending") return { label: "Logo", ok: false, optional: true, detail: "Wird geprüft …" }
  return { label: "Logo", ok: logo === "ok", optional: true }
}
function readiness(form: ContactForm, address: ContactAddress | undefined, logo: LogoCheck): Check[] {
  const details = form.company_details
  const name = (details.legal_name || form.display_name).trim()
  const tax = details.tax_number.trim(), vat = details.tax_id.trim()
  const taxValid = (!tax || TAX_NUMBER_RE.test(tax)) && (!vat || VAT_ID_RE.test(vat))
  const missingAddress = [!address?.street.trim() && "Straße", !address?.zip.trim() && "PLZ", !address?.city.trim() && "Ort"].filter(Boolean)
  return [
    { label: "Firmenname", ok: !!name },
    { label: "Anschrift", ok: !missingAddress.length, detail: missingAddress.length ? `Es fehlt: ${missingAddress.join(", ")}.` : undefined },
    { label: "Land", ok: /^[A-Z]{2}$/.test(address?.country ?? "") },
    {
      label: "Steuernummer oder USt-IdNr.", ok: (!!tax || !!vat) && taxValid,
      detail: !tax && !vat ? "Eine der beiden Nummern reicht." : !taxValid ? "Das Format stimmt nicht." : undefined,
    },
    { label: "Konto auf Rechnungen", ok: !!details.iban.trim(), optional: true },
    logoCheck(logo),
  ]
}

async function ownedRead<T>(path: string, owner: InvoiceOwner, signal: AbortSignal): Promise<T> {
  return confirmedRead(invoiceRequest<T>(path, { signal }), currentInvoiceOwner(owner.userId, owner))
}

/** Einstellungen > Unternehmen: the one company profile of this company. */
export function CompanyProfileSettings() {
  const session = authClient.useSession()
  const userId = session.data?.user?.id
  if (!userId) return session.isPending ? <ProfileSkeleton />
    : <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>Lade die Seite neu oder melde dich erneut an.</AlertDescription></Alert>
  return <OwnerProfile userId={userId} />
}
function ProfileSkeleton() {
  return <div role="status" aria-label="Firmenprofil wird geladen" className="flex flex-col gap-6"><Skeleton className="h-40 w-full" /><Skeleton className="h-96 w-full" /></div>
}
function OwnerProfile({ userId }: { userId: string }) {
  const { owner, loading } = useInvoiceOwner(userId)
  if (!owner) return loading ? <ProfileSkeleton />
    : <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>Lade die Seite neu oder melde dich erneut an.</AlertDescription></Alert>
  return <ProfileLoader key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`} userId={userId} owner={owner} />
}

type Profiles = { revision: number; id?: string; name?: string; count: number; error?: string }
function ProfileLoader({ userId, owner }: { userId: string; owner: InvoiceOwner }) {
  const [revision, setRevision] = useState(0)
  const [profiles, setProfiles] = useState<Profiles | null>(null)
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    ownedRead<Contact[]>("/v1/contacts?type=own&limit=100", owner, controller.signal).then((rows) => {
      if (!active) return
      if (!Array.isArray(rows)) throw new Error("invalid")
      // Invoices take the oldest active company profile as sender; show that one.
      const sorted = rows.filter((row) => row.types?.includes("own")).sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
      setProfiles({ revision, id: sorted[0]?.id, name: sorted[0]?.display_name, count: sorted.length })
    }).catch(() => { if (active) setProfiles({ revision, count: 0, error: "Firmenprofil konnte nicht geladen werden." }) })
    return () => { active = false; controller.abort() }
  }, [owner, revision])
  const reload = () => setRevision((value) => value + 1)
  if (!profiles || profiles.revision !== revision) return <ProfileSkeleton />
  if (profiles.error) return <Alert variant="destructive"><AlertTitle>Nicht geladen</AlertTitle><AlertDescription className="flex flex-col items-start gap-3"><p>{profiles.error}</p><Button variant="outline" onClick={reload}>Erneut versuchen</Button></AlertDescription></Alert>
  if (!profiles.id && !creating) return <Card>
    <CardContent>
      <Empty>
        <EmptyHeader>
          <EmptyTitle>Noch kein Firmenprofil</EmptyTitle>
          <EmptyDescription>Name, Anschrift und Steuernummer stehen als Absender auf deinen Rechnungen.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent><Button onClick={() => setCreating(true)}>Firmenprofil anlegen</Button></EmptyContent>
      </Empty>
    </CardContent>
  </Card>
  return <div className="flex min-w-0 flex-col gap-6">
    {profiles.count > 1 && <Alert>
      <CircleAlertIcon />
      <AlertTitle>Es gibt {profiles.count} Firmenprofile</AlertTitle>
      <AlertDescription>Rechnungen nehmen das älteste als Absender: {profiles.name}. Nur dieses wird hier gezeigt. Die anderen bleiben gespeichert, werden aber nicht verwendet.</AlertDescription>
    </Alert>}
    <ProfileForm key={`${profiles.id ?? "new"}:${revision}`} userId={userId} contactId={profiles.id}
      onSaved={(created) => {
        toast.add({ title: created ? "Firmenprofil angelegt" : "Firmenprofil gespeichert", type: "success", priority: "low", timeout: 5000 })
        setCreating(false)
        reload()
      }} />
    <NumberRanges owner={owner} />
  </div>
}

function ProfileForm({ userId, contactId, onSaved }: { userId: string; contactId?: string; onSaved: (created: boolean) => void }) {
  const session = useEditorSession("contacts", userId, contactId)
  if (session.loadError) return <Alert variant="destructive"><AlertTitle>Firmenprofil nicht geladen</AlertTitle><AlertDescription className="flex flex-col items-start gap-3"><p>{session.loadError}</p><Button variant="outline" onClick={session.reload}>Erneut laden</Button></AlertDescription></Alert>
  if (!session.loaded) return <ProfileSkeleton />
  return <ProfileFields key={session.loaded.revision} session={session} onSaved={onSaved} />
}

function withBillingAddress(form: ContactForm): ContactForm {
  if (form.addresses.length) return form
  return { ...form, addresses: [{ id: crypto.randomUUID(), kind: "billing", street: "", zip: "", city: "", country: "DE" }] }
}
type BankAccount = { id: string; name: string; iban: string; bic: string }

function ProfileFields({ session, onSaved }: { session: EditorSession; onSaved: (created: boolean) => void }) {
  const contact = session.loaded?.record as Contact | undefined
  const owner = session.loaded!.owner
  const [initial] = useState(() => withBillingAddress(contactForm(contact, true)))
  const [form, setForm] = useState<ContactForm>(initial)
  const [submitted, setSubmitted] = useState(false)
  const [logoFile, setLogoFile] = useState<File | null>(null)
  // Logo errors show at the logo, form errors at the form.
  const [logoAttempt, setLogoAttempt] = useState(false)
  const [accounts, setAccounts] = useState<BankAccount[]>([])
  const [logoState, setLogoState] = useState<LogoState | null>(null)
  const dirty = !sameCompanyData(form, initial)
  const locked = session.busy || session.uncertain || session.stale
  const formUncertain = session.uncertain && !logoAttempt
  const issues = contactIssues(form)
  // The sender snapshot uses the billing address, else the first one.
  const addressIndex = Math.max(0, form.addresses.findIndex((address) => address.kind === "billing"))
  const address = form.addresses[addressIndex]
  const logo: LogoCheck = !contact?.company_details?.logo_path ? "none" : logoState ?? "pending"
  const checks = readiness(form, address, logo)
  const missing = checks.filter((check) => !check.optional && !check.ok).length
  // "Bereit" only with a readable logo or none at all.
  const badge = missing ? `${missing} ${missing === 1 ? "Angabe fehlt" : "Angaben fehlen"}`
    : logo === "pending" ? "Wird geprüft …" : logo === "unknown" ? "Logo nicht geprüft" : "Bereit"
  useEffect(() => {
    const controller = new AbortController()
    ownedRead<BankAccount[]>("/v1/bank-accounts", owner, controller.signal)
      .then((rows) => { if (Array.isArray(rows)) setAccounts(rows.filter((row) => typeof row.iban === "string" && row.iban.trim())) })
      .catch(() => {})
    return () => controller.abort()
  }, [owner])
  useEffect(() => {
    if (!dirty && !logoFile && !session.busy) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [dirty, logoFile, session.busy])
  function update<K extends keyof ContactForm>(field: K, value: ContactForm[K]) { setForm((current) => ({ ...current, [field]: value })) }
  function detail(field: CompanyDetailField, value: string) { setForm((current) => ({ ...current, company_details: { ...current.company_details, [field]: value } })) }
  function addressField(field: keyof ContactAddress, value: string) {
    setForm((current) => ({ ...current, addresses: current.addresses.map((item, index) => index === addressIndex ? { ...item, [field]: value } : item) }))
  }
  // Format hints show for stored values right away, for new input after a save attempt.
  function formatIssue(field: "tax_number" | "tax_id") {
    const value = form.company_details[field].trim()
    if (!value || (field === "tax_number" ? TAX_NUMBER_RE : VAT_ID_RE).test(value)) return undefined
    if (!submitted && value !== initial.company_details[field].trim()) return undefined
    return field === "tax_number" ? taxNumberHint : vatIdHint
  }
  const input = (field: CompanyDetailField, extra: { description?: string; issue?: string; placeholder?: string } = {}) =>
    <EditorInput label={companyDetailLabels[field]} value={form.company_details[field]} onChange={(value) => detail(field, value)} disabled={locked} {...extra} />
  const account = accounts.find((item) => item.iban.replace(/\s/g, "") === form.company_details.iban.replace(/\s/g, ""))
  return <>
    <Card>
      <CardHeader>
        <CardTitle><h2>Bereit zum Ausstellen</h2></CardTitle>
        <CardDescription>Diese Angaben prüft die App, bevor eine Rechnung ausgestellt wird.</CardDescription>
        <CardAction>
          <Badge variant={badge === "Bereit" ? "secondary" : "outline"}>{badge}</Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
          {checks.map((check) => {
            const Icon = check.ok ? CircleCheckIcon : check.optional ? CircleDashedIcon : CircleAlertIcon
            return <li key={check.label} className="flex min-w-0 items-start gap-2 text-sm">
              <Icon className={check.ok ? "mt-0.5 size-4 shrink-0 text-foreground" : check.optional ? "mt-0.5 size-4 shrink-0 text-muted-foreground" : "mt-0.5 size-4 shrink-0 text-destructive"} aria-hidden />
              <span className="min-w-0">
                <span className="font-medium">{check.label}</span>
                <span className="sr-only">: {check.ok ? "vorhanden" : check.optional ? "optional, fehlt" : "fehlt"}</span>
                {check.optional && !check.ok && <span className="text-muted-foreground"> (optional)</span>}
                {!check.ok && check.detail && <span className="block text-muted-foreground">{check.detail}</span>}
                {check.upload && <Button type="button" variant="link" size="sm" className="h-auto px-0 underline underline-offset-4" disabled={locked || dirty}
                  onClick={() => {
                    const picker = document.getElementById(LOGO_FILE_INPUT_ID)
                    picker?.closest("fieldset")?.scrollIntoView({ block: "center" })
                    picker?.click()
                  }}>Neu hochladen</Button>}
              </span>
            </li>
          })}
        </ul>
        {dirty && <p className="mt-4 text-xs text-muted-foreground">Zeigt deine Eingaben. Gilt für Rechnungen erst nach dem Speichern.</p>}
      </CardContent>
    </Card>
    <Card>
      <CardHeader>
        <CardTitle><h2>Firmenprofil</h2></CardTitle>
        <CardDescription>Neue Rechnungen übernehmen diese Angaben als Absender. Ausgestellte Rechnungen ändern sich nicht.</CardDescription>
      </CardHeader>
      <form noValidate className="flex flex-col gap-6" onSubmit={async (event) => {
        event.preventDefault()
        const element = event.currentTarget
        if ((locked && !formUncertain) || logoFile) return
        setLogoAttempt(false)
        flushSync(() => setSubmitted(true))
        if (Object.keys(issues).length) {
          element.querySelector<HTMLElement>("[aria-invalid=true]")?.focus()
          return
        }
        if (await session.save(contactPayload(form, true, contact))) onSaved(!contact)
      }}>
        <CardContent className="@container flex flex-col gap-6">
          {!logoAttempt && <EditorFeedback session={session} />}
          <FieldGroup>
            <FieldSet disabled={locked}>
              <FieldLegend>Firmenangaben</FieldLegend>
              <FieldGroup className="grid gap-5 @xl:grid-cols-2">
                <EditorInput label="Firmenname" required value={form.display_name} onChange={(value) => update("display_name", value)} disabled={locked} issue={submitted ? issues.display_name : undefined} autoComplete="organization" />
                {input("legal_name", { description: "Nur nötig, wenn sie vom Firmennamen abweicht." })}
                <EditorInput label="E-Mail-Adresse" type="email" value={form.email} onChange={(value) => update("email", value)} disabled={locked} issue={submitted ? issues.email : undefined} />
                <EditorInput label="Telefon" type="tel" value={form.phone} onChange={(value) => update("phone", value)} disabled={locked} />
                <EditorInput label="Website" value={form.website} onChange={(value) => update("website", value)} disabled={locked} />
              </FieldGroup>
            </FieldSet>
            <FieldSeparator />
            <FieldSet disabled={locked}>
              <FieldLegend>Anschrift</FieldLegend>
              {address && <FieldGroup className="grid gap-5 @xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                <div className="min-w-0 @xl:col-span-2"><EditorInput label="Straße und Hausnummer" value={address.street} disabled={locked} onChange={(value) => addressField("street", value)} autoComplete="street-address" /></div>
                <EditorInput label="Postleitzahl" value={address.zip} disabled={locked} onChange={(value) => addressField("zip", value)} autoComplete="postal-code" />
                <EditorInput label="Ort" value={address.city} disabled={locked} onChange={(value) => addressField("city", value)} autoComplete="address-level2" />
                <div className="min-w-0 @xl:col-span-2"><EditorCountry value={address.country} disabled={locked} issue={submitted ? issues[`address.${addressIndex}.country`] : undefined} onChange={(value) => addressField("country", value)} /></div>
              </FieldGroup>}
            </FieldSet>
            <FieldSeparator />
            <FieldSet disabled={locked}>
              <FieldLegend>Steuernummer und USt-IdNr.</FieldLegend>
              <FieldDescription>Eine der beiden Nummern reicht für die Rechnung.</FieldDescription>
              <FieldGroup className="grid gap-5 @xl:grid-cols-2">
                {input("tax_number", { placeholder: "123/456/78901", issue: formatIssue("tax_number") })}
                {input("tax_id", { placeholder: "DE123456789", issue: formatIssue("tax_id") })}
              </FieldGroup>
              <FieldDescription>Annahme: Sollversteuerung, vierteljährlich. Steuerprofil folgt.</FieldDescription>
            </FieldSet>
            <FieldSeparator />
            <FieldSet disabled={locked}>
              <FieldLegend>Geschäftsführung und Register</FieldLegend>
              <FieldGroup className="grid gap-5 @xl:grid-cols-2">
                {input("managing_director")}
                {input("registered_office")}
                <div className="min-w-0 @xl:col-span-2">{input("commercial_register", { placeholder: "Amtsgericht Leipzig HRB 12345" })}</div>
              </FieldGroup>
            </FieldSet>
            <FieldSeparator />
            <FieldSet disabled={locked}>
              <FieldLegend>Konto auf Rechnungen</FieldLegend>
              <FieldDescription>Steht auf jeder Rechnung als Zahlungsziel.</FieldDescription>
              <FieldGroup className="grid gap-5 @xl:grid-cols-2">
                {accounts.length > 0 && <div className="min-w-0 @xl:col-span-2">
                  <EditorSelect label="Aus Bankkonto übernehmen" value={account?.id ?? "manual"} disabled={locked}
                    items={[{ value: "manual", label: "Eigene Angabe" }, ...accounts.map((item) => ({ value: item.id, label: `${item.name}, endet auf ${item.iban.replace(/\s/g, "").slice(-4)}` }))]}
                    onChange={(value) => {
                      const chosen = accounts.find((item) => item.id === value)
                      if (chosen) setForm((current) => ({ ...current, company_details: { ...current.company_details, iban: chosen.iban, bic: chosen.bic } }))
                    }} />
                </div>}
                {input("iban")}
                {input("bic")}
              </FieldGroup>
            </FieldSet>
          </FieldGroup>
        </CardContent>
        <CardFooter className="flex-wrap justify-end gap-2 border-t">
          {dirty && <Button type="button" variant="outline" disabled={locked} onClick={() => { setForm(initial); setSubmitted(false) }}>Änderungen verwerfen</Button>}
          <Button type="submit" disabled={session.busy || session.stale || !!logoFile || (!dirty && !!contact && !formUncertain)}>
            {session.busy && <Spinner data-icon="inline-start" aria-hidden />}
            {session.busy ? "Wird gespeichert …" : formUncertain ? "Erneut senden" : contact ? "Firmenprofil speichern" : "Firmenprofil anlegen"}
          </Button>
        </CardFooter>
      </form>
    </Card>
    <Card>
      <CardContent>
        <EditorLogo contact={contact} owner={owner} disabled={session.busy || session.stale || (session.uncertain && !logoAttempt)} dirty={dirty}
          file={logoFile} onFileChange={(file) => { setLogoFile(file); setLogoAttempt(false) }} onAvailable={setLogoState}
          error={logoAttempt ? session.error : null} retry={logoAttempt && session.uncertain}
          onUpload={async () => {
            if (!logoFile || dirty || session.busy) return
            setLogoAttempt(true)
            if (await session.save(contactPayload(form, true, contact), logoFile)) onSaved(false)
          }} />
      </CardContent>
    </Card>
  </>
}

const rangeKinds = [
  { kind: "invoice", label: "Rechnungen", href: "/invoices" },
  { kind: "quote", label: "Angebote", href: "/invoices" },
  { kind: "receipt", label: "Belege", href: "/documents" },
] as const
function NumberRanges({ owner }: { owner: InvoiceOwner }) {
  const [next, setNext] = useState<Record<string, string | null> | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    // Read only: the peek endpoint never allocates a number.
    Promise.all(rangeKinds.map(({ kind }) => ownedRead<{ next?: unknown }>(`/v1/number-ranges/next?kind=${kind}`, owner, controller.signal)
      .then((value) => [kind, typeof value?.next === "string" ? value.next : null] as const)
      .catch(() => [kind, null] as const)))
      .then((entries) => { if (active) setNext(Object.fromEntries(entries)) })
    return () => { active = false; controller.abort() }
  }, [owner])
  return <Card>
    <CardHeader>
      <CardTitle><h2>Nummernkreise</h2></CardTitle>
      <CardDescription>Vergeben wird eine Nummer erst, wenn du eine Rechnung oder ein Angebot ausstellst oder einen Beleg erfasst.</CardDescription>
    </CardHeader>
    <CardContent>
      <dl className="grid gap-4 sm:grid-cols-3">
        {rangeKinds.map(({ kind, label, href }) => <div key={kind} className="flex min-w-0 flex-col gap-1 rounded-lg border p-3">
          <dt className="text-sm text-muted-foreground"><Link href={href} className="hover:underline">{label}</Link></dt>
          <dd className="text-sm">
            {!next ? <Skeleton className="h-5 w-20" />
              : next[kind] ? <><span className="text-muted-foreground">Nächste Nummer </span><span className="font-medium tabular-nums">{next[kind]}</span></>
              : <span className="text-muted-foreground">Noch keine in diesem Jahr</span>}
          </dd>
        </div>)}
      </dl>
    </CardContent>
  </Card>
}
