import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowRightIcon, PlusIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { FieldGroup, FieldLegend, FieldSeparator, FieldSet } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import {
  changeLegalForm, companyRequest, CompanySetupError, newPartner, parseNumber, partnerForm, partnerIssues, partnerPayload, previewProfile, profileForm, profilePayload,
  useCompanyPartners, useCompanyProfile, useLegalForms, useProfileDefaults, type PartnerForm, type ProfileForm, type ProfilePreview,
} from "@/lib/company-setup"
import { formatDate } from "@/lib/format"
import type { CompanyPartner, CompanyProfile, LegalForm, LegalFormCatalogue } from "@/lib/legal-forms"
import Link from "@/lib/navigation"
import { useSession } from "@/lib/use-session"
import { EditorInput, EditorSwitch } from "./editor-fields"
import { LegalFormPicker } from "./legal-form-picker"
import { ContactField } from "@/components/nonprofit/parts"
import { ReportSession } from "@/components/taxes/report-session"
import { PartnerFields } from "./partner-fields"
import { ActivityFields, BookkeepingFields, CapitalFields, hasCapitalStep, hasReserveFields, profitMethodLabels, RegisterFields, TaxOfficeFields, VatFields, type SectionProps } from "./profile-sections"

const vatStatus = { regular: "Mit Umsatzsteuer", small_business: "Kleinunternehmer", exempt: "Steuerfrei" }
const vatMethod = { ist: "bei Zahlung (Ist)", soll: "bei Leistung (Soll)" }
const vatPeriod = { quarterly: "vierteljährlich", monthly: "monatlich", yearly: "jährlich" }
const labels: Record<string, string> = {
  legal_form: "Unternehmensform", activity: "Tätigkeit", profit_method: "Gewinnermittlung", founded_on: "Gegründet am", fiscal_year_start_month: "Geschäftsjahr beginnt im Monat",
  vat_status: "Umsatzsteuer", vat_method: "Fällig", vat_period: "Meldung", vat_extension: "Einen Monat mehr Zeit", trade_tax_rate: "Hebesatz", municipality: "Gemeinde",
  federal_state: "Bundesland", tax_office: "Finanzamt", tax_advisor: "Mit Steuerberatung", charitable: "Gemeinnützig", corporate_tax_option: "Besteuerung wie eine GmbH",
  in_formation: "In Gründung", in_liquidation: "In Auflösung", extras: "Auflösung", register_type: "Register", register_court: "Registergericht", register_number: "Registernummer",
  registered_office: "Sitz", management: "Leitung", supervisory_board_chair: "Vorsitz im Aufsichtsrat", share_capital: "Kapital", reserve_rate: "Jährliche Rücklage",
  reserve_minimum: "Rücklage bis", reserve_cap_rate: "Grenze der Rücklage",
}

/** Accounts of their own from the dissolution on, § 71 GmbHG, § 270 AktG, § 89 GenG. */
const LIQUIDATION_YEARS: LegalForm["capital"][] = ["share_capital", "share_capital_with_partners", "cooperative"]

export function LegalFormSettings() {
  const session = useSession()
  const user = session.data?.user
  return user ? <Loaded key={user.id} userId={user.id} owner={user.role === "owner"} /> : null
}

function Loaded({ userId, owner }: { userId: string; owner: boolean }) {
  const catalogue = useLegalForms()
  const state = useCompanyProfile(userId)
  const [editing, setEditing] = useState(false)
  if (catalogue.isError || state.isError) return <Alert variant="destructive"><AlertTitle>Unternehmensform nicht geladen</AlertTitle>
    <AlertDescription className="flex flex-col items-start gap-3"><Button variant="outline" onClick={() => { void catalogue.refetch(); void state.refetch() }}>Erneut versuchen</Button></AlertDescription></Alert>
  if (!catalogue.data || !state.data) return <Skeleton role="status" aria-label="Unternehmensform wird geladen" className="h-40 w-full" />
  const { profiles, suggestion } = state.data
  // A state that only starts later is still the one to show.
  const current = state.data.current ?? profiles[0]
  if (!current) return <Card>
    <CardHeader>
      <CardTitle><h2>Unternehmensform</h2></CardTitle>
      <CardDescription>{suggestion ? `Aus deinem Firmennamen: ${suggestion.label}. Lege die Form fest, damit Steuern und Abschluss dazu passen.` : "Lege die Form fest, damit Steuern und Abschluss dazu passen."}</CardDescription>
    </CardHeader>
    {owner && <CardContent><Link href="/onboarding" className={buttonVariants()}>Unternehmensform festlegen</Link></CardContent>}
  </Card>
  const form = catalogue.data.forms.find((item) => item.key === current.legal_form)
  return <>
    {editing ? <ProfileEditor key={current.updated_at} catalogue={catalogue.data} profiles={profiles} current={current} onClose={() => setEditing(false)} />
      : <Summary profile={current} profiles={profiles} form={form} catalogue={catalogue.data} onEdit={owner ? () => setEditing(true) : undefined} />}
    {form && <Partners userId={userId} form={form} owner={owner} />}
  </>
}

function Summary({ profile, profiles, form, catalogue, onEdit }: { profile: CompanyProfile; profiles: CompanyProfile[]; form?: LegalForm; catalogue: LegalFormCatalogue; onEdit?: () => void }) {
  const others = profiles.filter((item) => item.id !== profile.id)
  const facts = [
    ["Gewinnermittlung", profitMethodLabels[profile.profit_method]],
    ["Umsatzsteuer", profile.vat_status === "regular" ? `${vatStatus.regular}, ${vatMethod[profile.vat_method]}, ${vatPeriod[profile.vat_period]}` : vatStatus[profile.vat_status]],
    ["Geschäftsjahr", profile.in_liquidation && form && LIQUIDATION_YEARS.includes(form.capital) && profile.extras?.liquidation_keeps_fiscal_year !== true ? "Zwölf Monate ab der Auflösung" : profile.fiscal_year_start_month === 1 ? "Kalenderjahr" : `Beginnt am 01.${String(profile.fiscal_year_start_month).padStart(2, "0")}.`],
    ...(profile.trade_tax_rate !== null ? [["Hebesatz", `${profile.trade_tax_rate.toLocaleString("de-DE")} %`]] : []),
    ...(profile.share_capital !== null ? [["Kapital", `${profile.share_capital.toLocaleString("de-DE")} €`]] : []),
  ]
  return <Card>
    <CardHeader>
      <CardTitle><h2>{form?.label ?? profile.legal_form}</h2></CardTitle>
      <CardDescription>Gilt ab {formatDate(profile.valid_from)}{profile.in_formation ? ", in Gründung" : profile.in_liquidation ? ", in Auflösung" : ""}{profile.charitable ? ", gemeinnützig" : ""}</CardDescription>
      {onEdit && <CardAction><Button variant="outline" onClick={onEdit}>Ändern</Button></CardAction>}
    </CardHeader>
    <CardContent className="flex flex-col gap-4">
      <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd className="font-medium">{value}</dd></div>)}
      </dl>
      {others.length > 0 && <div className="flex flex-col gap-1 text-sm">
        <p className="text-muted-foreground">Andere Zeiträume</p>
        <ul className="flex flex-col gap-1">
          {others.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-2">
            <span>Ab {formatDate(item.valid_from)}: {catalogue.forms.find((entry) => entry.key === item.legal_form)?.label}, {profitMethodLabels[item.profit_method]}</span>
            {item.valid_from > profile.valid_from && <Badge variant="secondary">Geplant</Badge>}
            {onEdit && <RemoveState profile={item} />}
          </li>)}
        </ul>
      </div>}
    </CardContent>
  </Card>
}

function RemoveState({ profile }: { profile: CompanyProfile }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return <>
    <Button variant="ghost" size="xs" onClick={() => setOpen(true)}>Entfernen</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader><DialogTitle>Zeitraum ab {formatDate(profile.valid_from)} entfernen?</DialogTitle><DialogDescription>Dann gilt wieder der Stand davor. Buchungen bleiben, wie sie sind.</DialogDescription></DialogHeader>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Abbrechen</Button>
          <Button variant="destructive" disabled={busy} onClick={async () => {
            setBusy(true)
            try { await companyRequest(`/v1/company-profile/${profile.id}`, "DELETE"); setOpen(false) }
            catch (cause) { setError((cause as Error).message); setBusy(false) }
          }}>Entfernen</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}

function ProfileEditor({ catalogue, profiles, current, onClose }: { catalogue: LegalFormCatalogue; profiles: CompanyProfile[]; current: CompanyProfile; onClose: () => void }) {
  const [value, setValue] = useState<ProfileForm>(() => profileForm(current))
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [issues, setIssues] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<{ body: object; result: ProfilePreview } | null>(null)
  const form = catalogue.forms.find((item) => item.key === value.legal_form)
  const validFrom = value.valid_from ?? current.valid_from
  const defaults = useProfileDefaults(value, validFrom)
  const recommended = defaults.data?.profile
  function change(next: ProfileForm) { setValue(next); setIssues({}); setError(null) }
  const patch = (changes: Partial<ProfileForm>) => change({ ...value, ...changes })
  const fail = (cause: unknown) => {
    setError(cause instanceof Error ? cause.message : "Das hat nicht geklappt.")
    if (cause instanceof CompanySetupError) setIssues(Object.fromEntries(cause.fields.map((item) => [item.field, item.message])))
  }
  async function check() {
    const wrong = (["trade_tax_rate", "share_capital", "reserve_rate", "reserve_minimum"] as const).filter((field) => value[field].trim() && parseNumber(value[field]) === null)
    if (wrong.length) { setIssues(Object.fromEntries(wrong.map((field) => [field, "Bitte eine Zahl angeben."]))); return }
    if (form?.vat_default === null && !value.vat_status) { setIssues({ vat_status: "Bitte eine Antwort wählen." }); return }
    setBusy(true); setError(null); setIssues({})
    try {
      const body = profilePayload(value, validFrom)
      setPreview({ body, result: await previewProfile(body) })
    } catch (cause) { fail(cause) } finally { setBusy(false) }
  }
  async function save() {
    if (!preview) return
    setBusy(true)
    const stored = profiles.find((item) => item.valid_from === validFrom)
    try {
      await companyRequest("/v1/company-profile", "PUT", { ...preview.body, ...(stored ? { expected_updated_at: stored.updated_at } : {}) })
      toast.add({ title: "Unternehmensform gespeichert", type: "success", priority: "low", timeout: 5000 })
      onClose()
    } catch (cause) { setPreview(null); fail(cause); setBusy(false) }
  }
  const section: SectionProps | null = form && recommended ? { catalogue, form, value, defaults: recommended, onChange: patch, issues, disabled: busy } : null
  const show = (field: string, input: unknown) => showValue(field, input, catalogue)
  return <Card>
    <CardHeader>
      <CardTitle><h2>Unternehmensform ändern</h2></CardTitle>
      <CardDescription>Vor dem Speichern siehst du, was sich ändert.</CardDescription>
    </CardHeader>
    <form noValidate className="flex flex-col gap-6" onSubmit={(event) => { event.preventDefault(); void check() }}>
      <CardContent>
        {error && <Alert variant="destructive" className="mb-5"><AlertDescription>{error}</AlertDescription></Alert>}
        <FieldGroup>
          <EditorInput label="Gilt ab" type="date" value={validFrom} disabled={busy} issue={issues.valid_from} onChange={(valid_from) => patch({ valid_from: valid_from || undefined })}
            description={profiles.some((item) => item.valid_from === validFrom) ? "Berichtigt den Stand ab diesem Tag." : "Der Stand davor bleibt für frühere Zeiten erhalten."} />
          {picking || !form ? <LegalFormPicker catalogue={catalogue} value={value.legal_form} disabled={busy} onChange={(key) => change(changeLegalForm(value, key))} />
            : <div className="flex items-center justify-between gap-3 rounded-lg border p-3"><p className="min-w-0 text-sm font-medium">{form.label}</p><Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setPicking(true)}>Andere Form</Button></div>}
          {section && form ? <>
            <Section title="Unternehmen"><ActivityFields {...section} />
              {form.liquidation_possible && <EditorSwitch label="In Auflösung" description="Das Unternehmen wird beendet („in Liquidation“). Trage oben bei „Gilt ab“ den Tag der Auflösung ein." checked={value.in_liquidation ?? false} disabled={busy} onChange={(in_liquidation) => patch({ in_liquidation })} />}
              {form.liquidation_possible && value.in_liquidation && <>
                <EditorInput label="Beendet am" type="date" value={String(value.extras?.liquidation_ended_on ?? "")} disabled={busy} issue={issues.extras} onChange={(day) => patch({ extras: { ...value.extras, liquidation_ended_on: day || undefined } })}
                  description="Letzter Tag, wenn alles verteilt ist. Vorher leer lassen." />
                {LIQUIDATION_YEARS.includes(form.capital) && <EditorSwitch label="Altes Geschäftsjahr bleibt" description="Sonst beginnt mit der Auflösung ein neues Geschäftsjahr von zwölf Monaten." checked={value.extras?.liquidation_keeps_fiscal_year === true} disabled={busy}
                  onChange={(keeps) => patch({ extras: { ...value.extras, liquidation_keeps_fiscal_year: keeps || undefined } })} />}
              </>}
              {form.corporate_tax_option_possible && <EditorSwitch label="Besteuerung wie eine GmbH" description="Nur mit Antrag beim Finanzamt (§ 1a KStG)." checked={value.corporate_tax_option ?? false} disabled={busy} onChange={(corporate_tax_option) => patch({ corporate_tax_option })} />}
            </Section>
            {(form.register || form.organs.management) && <Section title="Register und Leitung"><RegisterFields {...section} /></Section>}
            <Section title="Umsatzsteuer"><VatFields {...section} /></Section>
            {(form.vat || (form.vat_option && value.vat_status === "regular") || form.income_tax !== "none") && <Section title="Finanzamt"><TaxOfficeFields {...section} /></Section>}
            {(hasCapitalStep(form) || hasReserveFields(form)) && <Section title="Kapital"><CapitalFields {...section} /></Section>}
            <Section title="Buchführung"><BookkeepingFields {...section} /></Section>
          </> : value.legal_form ? defaults.isError ? <Alert variant="destructive"><AlertDescription>{defaults.error.message}</AlertDescription></Alert> : <Skeleton className="h-64 w-full" /> : null}
        </FieldGroup>
      </CardContent>
      <CardFooter className="flex-wrap justify-end gap-2 border-t">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Abbrechen</Button>
        <Button type="submit" disabled={busy || !section}>{busy && <Spinner data-icon="inline-start" aria-hidden />}Änderungen ansehen</Button>
      </CardFooter>
    </form>
    <Dialog open={!!preview} onOpenChange={(open) => { if (!open && !busy) setPreview(null) }}>
      <DialogContent className="max-h-[85svh] overflow-y-auto">
        {preview && <>
          <DialogHeader><DialogTitle>{preview.result.changes.length ? "Das ändert sich" : "Nichts geändert"}</DialogTitle>
            <DialogDescription>{preview.result.changes.length ? `Ab ${formatDate(validFrom)}. Bestehende Buchungen und Rechnungen bleiben, wie sie sind.` : "Deine Angaben entsprechen dem gespeicherten Stand."}</DialogDescription></DialogHeader>
          {preview.result.changes.length > 0 && <ul className="divide-y rounded-lg border text-sm">
            {preview.result.changes.map((item) => <li key={item.field} className="flex flex-col gap-0.5 px-3 py-2">
              <span className="text-muted-foreground">{labels[item.field] ?? item.field}</span>
              <span className="flex flex-wrap items-center gap-1.5"><span className="text-muted-foreground">{show(item.field, item.before)}</span><ArrowRightIcon className="size-3.5" aria-label="wird zu" /><span className="font-medium">{show(item.field, item.after)}</span></span>
            </li>)}
          </ul>}
          {preview.result.accounts_created.length > 0 && <p className="text-sm text-muted-foreground">Dazu {preview.result.accounts_created.length === 1 ? "kommt ein passendes Konto" : `kommen ${preview.result.accounts_created.length} passende Konten`}.</p>}
          {preview.result.warnings.map((warning) => <Alert key={warning.message}><AlertDescription>{warning.message}</AlertDescription></Alert>)}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPreview(null)}>Zurück</Button>
            <Button disabled={busy || !preview.result.changes.length} onClick={() => void save()}>{busy && <Spinner data-icon="inline-start" aria-hidden />}Speichern</Button>
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </Card>
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <><FieldSeparator /><FieldSet><FieldLegend>{title}</FieldLegend><FieldGroup>{children}</FieldGroup></FieldSet></>
}

function showValue(field: string, value: unknown, catalogue: LegalFormCatalogue): string {
  if (value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)) return "leer"
  if (field === "extras") {
    const { liquidation_ended_on: ended, liquidation_keeps_fiscal_year: keeps } = value as Record<string, unknown>
    return [typeof ended === "string" && `beendet am ${formatDate(ended)}`, keeps && "altes Geschäftsjahr bleibt"].filter(Boolean).join(", ") || "leer"
  }
  if (typeof value === "boolean") return value ? "ja" : "nein"
  if (field === "legal_form") return catalogue.forms.find((item) => item.key === value)?.label ?? String(value)
  if (field === "activity") return catalogue.activities.find((item) => item.key === value)?.label ?? String(value)
  if (field === "federal_state") return catalogue.federal_states.find((item) => item.key === value)?.label ?? String(value)
  if (field === "profit_method") return profitMethodLabels[value as CompanyProfile["profit_method"]]
  if (field === "vat_status") return vatStatus[value as CompanyProfile["vat_status"]]
  if (field === "vat_method") return vatMethod[value as CompanyProfile["vat_method"]]
  if (field === "vat_period") return vatPeriod[value as CompanyProfile["vat_period"]]
  if (field === "management" && Array.isArray(value)) return value.map((item: { name?: string; chair?: boolean }) => `${item.name}${item.chair ? " (Vorsitz)" : ""}`).join(", ")
  if (field.endsWith("_on") && typeof value === "string") return formatDate(value)
  if (typeof value === "number") return `${value.toLocaleString("de-DE")}${field.endsWith("_rate") ? " %" : field === "share_capital" || field === "reserve_minimum" ? " €" : ""}`
  return typeof value === "string" ? value : "geändert"
}

function Partners({ userId, form, owner }: { userId: string; form: LegalForm; owner: boolean }) {
  const partners = useCompanyPartners(userId)
  const client = useQueryClient()
  const [editing, setEditing] = useState<{ partner?: CompanyPartner; value: PartnerForm } | null>(null)
  const rows = partners.data?.data ?? []
  // A sole owner is the company itself; only further people are listed.
  const roles = form.partner_roles.filter((role) => role.role !== "owner")
  if (!roles.length && !rows.length) return null
  const role = (key: string) => form.partner_roles.find((item) => item.role === key)?.label ?? "Passt nicht zur Form"
  return <Card>
    <CardHeader>
      <CardTitle><h2>{form.capital === "owner" ? "Stille Beteiligte" : form.organs.partners ?? "Beteiligte"}</h2></CardTitle>
      {owner && roles.length > 0 && <CardAction><Button variant="outline" onClick={() => setEditing({ value: newPartner(form, roles[0].role) })}><PlusIcon data-icon="inline-start" />Hinzufügen</Button></CardAction>}
    </CardHeader>
    <CardContent>
      {partners.isError ? <Alert variant="destructive"><AlertDescription className="flex flex-col items-start gap-3"><p>Die Liste konnte nicht geladen werden.</p><Button variant="outline" onClick={() => void partners.refetch()}>Erneut versuchen</Button></AlertDescription></Alert>
        : !partners.data ? <Skeleton className="h-16 w-full" />
        : !rows.length ? <p className="text-sm text-muted-foreground">Noch niemand eingetragen.</p>
        : <ItemGroup className="gap-2">{rows.map((partner) => <Item key={partner.id} variant="outline" size="sm" className="flex-nowrap">
          <ItemContent className="min-w-0"><ItemTitle>{partner.name}</ItemTitle>
            <ItemDescription className="text-xs">{[role(partner.role), partner.contribution ? `${partner.contribution.toLocaleString("de-DE", { minimumFractionDigits: 2 })} €` : "", partner.unit_label, partner.left_on ? `bis ${formatDate(partner.left_on)}` : ""].filter(Boolean).join(", ")}</ItemDescription></ItemContent>
          {owner && <ItemActions><Button variant="ghost" size="sm" aria-label={`${partner.name} bearbeiten`} onClick={() => setEditing({ partner, value: partnerForm(partner) })}>Bearbeiten</Button></ItemActions>}
        </Item>)}</ItemGroup>}
    </CardContent>
    {editing && <PartnerDialog userId={userId} form={form} roles={roles.length ? roles : form.partner_roles} {...editing} onClose={(saved) => {
      setEditing(null)
      if (saved) void client.invalidateQueries({ queryKey: ["company", "partners"] })
    }} />}
  </Card>
}

function PartnerDialog({ userId, form, roles, partner, value: initial, onClose }: { userId: string; form: LegalForm; roles: LegalForm["partner_roles"]; partner?: CompanyPartner; value: PartnerForm; onClose: (saved: boolean) => void }) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [checked, setChecked] = useState(false)
  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true); setError(null)
    try {
      await action()
      toast.add({ title: done, type: "success", priority: "low", timeout: 5000 })
      onClose(true)
    } catch (cause) { setError((cause as Error).message); setBusy(false) }
  }
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(false) }}>
    <DialogContent className="max-h-[85svh] overflow-y-auto">
      <DialogHeader><DialogTitle>{partner ? partner.name : "Hinzufügen"}</DialogTitle><DialogDescription className="sr-only">Angaben zur beteiligten Person</DialogDescription></DialogHeader>
      <form noValidate className="flex flex-col gap-5" onSubmit={(event) => {
        event.preventDefault()
        setChecked(true)
        if (Object.keys(partnerIssues(value)).length) return
        void run(() => partner ? companyRequest(`/v1/company-partners/${partner.id}`, "PATCH", partnerPayload(value)) : companyRequest("/v1/company-partners", "POST", partnerPayload(value)), "Gespeichert")
      }}>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <PartnerFields form={form} roles={roles} value={value} disabled={busy} dates issues={checked ? partnerIssues(value) : {}} onChange={(patch) => setValue((current) => ({ ...current, ...patch }))} />
        <ReportSession userId={userId}>{(owner) => <ContactField owner={owner} label="Kontakt" value={value.contact_id ?? null}
          hint="Die Anschrift für die Steuererklärung kommt aus diesem Kontakt." onChange={(contact) => setValue((current) => ({ ...current, contact_id: contact?.id ?? null }))} />}</ReportSession>
        <DialogFooter>
          {partner && <Button type="button" variant="ghost" className="sm:mr-auto" disabled={busy} onClick={() => void run(() => companyRequest(`/v1/company-partners/${partner.id}`, "DELETE"), "Entfernt")}>Entfernen</Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={() => onClose(false)}>Abbrechen</Button>
          <Button type="submit" disabled={busy}>{busy && <Spinner data-icon="inline-start" aria-hidden />}Speichern</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
