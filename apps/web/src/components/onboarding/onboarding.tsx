import { useEffect, useRef, useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ArrowLeftIcon, ChevronRightIcon, CircleCheckIcon, LandmarkIcon, PlusIcon, ReceiptIcon, UploadIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { FieldDescription, FieldGroup } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { EditorInput } from "@/components/company-data/editor-fields"
import { LegalFormPicker } from "@/components/company-data/legal-form-picker"
import { PartnerFields } from "@/components/company-data/partner-fields"
import {
  ActivityFields, BookkeepingFields, CapitalFields, hasCapitalStep, hasReserveFields, profitMethodLabels, RegisterFields, TaxOfficeFields, VatFields, type SectionProps,
} from "@/components/company-data/profile-sections"
import { OpenFibuLogo } from "@/components/openfibu-logo"
import {
  changeLegalForm, companyFromContact, companyRequest, CompanySetupError, completeDate, defaultValidFrom, emptyCompany, emptyProfile, managedByPartners, newPartner,
  parseNumber, partnerIssues, partnerPayload, previewProfile, profilePayload, setupRoles, TAX_NUMBER, useCompanyProfile, useLegalForms, useProfileDefaults, VAT_ID,
  type CompanyForm, type PartnerForm, type ProfileForm,
} from "@/lib/company-setup"
import type { Contact } from "@/lib/company-data"
import { formatDate } from "@/lib/format"
import { readCompanyProfile, type CompanyProfile, type CompanyProfileState, type LegalForm, type LegalFormCatalogue } from "@/lib/legal-forms"
import Link from "@/lib/navigation"

type StepKey = "form" | "company" | "register" | "vat" | "tax" | "partners" | "books"
type Draft = { version: 1; step: StepKey; profile: ProfileForm; company: CompanyForm; partners: PartnerForm[] }
type Result = { profile: CompanyProfile; accounts_created: { number: string; name: string }[] }

/** Fields the API may object to, per step. */
const stepFields: Record<StepKey, string[]> = {
  form: ["legal_form"],
  company: ["activity", "founded_on", "charitable"],
  register: ["register_type", "register_number", "in_formation", "in_liquidation"],
  vat: ["vat_status", "vat_method", "vat_period", "vat_extension"],
  tax: ["trade_tax_rate", "corporate_tax_option"],
  partners: ["share_capital", "reserve_rate", "reserve_minimum"],
  books: ["profit_method", "fiscal_year_start_month", "valid_from"],
}
function stepsFor(form: LegalForm | undefined, vatStatus?: ProfileForm["vat_status"]): StepKey[] {
  if (!form) return ["form", "company", "vat", "tax", "books"]
  const steps: StepKey[] = ["form", "company"]
  if (form.register || (form.organs.management && !managedByPartners(form))) steps.push("register")
  if (form.vat || form.vat_option) steps.push("vat")
  if (form.vat || (form.vat_option && vatStatus === "regular") || form.income_tax !== "none") steps.push("tax")
  if (setupRoles(form).length || hasCapitalStep(form) || hasReserveFields(form)) steps.push("partners")
  steps.push("books")
  return steps
}

export function Onboarding({ userId, tenantId, today }: { userId: string; tenantId: string; today: string }) {
  const catalogue = useLegalForms()
  const state = useCompanyProfile(userId)
  const own = useQuery({
    queryKey: ["company", "own", tenantId, "/v1/contacts"], enabled: !import.meta.env.SSR,
    queryFn: ({ signal }) => companyRequest<Contact[]>("/v1/contacts?type=own&limit=100", "GET", undefined, signal),
  })
  const failed = catalogue.isError || state.isError || own.isError
  if (failed) return <Frame>
    <Alert variant="destructive"><AlertDescription className="flex flex-col items-start gap-3">
      <p>Die Einrichtung ist gerade nicht erreichbar.</p>
      <Button variant="outline" onClick={() => { void catalogue.refetch(); void state.refetch(); void own.refetch() }}>Erneut versuchen</Button>
    </AlertDescription></Alert>
  </Frame>
  if (!catalogue.data || !state.data || !own.data) return <Frame><Loading /></Frame>
  const contact = [...own.data].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))[0]
  return <Wizard key={tenantId} storageKey={`openfibu:onboarding:${tenantId}:${userId}`} catalogue={catalogue.data} state={state.data} contact={contact} today={today} />
}

const Loading = () => <div role="status" aria-label="Wird geladen" className="flex flex-col gap-4"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>

function Frame({ children, progress, action, footer }: { children: ReactNode; progress?: ReactNode; action?: ReactNode; footer?: ReactNode }) {
  return <div className="flex min-h-svh flex-col bg-background">
    <header className="mx-auto flex w-full max-w-xl items-center gap-2 px-4 pt-4 pb-3 sm:pt-8">
      <OpenFibuLogo className="size-7" /><span className="font-semibold">OpenFibu</span>
      <div className="ml-auto">{action}</div>
    </header>
    {progress}
    <main className="mx-auto w-full max-w-xl flex-1 px-4 py-6">{children}</main>
    {footer && <footer className="sticky bottom-0 border-t bg-background"><div className="mx-auto flex w-full max-w-xl items-center gap-2 px-4 py-3">{footer}</div></footer>}
  </div>
}

function readDraft(storageKey: string): Draft | null {
  try {
    const draft = JSON.parse(localStorage.getItem(storageKey) ?? "null") as Draft | null
    return draft?.version === 1 && draft.profile && draft.company && Array.isArray(draft.partners)
      ? { ...draft, profile: { ...emptyProfile, ...draft.profile }, company: { ...emptyCompany, ...draft.company } }
      : null
  } catch {
    return null
  }
}

function Wizard({ storageKey, catalogue, state, contact, today }: { storageKey: string; catalogue: LegalFormCatalogue; state: CompanyProfileState; contact?: Contact; today: string }) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<Draft>(() => {
    const known = companyFromContact(contact)
    return readDraft(storageKey) ?? { version: 1, step: "form", company: known.company, partners: [], profile: { ...emptyProfile, ...known.profile } }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<Record<string, string>>({})
  const [checked, setChecked] = useState(false)
  const [result, setResult] = useState<Result | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const { profile, company, partners } = draft
  const form = catalogue.forms.find((item) => item.key === profile.legal_form)
  const steps = stepsFor(form, profile.vat_status)
  const step = form && steps.includes(draft.step) ? draft.step : "form"
  const index = steps.indexOf(step)
  const defaults = useProfileDefaults(profile, today)
  const recommended = defaults.data?.profile
  const validFrom = profile.valid_from ?? defaultValidFrom(today, profile.fiscal_year_start_month ?? recommended?.fiscal_year_start_month ?? 1, profile.founded_on)

  useEffect(() => {
    if (result) return
    try { localStorage.setItem(storageKey, JSON.stringify(draft)) } catch { /* A full or blocked storage only loses the draft. */ }
  }, [draft, result, storageKey])
  const shown = result ? "done" : step
  const last = useRef(shown)
  useEffect(() => {
    if (last.current === shown) return
    last.current = shown
    window.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [shown])

  function clearFeedback() { setError(null); setIssues({}); setChecked(false) }
  function patchProfile(patch: Partial<ProfileForm>) { clearFeedback(); setDraft((current) => ({ ...current, profile: { ...current.profile, ...patch } })) }
  function patchCompany(patch: Partial<CompanyForm>) { clearFeedback(); setDraft((current) => ({ ...current, company: { ...current.company, ...patch } })) }
  function setPartners(next: PartnerForm[]) { clearFeedback(); setDraft((current) => ({ ...current, partners: next })) }
  function chooseForm(key: string) {
    clearFeedback()
    setDraft((current) => {
      const next = catalogue.forms.find((item) => item.key === key)
      const roles = next ? setupRoles(next) : []
      return {
        ...current, profile: changeLegalForm(current.profile, key),
        partners: key === current.profile.legal_form ? current.partners
          : next ? roles.flatMap((role) => Array.from({ length: role.min }, () => newPartner(next, role.role))) : [],
      }
    })
  }
  function go(to: StepKey) { clearFeedback(); setDraft((current) => ({ ...current, step: to })) }

  const filled = partners.filter((partner) => partner.name.trim() || partner.contribution.trim() || partner.share_parts.trim() || partner.unit_label.trim())
  function payload() {
    const managing = form && managedByPartners(form) ? { management: filled.filter((partner) => partner.managing).map((partner) => ({ name: partner.name, role: "", chair: false })) } : {}
    return profilePayload({ ...profile, ...managing }, validFrom)
  }
  function localIssues(): Record<string, string> {
    const found: Record<string, string> = {}
    if (step === "company" && !company.name.trim()) found.name = "Bitte einen Namen angeben."
    if (step === "company" && profile.founded_on && !completeDate(profile.founded_on)) found.founded_on = "Bitte ein vollständiges Datum angeben."
    if (step === "vat" && form?.vat_default === null && !profile.vat_status) found.vat_status = "Bitte eine Antwort wählen."
    if (step === "tax") {
      if (company.tax_number.trim() && !TAX_NUMBER.test(company.tax_number.trim())) found.tax_number = "So wie auf dem Steuerbescheid, zum Beispiel 123/456/78901, oder 13 Ziffern."
      if (company.vat_id.trim() && !VAT_ID.test(company.vat_id.trim())) found.vat_id = "Format DE und 9 Ziffern."
      if (profile.trade_tax_rate.trim() && parseNumber(profile.trade_tax_rate) === null) found.trade_tax_rate = "Bitte eine Zahl angeben."
    }
    if (step === "partners") {
      for (const field of ["share_capital", "reserve_rate", "reserve_minimum"] as const)
        if (profile[field].trim() && parseNumber(profile[field]) === null) found[field] = "Bitte eine Zahl angeben."
      if (filled.some((partner) => Object.keys(partnerIssues(partner)).length)) found.partners = "partners"
    }
    return found
  }

  async function next() {
    if (busy || !form) return
    setChecked(true)
    const found = localIssues()
    setIssues(found)
    setError(null)
    if (Object.keys(found).length) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[aria-invalid=true]")?.focus())
      return
    }
    setBusy(true)
    try {
      if (step !== steps.at(-1)) {
        // The API owns the rules; ask it before moving on.
        await previewProfile(payload())
        go(steps[index + 1])
        return
      }
      const saved = await companyRequest<Result>("/v1/company-setup", "POST", {
        profile: payload(),
        company: { ...company, name: company.name.trim(), tax_number: company.tax_number.trim(), vat_id: company.vat_id.trim() },
        partners: filled.map(partnerPayload),
      })
      finish(saved)
    } catch (cause) {
      if (!(cause instanceof CompanySetupError)) { setError("Das hat nicht geklappt. Bitte versuche es gleich noch einmal."); return }
      if (step === steps.at(-1) && (cause.status === 0 || cause.status >= 500 || cause.code === "already_set_up")) {
        // The answer may be lost although everything was saved.
        const stored = await readCompanyProfile(AbortSignal.timeout(10000)).catch(() => null)
        const current = stored?.current ?? stored?.profiles.at(-1)
        if (current) { finish({ profile: current, accounts_created: [] }); return }
      }
      const own = cause.fields.filter((item) => stepFields[step].includes(item.field))
      if (own.length) {
        setIssues(Object.fromEntries(own.map((item) => [item.field, item.message])))
        setError(own[0].message)
      } else if (cause.fields.length && step !== steps.at(-1)) go(steps[index + 1])
      else {
        const target = steps.find((key) => cause.fields.some((item) => stepFields[key].includes(item.field)))
        if (target) go(target)
        setError(cause.message)
      }
    } finally {
      setBusy(false)
    }
  }
  function finish(saved: Result) {
    localStorage.removeItem(storageKey)
    client.clear()
    setResult(saved)
  }
  async function later() {
    setBusy(true)
    try {
      await companyRequest("/v1/company-setup/dismiss", "POST")
      window.location.assign("/")
    } catch (cause) {
      setError((cause as Error).message)
      setBusy(false)
    }
  }

  if (result) return <Done result={result} form={catalogue.forms.find((item) => item.key === result.profile.legal_form)} heading={heading} />

  const section: SectionProps | null = form && recommended ? { catalogue, form, value: profile, defaults: recommended, onChange: patchProfile, issues, disabled: busy } : null
  const lastStep = index === steps.length - 1
  const { title, text } = stepText(step, form)
  return <Frame
    action={index === 0 && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void later()}>Später</Button>}
    progress={<div className="mx-auto w-full max-w-xl px-4">
      <div role="progressbar" aria-label="Fortschritt" aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={index + 1} aria-valuetext={`Schritt ${index + 1} von ${steps.length}`} className="flex gap-1">
        {steps.map((key, at) => <span key={key} className={`h-1 flex-1 rounded-full ${at <= index ? "bg-foreground" : "bg-muted"}`} />)}
      </div>
    </div>}
    footer={<>
      {index > 0 && <Button type="button" variant="ghost" size="lg" disabled={busy} onClick={() => go(steps[index - 1])}><ArrowLeftIcon data-icon="inline-start" />Zurück</Button>}
      <Button type="submit" form="onboarding-step" size="lg" className="ml-auto min-w-32" disabled={busy || !form || (step !== "form" && !section)}>
        {busy && <Spinner data-icon="inline-start" aria-hidden />}{lastStep ? "Fertig" : "Weiter"}
      </Button>
    </>}>
    <form id="onboarding-step" noValidate className="flex flex-col gap-6" onSubmit={(event) => { event.preventDefault(); void next() }}>
      <div className="flex flex-col gap-1">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">{title}</h1>
        <p className="text-sm text-muted-foreground">{text}</p>
      </div>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      {step === "form" ? <LegalFormPicker catalogue={catalogue} value={profile.legal_form} onChange={chooseForm} suggestion={state.suggestion?.legal_form} disabled={busy} />
        : !section || !form ? defaults.isError
          ? <Alert variant="destructive"><AlertDescription className="flex flex-col items-start gap-3"><p>{defaults.error.message}</p><Button type="button" variant="outline" onClick={() => void defaults.refetch()}>Erneut versuchen</Button></AlertDescription></Alert>
          : <Loading />
        : <FieldGroup>
          {step === "company" && <>
            <EditorInput label={form.capital === "owner" ? "Dein Name und Geschäftsname" : "Name"} required value={company.name} disabled={busy} issue={issues.name} autoComplete={form.capital === "owner" ? "name" : "organization"}
              placeholder={form.capital === "owner" ? "Anna Beispiel, Beispiel Design" : `Beispiel ${form.suffix ?? ""}`.trim()}
              description={form.capital === "owner" ? "So steht er auf deinen Rechnungen. Dein Vor- und Nachname gehört dazu." : form.suffix ? `Vollständig, mit dem Zusatz „${form.suffix}“.` : undefined}
              onChange={(name) => patchCompany({ name })} />
            <EditorInput label="Straße und Hausnummer" value={company.street} disabled={busy} autoComplete="street-address" onChange={(street) => patchCompany({ street })} />
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
              <EditorInput label="PLZ" inputMode="numeric" value={company.zip} disabled={busy} autoComplete="postal-code" onChange={(zip) => patchCompany({ zip })} />
              <EditorInput label="Ort" value={company.city} disabled={busy} autoComplete="address-level2" onChange={(city) => patchCompany({ city })} />
            </div>
            <ActivityFields {...section} />
          </>}
          {step === "register" && <RegisterFields {...section} hideManagement={managedByPartners(form)} />}
          {step === "vat" && <VatFields {...section} />}
          {step === "tax" && <>
            <div className="grid grid-cols-2 items-start gap-3">
              <EditorInput label="Steuernummer" placeholder="123/456/78901" value={company.tax_number} disabled={busy} issue={issues.tax_number} onChange={(tax_number) => patchCompany({ tax_number })} />
              <EditorInput label="USt-IdNr." placeholder="DE123456789" value={company.vat_id} disabled={busy} issue={issues.vat_id} onChange={(vat_id) => patchCompany({ vat_id })} />
              <FieldDescription className="col-span-2 -mt-1">Für Rechnungen reicht eine der beiden. Du kannst sie nachtragen.</FieldDescription>
            </div>
            <TaxOfficeFields {...section} />
          </>}
          {step === "partners" && <>
            <CapitalFields {...section} />
            <PartnerList form={form} partners={partners} checked={checked} disabled={busy} onChange={setPartners} />
          </>}
          {step === "books" && <>
            <BookkeepingFields {...section} />
            <EditorInput label="Diese Angaben gelten ab" type="date" value={validFrom} disabled={busy} issue={issues.valid_from} onChange={(value) => patchProfile({ valid_from: value || undefined })}
              description="Meist der Beginn des Geschäftsjahres. Frühere Jahre kannst du später ergänzen." />
          </>}
        </FieldGroup>}
    </form>
  </Frame>
}

function stepText(step: StepKey, form: LegalForm | undefined): { title: string; text: string } {
  switch (step) {
    case "form": return { title: "Was für ein Unternehmen hast du?", text: "Danach fragt OpenFibu nur, was du wirklich brauchst." }
    case "company": return { title: "Dein Unternehmen", text: form?.label ?? "" }
    case "register": return form?.register
      ? { title: managedByPartners(form) ? "Register" : "Register und Leitung", text: "Diese Angaben kommen auf Rechnungen und Briefe." }
      : { title: form?.organs.management ?? "Leitung", text: "Wer das Unternehmen nach außen vertritt." }
    case "vat": return { title: "Umsatzsteuer", text: form?.vat_default === null ? "Entscheidend ist, was ihr verkauft. Später änderbar." : "Die Vorschläge passen für die meisten. Später änderbar." }
    case "tax": return { title: "Finanzamt", text: "Alles hier kannst du überspringen und später nachtragen." }
    case "partners": {
      const people = form && setupRoles(form).length ? form.organs.partners : null
      const capital = form && (hasCapitalStep(form) || hasReserveFields(form))
      return { title: [people, capital ? "Kapital" : null].filter(Boolean).join(" und "), text: "Du kannst das auch später ergänzen." }
    }
    case "books": return { title: "Buchführung", text: "So rechnet OpenFibu am Ende des Jahres ab." }
  }
}

function PartnerList({ form, partners, checked, disabled, onChange }: { form: LegalForm; partners: PartnerForm[]; checked: boolean; disabled: boolean; onChange: (next: PartnerForm[]) => void }) {
  const roles = setupRoles(form)
  if (!roles.length) return null
  return <>{roles.map((role) => {
    const list = partners.filter((partner) => partner.role === role.role)
    return <div key={role.role} className="flex flex-col gap-3">
      {list.map((partner, index) => {
        const touched = checked && (partner.name.trim() || partner.contribution.trim() || partner.share_parts.trim() || partner.unit_label.trim())
        return <section key={partner.key} aria-label={`${role.label} ${index + 1}`} className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="flex min-h-8 items-center justify-between gap-2">
            <h2 className="text-sm font-medium">{role.label} {index + 1}</h2>
            {list.length > 1 && <Button type="button" variant="ghost" size="icon" aria-label={`${role.label} ${index + 1} entfernen`} disabled={disabled} onClick={() => onChange(partners.filter((item) => item !== partner))}><XIcon /></Button>}
          </div>
          <PartnerFields form={form} roles={[role]} value={partner} disabled={disabled} issues={touched ? partnerIssues(partner) : {}}
            onChange={(patch) => onChange(partners.map((item) => item === partner ? { ...item, ...patch } : item))} />
        </section>
      })}
      {(!role.max || list.length < role.max) && <Button type="button" variant="outline" className="self-start" disabled={disabled} onClick={() => onChange([...partners, newPartner(form, role.role)])}><PlusIcon data-icon="inline-start" />{role.label} hinzufügen</Button>}
      {role.min > 1 && list.filter((item) => item.name.trim()).length < role.min && <p className="text-xs text-muted-foreground">{form.label} braucht mindestens {role.min} {role.label_plural}.</p>}
    </div>
  })}</>
}

function Done({ result, form, heading }: { result: Result; form: LegalForm | undefined; heading: React.RefObject<HTMLHeadingElement | null> }) {
  const { profile } = result
  const vat = { regular: profile.vat_method === "ist" ? "Fällig, wenn der Kunde bezahlt hat" : "Fällig, wenn die Leistung erbracht ist", small_business: "Keine, Kleinunternehmer", exempt: "Keine" }[profile.vat_status]
  const facts = [
    ["Form", form?.label ?? ""],
    ["Gewinnermittlung", profitMethodLabels[profile.profit_method]],
    ["Umsatzsteuer", vat],
    ["Gilt ab", formatDate(profile.valid_from)],
    ...(result.accounts_created.length ? [["Konten", `${result.accounts_created.length} passende Konten angelegt`]] : []),
  ]
  const next = [
    { icon: LandmarkIcon, title: "Bank verbinden", text: "Danach holst du alle Umsätze mit einem Klick.", href: "/transactions?tab=connections" },
    { icon: ReceiptIcon, title: "Rechnung schreiben", text: "Fehlt dafür noch etwas, sagt es dir der Editor.", href: "/invoices" },
    { icon: UploadIcon, title: "Beleg hochladen", text: "Foto oder PDF genügt.", href: "/documents" },
  ]
  return <Frame footer={<Link href="/" className={buttonVariants({ size: "lg", className: "ml-auto" })}>Zur Übersicht</Link>}>
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <CircleCheckIcon className="size-8" aria-hidden />
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none">Alles eingerichtet</h1>
      </div>
      <dl className="divide-y rounded-lg border text-sm">
        {facts.map(([label, value]) => <div key={label} className="flex justify-between gap-4 px-3 py-2.5"><dt className="shrink-0 text-muted-foreground">{label}</dt><dd className="min-w-0 text-right font-medium">{value}</dd></div>)}
      </dl>
      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">So geht es weiter</h2>
        {next.map((item) => <Item key={item.href} variant="outline" className="flex-nowrap" render={<Link href={item.href} />}>
          <ItemMedia variant="icon"><item.icon aria-hidden /></ItemMedia>
          <ItemContent className="min-w-0"><ItemTitle>{item.title}</ItemTitle><ItemDescription className="text-xs">{item.text}</ItemDescription></ItemContent>
          <ItemActions><ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden /></ItemActions>
        </Item>)}
      </div>
      <p className="text-xs text-muted-foreground">Ändern kannst du alles unter Einstellungen, Unternehmen.</p>
    </div>
  </Frame>
}
