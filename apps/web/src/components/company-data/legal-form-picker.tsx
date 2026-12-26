import { useId, useState } from "react"
import { ChevronDownIcon, SearchIcon } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "@/components/ui/field"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { EditorChoice } from "./editor-fields"
import type { Activity, LegalForm, LegalFormCatalogue } from "@/lib/legal-forms"

const FIRST = 5
const plain = (text: string) => text.toLocaleLowerCase("de").replace(/[.\-()]/g, "").replace(/\s+/g, " ").trim()

export function searchForms(forms: LegalForm[], query: string) {
  const words = plain(query).split(" ").filter(Boolean)
  const rank = (form: LegalForm) => {
    const names = [form.label, form.suffix ?? "", ...form.search].map(plain)
    if (names.some((name) => name === plain(query))) return 0
    if (names.some((name) => name.startsWith(words[0]))) return 1
    return 2
  }
  return forms
    .filter((form) => {
      const text = plain([form.label, form.suffix, form.explanation, ...form.search].join(" "))
      return words.every((word) => text.includes(word))
    })
    .sort((a, b) => rank(a) - rank(b))
}

type Props = {
  catalogue: LegalFormCatalogue
  value: string
  onChange: (key: string) => void
  suggestion?: string
  disabled?: boolean
}
/** Every legal form of the catalogue: by group, by search or by questions. */
export function LegalFormPicker({ catalogue, value, onChange, suggestion, disabled }: Props) {
  const [query, setQuery] = useState("")
  const [helping, setHelping] = useState(false)
  const chosenGroup = catalogue.forms.find((form) => form.key === value)?.group
  const [open, setOpen] = useState<string | null>(chosenGroup ?? null)
  const [all, setAll] = useState(false)
  const suggested = catalogue.forms.find((form) => form.key === suggestion)
  if (helping)
    return <Helper catalogue={catalogue} value={value} onChange={onChange} onClose={() => {
      setHelping(false)
      setOpen(catalogue.forms.find((form) => form.key === value)?.group ?? null)
    }} />
  const found = query.trim() ? searchForms(catalogue.forms, query) : null
  return <div className="flex flex-col gap-4">
    {suggested && !found && <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">Vorschlag aus deinem Firmennamen</p>
      <FormOptions forms={[suggested]} value={value} onChange={onChange} disabled={disabled} label="Vorschlag" />
    </div>}
    <InputGroup>
      <InputGroupAddon><SearchIcon aria-hidden /></InputGroupAddon>
      <InputGroupInput type="search" aria-label="Unternehmensform suchen" placeholder="Suchen, etwa GmbH oder Verein"
        value={query} disabled={disabled} onChange={(event) => setQuery(event.target.value)} />
    </InputGroup>
    <Button type="button" variant="link" className="-my-2 self-start px-0" disabled={disabled} onClick={() => setHelping(true)}>Ich weiß es nicht</Button>
    {found ? found.length
      ? <FormOptions forms={found.slice(0, 8)} value={value} onChange={onChange} disabled={disabled} label="Treffer" />
      : <p role="status" className="text-sm text-muted-foreground">Nichts gefunden. Versuche ein anderes Wort oder tippe auf „Ich weiß es nicht“.</p>
      : <div className="flex flex-col gap-2">
        {catalogue.groups.map((group) => {
          const forms = catalogue.forms.filter((form) => form.group === group.key)
          const chosen = forms.find((form) => form.key === value)
          const shown = all ? forms : forms.filter((form, index) => index < FIRST || form === chosen)
          return <Collapsible key={group.key} open={open === group.key} onOpenChange={(next) => { setOpen(next ? group.key : null); setAll(false) }}
            className="rounded-lg border">
            <CollapsibleTrigger disabled={disabled} className="flex min-h-12 w-full items-center gap-2 rounded-lg px-3 text-left text-sm font-medium outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50">
              <span className="min-w-0 flex-1">{group.label}</span>
              {chosen && <span className="min-w-0 truncate font-normal text-muted-foreground">{chosen.label}</span>}
              <ChevronDownIcon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open === group.key && "rotate-180")} />
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-2 px-2 pb-2">
              <FormOptions forms={shown} value={value} onChange={onChange} disabled={disabled} label={group.label} />
              {shown.length < forms.length && <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>{forms.length - shown.length} weitere zeigen</Button>}
            </CollapsibleContent>
          </Collapsible>
        })}
      </div>}
  </div>
}

function FormOptions({ forms, value, onChange, disabled, label }: { forms: LegalForm[]; value: string; onChange: (key: string) => void; disabled?: boolean; label: string }) {
  const id = useId()
  return <RadioGroup aria-label={label} value={forms.some((form) => form.key === value) ? value : null} disabled={disabled} onValueChange={(next) => onChange(next as string)}>
    {forms.map((form) => <FieldLabel key={form.key} htmlFor={`${id}-${form.key}`}>
      <Field orientation="horizontal">
        <FieldContent>
          <FieldTitle>{form.label}</FieldTitle>
          <FieldDescription className="text-xs">{form.explanation}</FieldDescription>
        </FieldContent>
        <RadioGroupItem id={`${id}-${form.key}`} value={form.key} />
      </Field>
    </FieldLabel>)}
  </RadioGroup>
}

type Who = "solo" | "partners" | "association" | "community"
/** Three questions; the answer follows from the properties of the catalogue. */
function Helper({ catalogue, value, onChange, onClose }: { catalogue: LegalFormCatalogue; value: string; onChange: (key: string) => void; onClose: () => void }) {
  const [who, setWho] = useState<Who>()
  const [registered, setRegistered] = useState<"yes" | "no">()
  const [activity, setActivity] = useState<Activity>()
  const asksRegister = who && who !== "community"
  const asksActivity = (who === "solo" || who === "partners") && registered === "no"
  const complete = who === "community" || (asksRegister && registered && (!asksActivity || activity))
  const matches = !complete ? [] : catalogue.forms.filter((form) => {
    if (who === "community") return form.capital === "community"
    if (form.foreign || form.register_required !== (registered === "yes")) return false
    if (who === "association") return form.group === "association"
    if (activity && !form.activities.includes(activity)) return false
    // With an entry the owner may also be the only shareholder of a company.
    return form.group === who || (registered === "yes" && form.group === "corporation")
  })
  const choose = (next: () => void) => { onChange(""); next() }
  return <div className="flex flex-col gap-6">
    <EditorChoice<Who> label="Wer steht hinter dem Unternehmen?" value={who} onChange={(next) => choose(() => { setWho(next); setRegistered(undefined); setActivity(undefined) })} items={[
      { value: "solo", label: "Nur ich" },
      { value: "partners", label: "Ich und andere zusammen" },
      { value: "association", label: "Ein Verein, eine Stiftung oder eine Genossenschaft" },
      { value: "community", label: "Die Eigentümer eines Hauses mit mehreren Wohnungen" },
    ]} />
    {asksRegister && <EditorChoice<"yes" | "no"> label="Steht es in einem öffentlichen Register?" value={registered} onChange={(next) => choose(() => { setRegistered(next); setActivity(undefined) })} items={[
      { value: "yes", label: "Ja", description: "Zum Beispiel im Handels- oder Vereinsregister. Dafür warst du bei einem Notar." },
      { value: "no", label: "Nein" },
    ]} />}
    {asksActivity && <EditorChoice<Activity> label="Was machst du?" value={activity} onChange={(next) => choose(() => setActivity(next))} items={[
      { value: "commercial", label: "Handel, Handwerk oder andere Gewerbe", description: "Du hast ein Gewerbe angemeldet oder musst es noch." },
      { value: "freelance", label: "Freier Beruf", description: "Zum Beispiel Beratung, Gestaltung, Medizin, Text oder Unterricht." },
      { value: "agriculture", label: "Land- und Forstwirtschaft" },
    ]} />}
    {complete && <div className="flex flex-col gap-2" role="status">
      <p className="text-sm font-medium">{matches.length === 1 ? "Das passt zu dir" : "Das kommt infrage"}</p>
      <FormOptions forms={matches.slice(0, 6)} value={value} onChange={onChange} label="Passende Formen" />
      {matches.length > 1 && registered === "yes" && <p className="text-xs text-muted-foreground">Die genaue Form steht im Registerauszug oder am Ende des Firmennamens.</p>}
    </div>}
    <Button type="button" variant="link" className="self-start px-0" onClick={onClose}>Alle Formen zeigen</Button>
  </div>
}
