import { useQuery } from "@tanstack/react-query"
import { useId, useRef, useState, type FormEvent, type ReactNode } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { BookkeepingDrawer, BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  euroText,
  parseEuro,
  keyOf,
  saveAnnualInput,
  signAnnual,
  submitAnnual,
  type AnnualPackage,
  type AnnualQuestion,
  type AnnualYear,
  type AnswerValue,
  type BalanceYear,
  type CashYear,
} from "@/lib/annual-closing"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { parseNumber } from "@/lib/company-setup"
import { createDocument } from "@/lib/document-api"
import { documentFileIssue } from "@/lib/documents"
import { ebilanzQuery } from "@/lib/closing-queries"
import type { PositionOption } from "@/lib/ebilanz"
import { queryOptions } from "@/lib/resources"

export type AnnualForm =
  | { kind: "questions"; group: "shareholders" | "other" | "all" }
  | { kind: "deferrals" | "adjustments" | "account_positions" | "resolution" | "sign" }
  | { kind: "euer_lines" | "partner_amounts" | "asset_groups" }
  | { kind: "submit"; pack: AnnualPackage }

type FormProps<D = AnnualYear> = { data: D; opener: HTMLElement; onClosed: () => void; onSaved: (answer?: AnnualYear) => void }
const euros = (minor: number) => euroText(minor / 10_000)
const message = (cause: unknown) => (cause instanceof Error ? cause.message : "Das hat nicht geklappt. Lade neu und prüfe den Stand.")

/** Drawer with one form and one save button. The save function throws with a
 * text for the person; a string it returns names what is still wrong. */
function FormDrawer({ title, description, opener, onClosed, onSaved, dirty, save, saved, action = "Speichern", children }: Omit<FormProps, "data"> & {
  title: string
  description: string
  dirty: boolean
  save: () => Promise<string | AnnualYear | void>
  saved: string
  action?: string
  children: ReactNode
}) {
  const id = useId()
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || done) return
    setBusy(true)
    setError(null)
    try {
      const answer = await save()
      if (typeof answer === "string") setError(answer)
      else {
        toast.add({ title: saved, type: "success" })
        setDone(true)
        onSaved(answer ?? undefined)
      }
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  return <BookkeepingDrawer size="sm" title={title} description={description} opener={opener} onClosed={onClosed} busy={busy} dirty={dirty && !done} closed={done}
    footer={<Button type="submit" form={id} disabled={busy || done}>{busy && <Spinner data-icon="inline-start" aria-hidden />}{busy ? "Wird gespeichert …" : action}</Button>}>
    <form id={id} noValidate onSubmit={(event) => void submit(event)} className="flex min-w-0 flex-col gap-5">
      {error && <Alert variant="destructive"><AlertTitle>Nicht gespeichert</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
      {children}
    </form>
  </BookkeepingDrawer>
}

export function AnnualFormDrawer({ form, owner, ...props }: FormProps & { form: AnnualForm; owner: BookkeepingOwner }) {
  if (form.kind === "questions") return <QuestionsForm {...props} group={form.group} />
  if (form.kind === "sign" || form.kind === "submit") return <EvidenceForm {...props} owner={owner} pack={form.kind === "submit" ? form.pack : null} />
  const { data } = props
  if (data.kind === "cash") {
    if (form.kind === "partner_amounts") return <PartnersForm {...props} data={data} />
    if (form.kind === "asset_groups") return <AssetGroupsForm {...props} data={data} />
    return <EntriesForm {...props} data={data} />
  }
  if (form.kind === "deferrals") return <DeferralsForm {...props} data={data} />
  if (form.kind === "adjustments") return <AdjustmentsForm {...props} owner={owner} data={data} />
  if (form.kind === "account_positions") return <PositionsForm {...props} data={data} />
  return <ResolutionForm {...props} data={data} />
}

type Draft = Record<string, string | boolean>

function answerText(question: AnnualQuestion, value: AnswerValue | undefined): string | boolean {
  if (value === undefined) return ""
  return question.type === "amount" && typeof value === "number" ? euroText(value) : typeof value === "number" ? String(value).replace(".", ",") : value
}

function QuestionsForm({ data, group, ...props }: FormProps & { group: "shareholders" | "other" | "all" }) {
  const id = useId()
  const questions = data.questions.filter((q) => group === "all" || (q.group === "shareholders") === (group === "shareholders"))
  const [initial] = useState(() => {
    const draft: Draft = {}
    for (const q of questions) {
      draft[q.key] = answerText(q, data.answers[q.key])
      if (q.detail) draft[`${q.key}_detail`] = String(data.answers[`${q.key}_detail`] ?? "")
    }
    return draft
  })
  const [draft, setDraft] = useState(initial)
  const set = (key: string, value: string | boolean) => setDraft((current) => ({ ...current, [key]: value }))
  const changed = Object.keys(draft).filter((key) => draft[key] !== initial[key])

  async function save() {
    const answers: Record<string, AnswerValue | null> = {}
    for (const key of changed) {
      const value = draft[key]
      const question = questions.find((q) => q.key === key)
      if (value === "") answers[key] = null
      else if (typeof value === "string" && question?.type === "amount") {
        const amount = parseEuro(value)
        if (amount === null) return `${question.label}: Bitte einen Betrag wie 1.234,50 eintragen.`
        answers[key] = amount
      } else if (typeof value === "string" && question?.type === "number") {
        const number = parseNumber(value)
        if (number === null) return `${question.label}: Bitte eine Zahl eintragen.`
        answers[key] = number
      } else answers[key] = typeof value === "string" ? value.trim() : value
    }
    if (changed.length) return saveAnnualInput(keyOf(data), "answers", answers)
  }

  const groups = Object.entries(data.labels.question_groups).filter(([key]) => questions.some((q) => q.group === key))
  return <FormDrawer {...props} title={group === "shareholders" ? "Gesellschafter und Verträge" : "Fragen zum Jahr"} description="Angaben, die in keiner Buchung stehen."
    dirty={changed.length > 0} save={save} saved="Antworten gespeichert">
    <p className="text-sm text-muted-foreground">Du kannst einzeln antworten und später weitermachen.</p>
    {groups.map(([key, title]) => <fieldset key={key} className="flex min-w-0 flex-col gap-4">
      {groups.length > 1 && <legend className="mb-3 text-sm font-medium">{title}</legend>}
      <FieldGroup className="gap-5">
        {questions.filter((q) => q.group === key).map((q) => {
          const field = `${id}-${q.key}`
          const value = draft[q.key]
          const suggestion = data.suggestions[q.key]
          const proposed = suggestion === undefined ? null : answerText(q, suggestion)
          return <Field key={q.key}>
            <FieldLabel id={`${field}-label`} htmlFor={q.type === "yes_no" ? undefined : field}>{q.label}{q.optional && <span className="font-normal text-muted-foreground"> (freiwillig)</span>}</FieldLabel>
            {q.type === "yes_no" ? <ToggleGroup aria-labelledby={`${field}-label`} variant="outline" value={typeof value === "boolean" ? [String(value)] : []}
              onValueChange={(next) => set(q.key, next[0] === undefined ? "" : next[0] === "true")}>
              <ToggleGroupItem value="false" className="px-4">Nein</ToggleGroupItem>
              <ToggleGroupItem value="true" className="px-4">Ja</ToggleGroupItem>
            </ToggleGroup>
              : q.type === "choice" ? <BookkeepingSelect label={q.label} value={String(value)} options={[{ value: "", label: "Bitte wählen" }, ...(q.options ?? [])]} onChange={(next) => set(q.key, next)} />
                : q.key === "other_notes" || q.key === "activities" ? <Textarea id={field} rows={3} value={String(value)} onChange={(event) => set(q.key, event.target.value)} />
                  : <Input id={field} type={q.type === "date" ? "date" : "text"} inputMode={q.type === "amount" ? "decimal" : q.type === "number" ? "decimal" : undefined}
                    className={q.type === "text" ? undefined : "sm:max-w-48"} placeholder={q.type === "amount" ? "0,00" : undefined} value={String(value)} onChange={(event) => set(q.key, event.target.value)} />}
            {q.hint && <FieldDescription>{q.hint}</FieldDescription>}
            {proposed !== null && value === "" && <Button type="button" variant="outline" size="sm" className="h-auto min-h-8 w-fit max-w-full whitespace-normal text-left" onClick={() => set(q.key, proposed)}>{q.key === "tax_number" ? "Übernehmen" : "Aus dem Vorjahr"}: {String(proposed)}</Button>}
            {q.detail && value === true && <div className="flex flex-col gap-2">
              <FieldLabel htmlFor={`${field}-detail`}>{q.detail}</FieldLabel>
              <Textarea id={`${field}-detail`} rows={2} value={String(draft[`${q.key}_detail`])} onChange={(event) => set(`${q.key}_detail`, event.target.value)} />
            </div>}
          </Field>
        })}
      </FieldGroup>
    </fieldset>)}
  </FormDrawer>
}

/** Rows with a remove button and one button to add. An empty list is an answer. */
function RowList<T>({ rows, empty, add, onAdd, onRemove, children }: { rows: T[]; empty: string; add: string; onAdd: () => void; onRemove: (index: number) => void; children: (row: T, index: number) => ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-3">
    {rows.length === 0 && <p className="text-sm text-muted-foreground">{empty}</p>}
    {rows.map((row, index) => <div key={index} className="flex min-w-0 flex-col gap-4 rounded-xl border p-4">
      {children(row, index)}
      <Button type="button" variant="ghost" size="sm" className="w-fit" onClick={() => onRemove(index)}><Trash2Icon data-icon="inline-start" />Entfernen</Button>
    </div>)}
    <Button type="button" variant="outline" className="w-fit" onClick={onAdd}><PlusIcon data-icon="inline-start" />{add}</Button>
  </div>
}

function DeferralsForm({ data, ...props }: FormProps<BalanceYear>) {
  const id = useId()
  const [rows, setRows] = useState(() => (data.deferrals ?? []).map((d) => ({ ...d, amount: euros(d.amount) })))
  const [dirty, setDirty] = useState(false)
  const update = (next: typeof rows) => { setRows(next); setDirty(true) }
  const set = (index: number, change: Partial<(typeof rows)[number]>) => update(rows.map((row, i) => (i === index ? { ...row, ...change } : row)))
  async function save() {
    const items = rows.map((row) => ({ ...row, label: row.label.trim(), account: row.account.trim(), amount: parseEuro(row.amount) }))
    if (items.some((row) => row.amount === null)) return "Bitte jeden Betrag wie 120,00 eintragen."
    return saveAnnualInput(keyOf(data), "deferrals", { items })
  }
  return <FormDrawer {...props} title="Zahlungen für das nächste Jahr" description="Abgrenzung von Ausgaben und Einnahmen." dirty={dirty} save={save} saved="Abgrenzung gespeichert" action={rows.length ? "Speichern" : "Es gab keine"}>
    <p className="text-sm text-muted-foreground">Zum Beispiel ein Jahresabo, das ins nächste Jahr reicht. Trage nur den Teil ein, der zum nächsten Jahr gehört. Den Buchungsvorschlag findest du danach in der Liste.</p>
    <RowList rows={rows} empty="Noch nichts eingetragen." add="Zahlung hinzufügen" onAdd={() => update([...rows, { label: "", side: "prepaid", account: "", amount: "" }])} onRemove={(index) => update(rows.filter((_, i) => i !== index))}>
      {(row, index) => <>
        <Field><FieldLabel htmlFor={`${id}-${index}-label`}>Wofür?</FieldLabel><Input id={`${id}-${index}-label`} value={row.label} onChange={(event) => set(index, { label: event.target.value })} /></Field>
        <Field><FieldLabel id={`${id}-${index}-side`}>Art</FieldLabel><ToggleGroup aria-labelledby={`${id}-${index}-side`} variant="outline" value={[row.side]} onValueChange={(next) => { if (next[0] === "prepaid" || next[0] === "income") set(index, { side: next[0] }) }}>
          <ToggleGroupItem value="prepaid" className="px-3">Bezahlt</ToggleGroupItem><ToggleGroupItem value="income" className="px-3">Eingenommen</ToggleGroupItem></ToggleGroup></Field>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <Field><FieldLabel htmlFor={`${id}-${index}-account`}>{row.side === "prepaid" ? "Kostenkonto" : "Erlöskonto"}</FieldLabel><Input id={`${id}-${index}-account`} inputMode="numeric" placeholder={row.side === "prepaid" ? "6810" : "4400"} value={row.account} onChange={(event) => set(index, { account: event.target.value })} /></Field>
          <Field><FieldLabel htmlFor={`${id}-${index}-amount`}>Betrag netto in €</FieldLabel><Input id={`${id}-${index}-amount`} inputMode="decimal" placeholder="0,00" value={row.amount} onChange={(event) => set(index, { amount: event.target.value })} /></Field>
        </div>
      </>}
    </RowList>
  </FormDrawer>
}

function AdjustmentsForm({ data, owner, ...props }: FormProps<BalanceYear> & { owner: BookkeepingOwner }) {
  const id = useId()
  const [rows, setRows] = useState(() => (data.adjustments ?? []).map((a) => ({ label: a.label, amount: euros(a.amount), position: a.position ?? "", earlier: a.earlier ? euros(a.earlier) : "" })))
  const ebilanz = useQuery(queryOptions(ebilanzQuery(owner, keyOf(data), "annual")))
  const positions: PositionOption[] | null = ebilanz.data?.adjustment_positions ?? (ebilanz.isError ? [] : null)
  const [dirty, setDirty] = useState(false)
  const update = (next: typeof rows) => { setRows(next); setDirty(true) }
  const set = (index: number, change: Partial<(typeof rows)[number]>) => update(rows.map((row, i) => (i === index ? { ...row, ...change } : row)))
  async function save() {
    const items = rows.map((row) => ({ label: row.label.trim(), amount: parseEuro(row.amount), ...(row.position ? { position: row.position } : {}), earlier: parseEuro(row.earlier || "0") }))
    if (items.some((row) => row.amount === null || row.earlier === null)) return "Bitte jeden Betrag wie 500,00 eintragen."
    return saveAnnualInput(keyOf(data), "adjustments", { items })
  }
  return <FormDrawer {...props} title="Abweichungen zur Steuerbilanz" description="Unterschiede zwischen Handelsbilanz und Steuerbilanz." dirty={dirty} save={save} saved="Abweichungen gespeichert" action={rows.length ? "Speichern" : "Es gibt keine"}>
    <p className="text-sm text-muted-foreground">Meistens gibt es keine. Eine Abweichung ist zum Beispiel eine Rückstellung für drohende Verluste, die steuerlich nicht zählt. Ein Plus erhöht den steuerlichen Gewinn, ein Minus senkt ihn.</p>
    <RowList rows={rows} empty="Noch nichts eingetragen." add="Abweichung hinzufügen" onAdd={() => update([...rows, { label: "", amount: "", position: "", earlier: "" }])} onRemove={(index) => update(rows.filter((_, i) => i !== index))}>
      {(row, index) => <>
        <Field><FieldLabel htmlFor={`${id}-${index}-label`}>Was weicht ab?</FieldLabel><Input id={`${id}-${index}-label`} value={row.label} onChange={(event) => set(index, { label: event.target.value })} /></Field>
        <Field>
          <FieldLabel htmlFor={`${id}-${index}-position`}>Position der Bilanz</FieldLabel>
          <Combobox items={positions ?? []} value={positions?.find((p) => p.position === row.position) ?? null} disabled={!positions} onValueChange={(next) => set(index, { position: next?.position ?? "" })}
            itemToStringValue={(p) => p.position} itemToStringLabel={(p) => p.label} isItemEqualToValue={(a, b) => a.position === b.position}
            filter={(p, query) => p.label.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
            <ComboboxInput id={`${id}-${index}-position`} className="w-full min-w-0" placeholder={positions ? "Position suchen" : "Wird geladen"} showClear />
            <ComboboxContent><ComboboxEmpty>Keine Position gefunden.</ComboboxEmpty>
              <ComboboxList>{(p: PositionOption) => <ComboboxItem key={p.position} value={p}><span className="min-w-0 break-words">{p.label}</span></ComboboxItem>}</ComboboxList></ComboboxContent>
          </Combobox>
          <FieldDescription>Die E-Bilanz zeigt die Abweichung an dieser Stelle.</FieldDescription>
        </Field>
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <Field><FieldLabel htmlFor={`${id}-${index}-amount`}>Dieses Jahr in €</FieldLabel><Input id={`${id}-${index}-amount`} placeholder="0,00" value={row.amount} onChange={(event) => set(index, { amount: event.target.value })} /></Field>
          <Field><FieldLabel htmlFor={`${id}-${index}-earlier`}>Aus Vorjahren in €</FieldLabel><Input id={`${id}-${index}-earlier`} placeholder="0,00" value={row.earlier} onChange={(event) => set(index, { earlier: event.target.value })} /></Field>
        </div>
      </>}
    </RowList>
  </FormDrawer>
}

function PositionsForm({ data, ...props }: FormProps<BalanceYear>) {
  const [positions, setPositions] = useState(data.account_positions)
  const [dirty, setDirty] = useState(false)
  const [full, setFull] = useState<string[]>([])
  const save = async () => saveAnnualInput(keyOf(data), "account_positions", positions)
  return <FormDrawer {...props} title="Konten zuordnen" description="Platz in der E-Bilanz je Konto." dirty={dirty} save={save} saved="Zuordnung gespeichert">
    <p className="text-sm text-muted-foreground">Für diese Konten gibt es keinen festen Platz in der E-Bilanz. Wähle den, der zum Inhalt passt.</p>
    <FieldGroup className="gap-5">
      {data.position_options.map((account) => {
        const all = full.includes(account.number) || !account.suggestions.length
        const chosen = positions[account.number] ?? ""
        const shown = all ? account.options : [...account.suggestions, ...account.options.filter((o) => o.position === chosen && !account.suggestions.some((s) => s.position === chosen))]
        return <Field key={account.number}>
          <FieldLabel>{account.number} {account.name}</FieldLabel>
          <BookkeepingSelect label={`Platz in der E-Bilanz für Konto ${account.number}`} value={chosen} options={[{ value: "", label: "Bitte wählen" }, ...shown.map((o) => ({ value: o.position, label: o.label }))]}
            onChange={(next) => { setPositions(next ? { ...positions, [account.number]: next } : Object.fromEntries(Object.entries(positions).filter(([key]) => key !== account.number))); setDirty(true) }} />
          {!all && <Button type="button" variant="link" className="h-auto w-fit p-0" onClick={() => setFull([...full, account.number])}>Nichts passt? Ganze Liste zeigen ({account.options.length})</Button>}
        </Field>
      })}
    </FieldGroup>
  </FormDrawer>
}

function ResolutionForm({ data, ...props }: FormProps<BalanceYear>) {
  const id = useId()
  const ask = data.labels.resolution
  const [initial] = useState(() => ({
    prepared_on: data.resolution?.prepared_on ?? "",
    adopted_on: data.resolution?.adopted_on ?? "",
    place: data.resolution?.place ?? "",
    other_reserves: euros(data.resolution?.other_reserves ?? 0),
    distribution: euros(data.resolution?.distribution ?? 0),
  }))
  const [draft, setDraft] = useState(initial)
  const set = (change: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...change }))
  async function save() {
    const [other_reserves, distribution] = [parseEuro(draft.other_reserves), parseEuro(draft.distribution)]
    if (other_reserves === null || distribution === null) return "Bitte Beträge wie 1.234,50 eintragen."
    return saveAnnualInput(keyOf(data), "resolution", { prepared_on: draft.prepared_on || null, adopted_on: draft.adopted_on || null, place: draft.place.trim(), other_reserves: ask.other_reserves ? other_reserves : 0, distribution: ask.distribution ? distribution : 0 })
  }
  const field = (key: "prepared_on" | "adopted_on" | "place" | "other_reserves" | "distribution", label: string, type: "date" | "text", hint?: string) => <Field>
    <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
    <Input id={`${id}-${key}`} type={type} className={key === "place" ? undefined : "sm:max-w-48"} value={draft[key]} onChange={(event) => set({ [key]: event.target.value })} />
    {hint && <FieldDescription>{hint}</FieldDescription>}
  </Field>
  return <FormDrawer {...props} title={ask.adopted ? "Unterschrift und Beschluss" : "Unterschrift"} description={ask.distribution ? "Aufstellen, feststellen und Ergebnis verwenden." : ask.adopted ? "Aufstellen und feststellen." : "Abschluss aufstellen."} dirty={JSON.stringify(draft) !== JSON.stringify(initial)} save={save} saved={ask.adopted ? "Beschluss gespeichert" : "Datum gespeichert"}>
    <FieldGroup className="gap-5">
      {field("place", "Ort", "text")}
      {field("prepared_on", "Abschluss unterschrieben am", "date", ask.prepared_hint ?? undefined)}
      {ask.adopted && field("adopted_on", ask.adopted, "date", ask.adopted_hint)}
      {ask.distribution && field("distribution", "Ausschüttung in €", "text", "Nichts ausschütten: 0.")}
      {ask.other_reserves && field("other_reserves", "In andere Rücklagen in €", "text", `Der Rest wird ins nächste Jahr vorgetragen.${ask.legal_reserve ? " Die gesetzliche Rücklage ist schon abgezogen." : ""}`)}
    </FieldGroup>
  </FormDrawer>
}

/** What belongs to the profit without a payment: choose, enter, add the next. */
function EntriesForm({ data, ...props }: FormProps<CashYear>) {
  const id = useId()
  const [rows, setRows] = useState(() => (data.entries ?? []).map((e) => ({ key: e.key, amount: euros(e.amount) })))
  const [dirty, setDirty] = useState(false)
  const update = (next: typeof rows) => { setRows(next); setDirty(true) }
  const set = (index: number, change: Partial<(typeof rows)[number]>) => update(rows.map((row, i) => (i === index ? { ...row, ...change } : row)))
  async function save() {
    if (rows.some((row) => !row.key)) return "Bitte überall eine Angabe wählen."
    const items = rows.map((row) => ({ key: row.key, amount: parseEuro(row.amount) }))
    if (items.some((row) => row.amount === null)) return "Bitte jeden Betrag wie 120,00 eintragen."
    return saveAnnualInput(keyOf(data), "euer_lines", { items })
  }
  return <FormDrawer {...props} title="Angaben ohne Zahlung" description="Was zum Gewinn gehört, aber in keiner Zahlung steht." dirty={dirty} save={save} saved="Angaben gespeichert" action={rows.length ? "Speichern" : "Es gibt keine"}>
    <p className="text-sm text-muted-foreground">Zum Beispiel Kilometer mit dem eigenen Auto oder die Tagespauschale für die Arbeit zu Hause.</p>
    <RowList rows={rows} empty="Noch nichts eingetragen." add="Angabe hinzufügen" onAdd={() => update([...rows, { key: "", amount: "" }])} onRemove={(index) => update(rows.filter((_, i) => i !== index))}>
      {(row, index) => {
        const rule = data.entry_rules.find((r) => r.key === row.key)
        const free = data.entry_rules.filter((r) => r.key === row.key || !rows.some((other) => other.key === r.key))
        return <>
          <Field><FieldLabel>Angabe</FieldLabel><BookkeepingSelect label="Angabe" value={row.key} options={[{ value: "", label: "Bitte wählen" }, ...free.map((r) => ({ value: r.key, label: r.label }))]} onChange={(key) => set(index, { key })} />
            {rule?.hint && <FieldDescription>{rule.hint}</FieldDescription>}</Field>
          <Field><FieldLabel htmlFor={`${id}-${index}-amount`}>Betrag im Jahr in €</FieldLabel><Input id={`${id}-${index}-amount`} inputMode={rule?.signed ? undefined : "decimal"} className="sm:max-w-48" placeholder="0,00" value={row.amount} onChange={(event) => set(index, { amount: event.target.value })} /></Field>
        </>
      }}
    </RowList>
  </FormDrawer>
}

function PartnersForm({ data, ...props }: FormProps<CashYear>) {
  const id = useId()
  const [initial] = useState(() => data.partners.map((p) => {
    const saved = data.partner_amounts?.find((a) => a.partner_id === p.partner_id)
    return { partner_id: p.partner_id, name: p.name, prior: euros(saved?.prior ?? 0), special: euros(saved?.special ?? 0), share: saved?.share == null ? "" : euros(saved.share) }
  }))
  const [rows, setRows] = useState(initial)
  const set = (index: number, change: Partial<(typeof rows)[number]>) => setRows(rows.map((row, i) => (i === index ? { ...row, ...change } : row)))
  async function save() {
    const items = rows.map((row) => ({ partner_id: row.partner_id, prior: parseEuro(row.prior), special: parseEuro(row.special), share: row.share.trim() ? parseEuro(row.share) : null }))
    if (items.some((item, i) => item.prior === null || item.special === null || (rows[i].share.trim() && item.share === null))) return "Bitte Beträge wie 1.234,50 eintragen."
    return saveAnnualInput(keyOf(data), "partner_amounts", { items })
  }
  const field = (index: number, key: "prior" | "special" | "share", label: string, hint: string) => <Field>
    <FieldLabel htmlFor={`${id}-${index}-${key}`}>{label}</FieldLabel>
    <Input id={`${id}-${index}-${key}`} className="sm:max-w-48" value={rows[index][key]} onChange={(event) => set(index, { [key]: event.target.value })} />
    <FieldDescription>{hint}</FieldDescription>
  </Field>
  return <FormDrawer {...props} title="Gewinn verteilen" description="Beträge je Beteiligtem." dirty={JSON.stringify(rows) !== JSON.stringify(initial)} save={save} saved="Verteilung gespeichert">
    <p className="text-sm text-muted-foreground">Ohne Einträge wird der Gewinn nach den Anteilen in den Firmendaten verteilt.</p>
    {rows.map((row, index) => <fieldset key={row.partner_id} className="min-w-0"><legend className="mb-3 text-sm font-medium">{row.name}</legend>
      <FieldGroup className="gap-5">
        {field(index, "prior", "Vorab vom Gewinn in €", "Zum Beispiel eine vereinbarte Vergütung für die Arbeit.")}
        {field(index, "special", "Eigene Einnahmen minus eigene Kosten in €", "Zum Beispiel Miete für ein Büro, das ihm oder ihr allein gehört, oder selbst bezahlte Fahrten.")}
        {field(index, "share", "Fester Anteil am Rest in €", "Nur wenn sich die Verteilung im Jahr geändert hat. Sonst leer lassen.")}
      </FieldGroup></fieldset>)}
  </FormDrawer>
}

function AssetGroupsForm({ data, ...props }: FormProps<CashYear>) {
  const [groups, setGroups] = useState(data.asset_groups)
  const [dirty, setDirty] = useState(false)
  const accounts = data.asset_schedule.rows.filter((row) => row.account in data.asset_groups || data.register.open.some((o) => o.account === row.account))
  const save = async () => saveAnnualInput(keyOf(data), "account_positions", groups)
  return <FormDrawer {...props} title="Anlagen zuordnen" description="Gruppe im Anlageverzeichnis je Konto." dirty={dirty} save={save} saved="Zuordnung gespeichert">
    <FieldGroup className="gap-5">
      {accounts.map((row) => <Field key={row.account}>
        <FieldLabel>{row.account} {row.name}</FieldLabel>
        <BookkeepingSelect label={`Gruppe für Konto ${row.account}`} value={groups[row.account] ?? ""} options={[{ value: "", label: "Bitte wählen" }, ...Object.entries(data.asset_group_options).map(([value, label]) => ({ value, label }))]}
          onChange={(next) => { setGroups(next ? { ...groups, [row.account]: next } : Object.fromEntries(Object.entries(groups).filter(([key]) => key !== row.account))); setDirty(true) }} />
      </Field>)}
    </FieldGroup>
  </FormDrawer>
}

/** Uploads the evidence and records the signature or the submission. */
function EvidenceForm({ data, pack, owner, ...props }: FormProps & { owner: BookkeepingOwner; pack: AnnualPackage | null }) {
  const id = useId()
  const [file, setFile] = useState<File | null>(null)
  const [date, setDate] = useState(pack || data.kind === "cash" ? "" : (data.resolution?.prepared_on ?? ""))
  const signed = data.signature?.label ?? "Jahresabschluss"
  const [reference, setReference] = useState("")
  // A second try after a failed second step must not upload the file again.
  const uploaded = useRef<{ file: File; date: string; id: string } | null>(null)
  // An E-Bilanz that already arrived belongs to the version it was sent with.
  const report = pack?.key === "ebilanz" ? "annual" : pack?.key === "opening_ebilanz" ? "opening" : null
  const { data: ebilanz } = useQuery({ ...queryOptions(ebilanzQuery(owner, keyOf(data), report ?? "annual")), enabled: !!report })
  const open = ebilanz?.transmissions.find((t) => !t.test && !t.recorded && t.report === report && (t.state === "accepted" || t.state === "unclear"))
  const sent = open ? { id: open.closing_id, version: open.closing_version } : null
  async function save() {
    const closing = pack && sent ? sent : data.closing
    if (!closing) return "Halte zuerst einen Stand fest."
    if (!file) return "Bitte eine Datei auswählen."
    const issue = documentFileIssue(file)
    if (issue) return issue
    if (!date) return pack ? "Bitte den Tag der Einreichung eintragen." : "Bitte das Datum der Unterschrift eintragen."
    const info = pack ? `${pack.title} ${data.year}: Nachweis der Einreichung` : `${signed} ${data.year}, unterschrieben`
    if (uploaded.current?.file !== file || uploaded.current.date !== date)
      uploaded.current = { file, date, id: (await createDocument(file, date, info, owner, AbortSignal.timeout(90_000))).id }
    const document = uploaded.current.id
    if (pack) return submitAnnual(closing.id, { package: pack.key, submitted_on: date, document_id: document, ...(reference.trim() ? { reference: reference.trim() } : {}) })
    else await signAnnual(closing.id, document, `${signed} ${data.year}`, signed)
  }
  return <FormDrawer {...props} title={pack ? `${pack.title}: Einreichung festhalten` : `${signed} ablegen`} description="Nachweis hochladen."
    dirty={!!file || !!reference} save={save} saved={pack ? `${pack.title} festgehalten` : `${signed} abgelegt`} action={pack ? "Einreichung festhalten" : "Ablegen"}>
    <p className="text-sm text-muted-foreground">{pack ? "Danach sind die eingereichten Dateien eingefroren. Eine Korrektur wird eine neue Version." : "Danach kannst du die Unterlagen einreichen."}</p>
    {pack && sent && sent.id !== data.closing?.id && <p className="text-sm">Das gilt für Version {sent.version}. Sie ist schon gesendet.</p>}
    <FieldGroup className="gap-5">
      <Field>
        <FieldLabel htmlFor={`${id}-file`}>{pack ? "Übertragungsprotokoll oder Bestätigung" : `${signed} mit Unterschrift`}</FieldLabel>
        <Input id={`${id}-file`} type="file" accept=".pdf,.png,.jpg,.jpeg,.xml,.txt,.zip" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      </Field>
      <Field><FieldLabel htmlFor={`${id}-date`}>{pack ? "Eingereicht am" : "Unterschrieben am"}</FieldLabel><Input id={`${id}-date`} type="date" className="sm:max-w-48" value={date} onChange={(event) => setDate(event.target.value)} /></Field>
      {pack && <Field><FieldLabel htmlFor={`${id}-reference`}>Ticket oder Auftragsnummer <span className="font-normal text-muted-foreground">(freiwillig)</span></FieldLabel><Input id={`${id}-reference`} maxLength={200} value={reference} onChange={(event) => setReference(event.target.value)} /></Field>}
    </FieldGroup>
  </FormDrawer>
}
