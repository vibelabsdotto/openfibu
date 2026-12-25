import { PlusIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldDescription, FieldGroup } from "@/components/ui/field"
import { EditorChoice, EditorInput, EditorSelect, EditorSwitch } from "./editor-fields"
import type { LegalForm, LegalFormCatalogue, ProfitMethod } from "@/lib/legal-forms"
import type { ProfileDefaults, ProfileForm } from "@/lib/company-setup"

/** Parts of the company profile, shared by the first setup and the settings.
 * What appears follows from the properties of the legal form. */
export type SectionProps = {
  catalogue: LegalFormCatalogue
  form: LegalForm
  value: ProfileForm
  /** Recommendations of the API; shown until the user chooses. */
  defaults: ProfileDefaults
  onChange: (patch: Partial<ProfileForm>) => void
  issues: Record<string, string>
  disabled?: boolean
}

const months = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"]
const registerNames: Record<string, string> = {
  HRA: "Handelsregister A (HRA)", HRB: "Handelsregister B (HRB)", GnR: "Genossenschaftsregister (GnR)", PR: "Partnerschaftsregister (PR)",
  GsR: "Gesellschaftsregister (GsR)", VR: "Vereinsregister (VR)", StiftR: "Stiftungsregister",
}
export const profitMethodLabels: Record<ProfitMethod, string> = {
  euer: "Einnahmen und Ausgaben (EÜR)", balance: "Bilanz", records: "Einfache Aufzeichnungen",
}
const profitMethodTexts: Record<ProfitMethod, string> = {
  euer: "Gewinn ist, was hereinkam, minus was hinausging.",
  balance: "Zeigt zusätzlich, was dem Unternehmen gehört und was es schuldet.",
  records: "Einnahmen, Ausgaben und Bestände geordnet zusammengestellt.",
}

export function ActivityFields({ catalogue, form, value, defaults, onChange, issues, disabled }: SectionProps) {
  return <>
    {form.activities.length > 1 && <EditorSelect label="Was macht das Unternehmen?" value={value.activity ?? defaults.activity} disabled={disabled}
      items={catalogue.activities.filter((item) => form.activities.includes(item.key)).map((item) => ({ value: item.key, label: item.label }))}
      onChange={(next) => onChange({ activity: next as ProfileForm["activity"], profit_method: undefined })} />}
    <EditorInput label={form.capital === "owner" ? "Start der Tätigkeit" : "Gegründet am"} type="date" value={value.founded_on} disabled={disabled}
      issue={issues.founded_on} onChange={(founded_on) => onChange({ founded_on })} description="Bei Gründung in diesem Jahr wird das erste Geschäftsjahr kürzer." />
    {form.charitable_possible && <EditorSwitch label="Gemeinnützig" description="Das Finanzamt hat die Gemeinnützigkeit bestätigt." disabled={disabled}
      checked={value.charitable ?? defaults.charitable} onChange={(charitable) => onChange({ charitable })} />}
  </>
}

/** hideManagement: the partners themselves manage and are asked elsewhere. */
export function RegisterFields({ form, value, defaults, onChange, issues, disabled, hideManagement = false }: SectionProps & { hideManagement?: boolean }) {
  const formation = value.in_formation ?? defaults.in_formation
  const managers = value.management.length ? value.management : [{ name: "", role: "", chair: false }]
  const setManager = (index: number, patch: Partial<ProfileForm["management"][number]>) =>
    onChange({ management: managers.map((item, at) => at === index ? { ...item, ...patch } : item) })
  const board = form.organs.supervisory_board
  return <>
    {form.in_formation_possible && <EditorSwitch label="Noch nicht eingetragen" description="Bis zum Eintrag heißt es „in Gründung“." disabled={disabled}
      checked={formation} onChange={(in_formation) => onChange({ in_formation })} />}
    {form.register && !formation && <FieldGroup className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
      <EditorInput label="Registergericht" placeholder="Amtsgericht Leipzig" value={value.register_court} disabled={disabled} onChange={(register_court) => onChange({ register_court })} />
      <EditorInput label="Nummer" placeholder="12345" value={value.register_number} disabled={disabled} issue={issues.register_number} onChange={(register_number) => onChange({ register_number })} />
      <FieldDescription className="col-span-2 -mt-2">{registerNames[form.register]}{form.register_required ? ". Steht im Registerauszug." : ". Nur ausfüllen, wenn es einen Eintrag gibt."}</FieldDescription>
    </FieldGroup>}
    {form.letterhead.fields.includes("registered_office") && <EditorInput label="Sitz" value={value.registered_office} disabled={disabled}
      description="Ort laut Vertrag oder Satzung. Leer lassen, wenn er zur Anschrift passt." onChange={(registered_office) => onChange({ registered_office })} />}
    {form.organs.management && !hideManagement && <FieldGroup className="gap-3">
      {managers.map((manager, index) => <div key={index} className="flex items-end gap-2">
        <div className="min-w-0 flex-1"><EditorInput label={index ? `${form.organs.management} ${index + 1}` : form.organs.management!} placeholder="Vor- und Nachname"
          value={manager.name} disabled={disabled} onChange={(name) => setManager(index, { name })} /></div>
        {managers.length > 1 && <Button type="button" variant="ghost" size="icon" aria-label={`${manager.name || `Person ${index + 1}`} entfernen`} disabled={disabled}
          onClick={() => onChange({ management: managers.filter((_, at) => at !== index) })}><XIcon /></Button>}
      </div>)}
      {form.letterhead.fields.includes("management_chair") && managers.filter((item) => item.name.trim()).length > 1 && <EditorSelect label="Vorsitz im Vorstand" disabled={disabled}
        value={String(managers.findIndex((item) => item.chair))} onChange={(next) => onChange({ management: managers.map((item, index) => ({ ...item, chair: String(index) === next })) })}
        items={[{ value: "-1", label: "Kein Vorsitz" }, ...managers.map((item, index) => ({ value: String(index), label: item.name || `Person ${index + 1}` }))]} />}
      <Button type="button" variant="outline" size="sm" className="self-start" disabled={disabled || !managers.at(-1)?.name.trim()}
        onClick={() => onChange({ management: [...managers, { name: "", role: "", chair: false }] })}><PlusIcon data-icon="inline-start" />Weitere Person</Button>
    </FieldGroup>}
    {(board === "required" || (board === "possible" && value.supervisory_board_chair)) && <EditorInput label="Vorsitz im Aufsichtsrat" placeholder="Vor- und Nachname"
      value={value.supervisory_board_chair} disabled={disabled} onChange={(supervisory_board_chair) => onChange({ supervisory_board_chair })} />}
  </>
}

export function VatFields({ form, value, defaults, onChange, issues, disabled }: SectionProps) {
  const option = !form.vat && !!form.vat_option
  if (!form.vat && !option) return <p className="text-sm text-muted-foreground">{form.label} wird hier ohne Umsatzsteuer geführt. Du musst nichts einstellen.</p>
  // Without a suggestion the question stays open until it is answered.
  const open = form.vat_default === null
  const status = value.vat_status ?? (open ? undefined : defaults.vat_status)
  const period = value.vat_period ?? defaults.vat_period
  const free = form.tax[value.activity ?? defaults.activity]?.cash_vat === "unlimited"
  return <>
    <EditorChoice<ProfileForm["vat_status"] & string> label={option ? "Zahlen Eigentümer mit Umsatzsteuer?" : open ? "Berechnet ihr Umsatzsteuer?" : "Berechnest du Umsatzsteuer?"} value={status} disabled={disabled} onChange={(vat_status) => onChange({ vat_status, ...(option ? { vat_method: vat_status === "regular" ? "ist" : undefined } : {}) })} issue={issues.vat_status} items={option ? [
      { value: "exempt", label: "Nein", description: "Das Hausgeld ist steuerfrei. So machen es fast alle." },
      { value: "regular", label: "Ja, einzelne", description: "Zum Beispiel ein Laden. Die Gemeinschaft hat dafür auf die Steuerbefreiung verzichtet (§ 9 UStG)." },
    ] : open ? [
      { value: "small_business", label: "Nein, die Umsätze sind klein", description: "Verkauf, Eintritt und Werbung bis 25.000 € im Vorjahr und 100.000 € in diesem Jahr. Mitgliedsbeiträge und Spenden zählen in der Regel nicht mit." },
      { value: "exempt", label: "Nein, nur Beiträge, Spenden oder Steuerfreies", description: "Es wird nichts verkauft, oder alles Verkaufte ist steuerfrei." },
      { value: "regular", label: "Ja", description: "Die Umsätze liegen über der Grenze, oder ihr habt auf die Kleinunternehmerregelung verzichtet." },
    ] : [
      { value: "regular", label: "Ja", description: "Du schlägst sie auf deine Preise auf und bekommst gezahlte zurück." },
      { value: "small_business", label: "Nein, Kleinunternehmer", description: "Möglich bis 25.000 € Umsatz im Vorjahr und 100.000 € im laufenden Jahr." },
      { value: "exempt", label: "Nein, alles steuerfrei", description: "Zum Beispiel nur Heilbehandlungen oder Wohnungsvermietung." },
    ]} />
    {status === "regular" && <>
      {!option && <EditorSelect label="Wann ist sie fällig?" value={value.vat_method ?? defaults.vat_method} disabled={disabled} onChange={(next) => onChange({ vat_method: next as ProfileForm["vat_method"] })}
        items={[{ value: "ist", label: "Wenn der Kunde bezahlt hat (Ist)" }, { value: "soll", label: "Wenn die Leistung erbracht ist (Soll)" }]}
        description={(value.vat_method ?? defaults.vat_method) === "ist"
          ? free ? "Das Finanzamt muss es auf Antrag erlaubt haben. Eine Umsatzgrenze gibt es für dich nicht." : "Das Finanzamt muss es auf Antrag erlaubt haben. Möglich bis 800.000 € Umsatz im Vorjahr."
          : "Der Regelfall ohne Antrag, auch wenn der Kunde noch nicht bezahlt hat."} />}
      <EditorSelect label="Wie oft meldest du sie?" value={period} disabled={disabled} onChange={(next) => onChange({ vat_period: next as ProfileForm["vat_period"], ...(next === "yearly" ? { vat_extension: false } : {}) })}
        items={[{ value: "quarterly", label: "Alle drei Monate" }, { value: "monthly", label: "Jeden Monat" }, { value: "yearly", label: "Einmal im Jahr" }]}
        description={period === "quarterly" ? "Der Regelfall bis 9.000 € Umsatzsteuer im Vorjahr."
          : period === "monthly" ? "Ab mehr als 9.000 € Umsatzsteuer im Vorjahr, ab 2027 auch im Gründungsjahr und im Jahr danach."
          : "Nur wenn das Finanzamt dich befreit hat, möglich bis 2.000 € Umsatzsteuer im Vorjahr."} />
      {period !== "yearly" && <EditorSwitch label="Einen Monat mehr Zeit" description="Dauerfristverlängerung: gilt, wenn du sie beim Finanzamt beantragt hast." disabled={disabled}
        checked={value.vat_extension ?? defaults.vat_extension} onChange={(vat_extension) => onChange({ vat_extension })} />}
    </>}
  </>
}

export function TaxOfficeFields({ catalogue, form, value, defaults, onChange, issues, disabled }: SectionProps) {
  const tradeTax = form.tax[value.activity ?? defaults.activity]?.trade_tax !== "no" || value.corporate_tax_option === true
  return <>
    <EditorInput label="Finanzamt" placeholder="Leipzig II" value={value.tax_office} disabled={disabled} onChange={(tax_office) => onChange({ tax_office })} />
    <EditorSelect label="Bundesland" value={value.federal_state || "none"} disabled={disabled} onChange={(next) => onChange({ federal_state: next === "none" ? "" : next })}
      description="Für Feiertage: Fällt eine Frist darauf, verschiebt sie sich."
      items={[{ value: "none", label: "Noch nicht gewählt" }, ...catalogue.federal_states.map((state) => ({ value: state.key, label: state.label }))]} />
    {tradeTax && <FieldGroup className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
      <EditorInput label="Gemeinde" value={value.municipality} disabled={disabled} onChange={(municipality) => onChange({ municipality })} />
      <EditorInput label="Hebesatz" addon="%" inputMode="decimal" placeholder="460" value={value.trade_tax_rate} disabled={disabled} issue={issues.trade_tax_rate} onChange={(trade_tax_rate) => onChange({ trade_tax_rate })} />
      <FieldDescription className="col-span-2 -mt-2">Für die Gewerbesteuer. Den Hebesatz nennt deine Gemeinde auf ihrer Website.</FieldDescription>
    </FieldGroup>}
  </>
}

const capitalNames: Partial<Record<LegalForm["capital"], string>> = { share_capital_with_partners: "Grundkapital", cooperative: "Gezeichnete Anteile" }
export const hasCapitalStep = (form: LegalForm) => form.minimum_capital !== null
/** Rule of the statutes: own rate for the reserve, unlike a rate set by law. */
const ownReserve = (form: LegalForm) => form.reserve === "statute"
export function CapitalFields({ form, value, onChange, issues, disabled }: SectionProps) {
  const euro = (amount: number) => `${amount.toLocaleString("de-DE")} €`
  return <>
    {hasCapitalStep(form) && <EditorInput label={capitalNames[form.capital] ?? (form.reserve === "aktg" ? "Grundkapital" : "Stammkapital")} addon="€" inputMode="decimal"
      placeholder={form.minimum_capital!.toLocaleString("de-DE")} value={value.share_capital} disabled={disabled} issue={issues.share_capital} onChange={(share_capital) => onChange({ share_capital })}
      description={`${form.capital_below === null ? `Mindestens ${euro(form.minimum_capital!)}` : `Ab ${euro(form.minimum_capital!)}, unter ${euro(form.capital_below)}`} (${form.minimum_capital_basis}).`} />}
    {ownReserve(form) && <FieldGroup className="grid grid-cols-2 gap-3">
      <EditorInput label="Jährliche Rücklage" addon="%" inputMode="decimal" value={value.reserve_rate} disabled={disabled} issue={issues.reserve_rate} onChange={(reserve_rate) => onChange({ reserve_rate })} />
      <EditorInput label="Bis zum Betrag" addon="€" inputMode="decimal" value={value.reserve_minimum} disabled={disabled} issue={issues.reserve_minimum} onChange={(reserve_minimum) => onChange({ reserve_minimum })} />
      <FieldDescription className="col-span-2 -mt-2">Beide Werte stehen in der Satzung.</FieldDescription>
    </FieldGroup>}
  </>
}
export const hasReserveFields = ownReserve

export function BookkeepingFields({ form, value, defaults, onChange, issues, disabled }: SectionProps) {
  const activity = value.activity ?? defaults.activity
  const rule = form.profit_methods.find((item) => item.activity === activity)
  const method = value.profit_method ?? defaults.profit_method
  const month = value.fiscal_year_start_month ?? defaults.fiscal_year_start_month
  return <>
    {rule && (rule.allowed.length > 1
      ? <EditorChoice<ProfitMethod> label="Wie ermittelst du den Gewinn?" value={method} disabled={disabled} onChange={(profit_method) => onChange({ profit_method })}
        items={rule.allowed.map((key) => ({ value: key, label: profitMethodLabels[key], description: profitMethodTexts[key], badge: key === rule.default ? "Empfohlen" : undefined }))} />
      : <div className="flex flex-col gap-1 rounded-lg border p-3 text-sm"><p className="font-medium">{profitMethodLabels[rule.default]}</p><p className="text-muted-foreground">{profitMethodTexts[rule.default]}</p></div>)}
    {rule && <p className="text-sm text-muted-foreground">{rule.reason} <span className="text-xs">({rule.basis})</span></p>}
    {(form.fiscal_year !== "calendar" || activity === "agriculture") && <EditorSelect label="Das Geschäftsjahr beginnt im" value={String(month)} disabled={disabled} onChange={(next) => onChange({ fiscal_year_start_month: Number(next) })}
      items={months.map((label, index) => ({ value: String(index + 1), label }))} description={issues.fiscal_year_start_month ?? (activity === "agriculture" ? "In der Landwirtschaft meist Juli bis Juni." : "Meist Januar. Etwas anderes steht im Vertrag.")} />}
    <EditorSwitch label="Mit Steuerberatung" description="Eine Steuerberatung gibt deine Erklärungen ab. Dafür gelten längere Fristen." disabled={disabled}
      checked={value.tax_advisor ?? defaults.tax_advisor} onChange={(tax_advisor) => onChange({ tax_advisor })} />
  </>
}
