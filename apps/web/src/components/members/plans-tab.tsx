import { useState } from "react"
import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { BookkeepingDrawer, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { CheckField, DownloadLink, INPUT_LOST, ReasonDrawer, SaveButton, SelectField, TextField, useDirty, useWrite, WriteError } from "@/components/nonprofit/parts"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { parseNumber } from "@/lib/company-setup"
import { formatAmount, formatDate } from "@/lib/format"
import { euroInput, parseEuro, type DistributionKey, type Plan, type PlanKind, type PlanProposal, type PlanSummary } from "@/lib/nonprofit"

const kindLabel = { budget: "Wirtschaftsplan", statement: "Jahresabrechnung" } as const
const statusLabel = { draft: "Entwurf", resolved: "Beschlossen", void: "Aufgehoben" } as const
const distribution: { value: DistributionKey; label: string }[] = [
  { value: "shares", label: "Miteigentumsanteile" }, { value: "units", label: "Einheiten" }, { value: "usage", label: "Verbrauch oder eigene Werte" },
]
const sourceLabel = { books: "Aus den Buchungen des Jahres übernommen.", budget: "Aus dem letzten Plan übernommen.", statement: "Aus der letzten Abrechnung übernommen.", previous_books: "Aus den Buchungen des Vorjahres übernommen." } as const
type Editing = { opener: HTMLElement; kind: PlanKind; year: number; plan?: Plan }
export function PlansTab({ owner, canWrite, today }: { owner: BookkeepingOwner; canWrite: boolean; today: string }) {
  const year = Number(today.slice(0, 4))
  const [revision, setRevision] = useState(0)
  const [starting, setStarting] = useState<{ opener: HTMLElement; kind: PlanKind } | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [open, setOpen] = useState<{ opener: HTMLElement; id: string } | null>(null)
  const resource = useBookkeepingResource<{ data: PlanSummary[] }>(owner, "/v1/community-plans", revision)
  const add = canWrite ? <div className="flex flex-wrap gap-2">
    <Button variant="outline" onClick={(event) => setStarting({ opener: event.currentTarget, kind: "statement" })}><PlusIcon data-icon="inline-start" />Jahresabrechnung</Button>
    <Button onClick={(event) => setStarting({ opener: event.currentTarget, kind: "budget" })}><PlusIcon data-icon="inline-start" />Wirtschaftsplan</Button>
  </div> : null
  return <>
    <ResourceState loading={resource.loading} error={resource.error} empty={!!resource.data && resource.data.data.length === 0} onRetry={() => setRevision((value) => value + 1)}
      emptyTitle="Noch kein Wirtschaftsplan" emptyDescription="Aus dem Plan ergeben sich die Hausgeld-Vorschüsse je Eigentümer." emptyAction={add}>
      {resource.data && <div className="flex min-w-0 flex-col gap-4">
        <div className="flex justify-end">{add}</div>
        <div className="min-w-0 overflow-hidden rounded-xl border bg-background"><Table aria-label="Pläne und Abrechnungen">
          <TableHeader><TableRow><TableHead className="pl-4">Plan</TableHead><TableHead className="text-right">Kosten</TableHead><TableHead className="hidden pr-4 text-right sm:table-cell">Rücklage</TableHead></TableRow></TableHeader>
          <TableBody>{resource.data.data.map((plan) => <TableRow key={plan.id}>
            <TableCell className="w-full max-w-0 pl-4 whitespace-normal"><Button variant="link" className="h-auto max-w-full justify-start px-0 text-left whitespace-normal text-foreground" onClick={(event) => setOpen({ opener: event.currentTarget, id: plan.id })}>{kindLabel[plan.kind]} {plan.year}</Button>
              <span className="block text-xs text-muted-foreground">Fassung {plan.version}{plan.resolved_on ? `, beschlossen ${formatDate(plan.resolved_on)}` : ""}</span>
              <Badge className="mt-1" variant={plan.status === "resolved" ? "secondary" : plan.status === "void" ? "destructive" : "outline"}>{statusLabel[plan.status]}</Badge></TableCell>
            <TableCell className="text-right tabular-nums">{formatAmount(plan.cost_total)}</TableCell>
            <TableCell className="hidden pr-4 text-right tabular-nums sm:table-cell">{formatAmount(plan.reserve_amount)}</TableCell>
          </TableRow>)}</TableBody>
        </Table></div>
      </div>}
    </ResourceState>
    {starting && <StartDrawer {...starting} year={starting.kind === "budget" ? year + 1 : year - 1} onStart={(chosen) => { setEditing({ ...starting, year: chosen }); setStarting(null) }} onClosed={() => setStarting(null)} />}
    {editing && <PlanEditor owner={owner} {...editing} onClosed={() => setEditing(null)} />}
    {open && <PlanDrawer owner={owner} canWrite={canWrite} today={today} {...open} onClosed={() => setOpen(null)} onEdit={(plan) => { setEditing({ opener: open.opener, kind: plan.kind, year: plan.year, plan }); setOpen(null) }} />}
  </>
}
function StartDrawer({ kind, year, opener, onStart, onClosed }: { kind: PlanKind; year: number; opener: HTMLElement; onStart: (year: number) => void; onClosed: () => void }) {
  const [chosen, setChosen] = useState(String(year))
  return <BookkeepingDrawer title={kindLabel[kind]} description="Jahr wählen" opener={opener} onClosed={onClosed} size="sm" footer={<Button onClick={() => onStart(Number(chosen))}>Weiter</Button>}>
    <SelectField label="Jahr" value={chosen} options={[year + 1, year, year - 1, year - 2].map((item) => ({ value: String(item), label: String(item) }))} onChange={setChosen} />
  </BookkeepingDrawer>
}
type Position = { id: string; cost: string; amount: string; key: DistributionKey; values: Record<string, string>; fromReserve: boolean; tax: string; rate: string }
type Asset = { id: string; label: string; amount: string }
/** Loads the starting values first; the form itself never reloads while typing. */
function PlanEditor(props: Editing & { owner: BookkeepingOwner; onClosed: () => void }) {
  const { owner, kind, year, plan, opener, onClosed } = props
  const [revision, setRevision] = useState(0)
  const [start, setStart] = useState<PlanProposal | null>(null)
  const proposal = useBookkeepingResource<PlanProposal>(owner, start ? null : `/v1/community-plans/proposal?kind=${kind}&year=${year}`, revision)
  if (!start && proposal.data) setStart(proposal.data)
  if (!start) return <BookkeepingDrawer title={`${kindLabel[kind]} ${year}`} description={kindLabel[kind]} opener={opener} onClosed={onClosed}>
    <ResourceState loading={proposal.loading} error={proposal.error} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="" emptyDescription="">{null}</ResourceState>
  </BookkeepingDrawer>
  return <PlanForm {...props} start={start} plan={plan} />
}
function PlanForm({ owner, kind, year, plan, start, opener, onClosed }: Editing & { owner: BookkeepingOwner; start: PlanProposal; onClosed: () => void }) {
  const from = plan ?? start
  const units = start.units
  const withVat = units.some((unit) => unit.vat_option)
  const [positions, setPositions] = useState<Position[]>(() => from.positions.map((item) => ({ id: crypto.randomUUID(), cost: item.cost_type, amount: euroInput(item.amount), key: item.distribution_key, values: Object.fromEntries(Object.entries(item.values ?? {}).map(([key, value]) => [key, String(value).replace(".", ",")])), fromReserve: item.from_reserve ?? false, tax: euroInput(item.input_tax), rate: String(item.tax_rate ?? 19) })))
  const [reserve, setReserve] = useState(euroInput(from.reserve_amount))
  const [opening, setOpening] = useState(euroInput(from.reserve_opening))
  const [assets, setAssets] = useState<Asset[]>(() => from.other_assets.map((item) => ({ id: crypto.randomUUID(), label: item.label, amount: euroInput(item.amount) })))
  const [note, setNote] = useState(plan?.note ?? "")
  const [closed, setClosed] = useState(false)
  const { busy, error, write } = useWrite(owner)
  const dirty = useDirty([positions, reserve, opening, assets, note])
  const statement = kind === "statement"
  const change = (id: string, patch: Partial<Position>) => setPositions(positions.map((item) => item.id === id ? { ...item, ...patch } : item))
  const ready = positions.every((item) => item.cost.trim() && parseEuro(item.amount) !== null && (!withVat || !item.tax || parseEuro(item.tax) !== null) && (item.key !== "usage" || item.fromReserve || units.every((unit) => !item.values[unit.key] || parseNumber(item.values[unit.key]) !== null)))
    && (parseEuro(reserve || "0") ?? -1) >= 0 && parseEuro(opening || "0") !== null && assets.every((item) => item.label.trim() && (!item.amount || parseEuro(item.amount) !== null))
  const total = positions.reduce((sum, item) => sum + (item.fromReserve ? 0 : parseEuro(item.amount) ?? 0), 0)
  async function save() {
    const body = {
      positions: positions.map((item) => ({ cost_type: item.cost.trim(), amount: parseEuro(item.amount), distribution_key: item.key,
        ...(item.key === "usage" ? { values: Object.fromEntries(units.map((unit) => [unit.key, parseNumber(item.values[unit.key] ?? "") ?? 0])) } : {}), ...(statement && item.fromReserve ? { from_reserve: true } : {}),
        ...(withVat && !item.fromReserve ? { input_tax: parseEuro(item.tax || "0"), tax_rate: Number(item.rate) } : {}) })),
      reserve_amount: parseEuro(reserve || "0"), note: note.trim(),
      ...(statement ? { reserve_opening: parseEuro(opening || "0"), other_assets: assets.map((item) => ({ label: item.label.trim(), amount: parseEuro(item.amount) })) } : {}),
    }
    if (await write(plan ? "PUT" : "POST", plan ? `/v1/community-plans/${plan.id}` : "/v1/community-plans", plan ? body : { ...body, kind, year }, { title: "Entwurf gespeichert" })) setClosed(true)
  }
  return <BookkeepingDrawer title={`${kindLabel[kind]} ${year}`} description={kindLabel[kind]} opener={opener} onClosed={onClosed} busy={busy} dirty={dirty} discardText={INPUT_LOST} closed={closed}
    footer={<SaveButton busy={busy} disabled={!ready} onClick={() => void save()}>Entwurf speichern</SaveButton>}>
    <WriteError error={error} />
    {!plan && positions.length > 0 && <p className="text-sm text-muted-foreground">{sourceLabel[start.source]}</p>}
    {units.length === 0 && <Alert role="note"><TriangleAlertIcon /><AlertDescription>Lege zuerst die Eigentümer mit ihren Anteilen an.</AlertDescription></Alert>}
    {statement && !start.budget_resolved && <Alert role="note"><TriangleAlertIcon /><AlertDescription>Für {year} gibt es keinen beschlossenen Wirtschaftsplan. Der Nachschuss ist dann der volle Kostenanteil.</AlertDescription></Alert>}
    <FieldSet>
      <FieldLegend variant="label">Kosten</FieldLegend>
      {positions.map((item) => <div key={item.id} className="flex flex-col gap-3 rounded-lg border p-3">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
          <TextField label="Kostenart" value={item.cost} onChange={(cost) => change(item.id, { cost })} />
          <TextField label="Betrag in Euro" inputMode="decimal" value={item.amount} invalid={!!item.amount && parseEuro(item.amount) === null} onChange={(amount) => change(item.id, { amount })} />
        </div>
        {!item.fromReserve && <SelectField label="Verteilt nach" value={item.key} options={distribution} onChange={(key) => change(item.id, { key: key as DistributionKey })} />}
        {withVat && !item.fromReserve && <div className="grid grid-cols-2 items-start gap-3">
          <TextField label="Davon Umsatzsteuer" inputMode="decimal" value={item.tax} invalid={!!item.tax && parseEuro(item.tax) === null} onChange={(tax) => change(item.id, { tax })} hint="Laut Rechnungen, leer: keine" />
          <SelectField label="Steuersatz im Hausgeld" value={item.rate} options={[{ value: "19", label: "19 %" }, { value: "7", label: "7 %" }]} onChange={(rate) => change(item.id, { rate })} />
        </div>}
        {item.key === "usage" && !item.fromReserve && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{units.map((unit) => <TextField key={unit.key} label={unit.unit_label || unit.name} inputMode="decimal" value={item.values[unit.key] ?? ""} invalid={!!item.values[unit.key] && parseNumber(item.values[unit.key]) === null} onChange={(value) => change(item.id, { values: { ...item.values, [unit.key]: value } })} />)}</div>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {statement ? <div><CheckField label="Aus der Erhaltungsrücklage bezahlt" checked={item.fromReserve} onChange={(fromReserve) => change(item.id, { fromReserve })} /></div> : <span />}
          <Button size="sm" variant="ghost" onClick={() => setPositions(positions.filter((other) => other.id !== item.id))}><XIcon data-icon="inline-start" />Entfernen</Button>
        </div>
      </div>)}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="outline" onClick={() => setPositions([...positions, { id: crypto.randomUUID(), cost: "", amount: "", key: "shares", values: {}, fromReserve: false, tax: "", rate: "19" }])}><PlusIcon data-icon="inline-start" />Kostenart</Button>
        <span className="text-sm font-medium tabular-nums">Verteilt: {formatAmount(total)}</span>
      </div>
    </FieldSet>
    <FieldGroup>
      <TextField label="Beitrag zur Erhaltungsrücklage in Euro" inputMode="decimal" value={reserve} invalid={!!reserve && parseEuro(reserve) === null} onChange={setReserve} hint="Für alle Eigentümer zusammen, im Jahr" />
      {statement && <>
        <TextField label={`Erhaltungsrücklage am 01.01.${year} in Euro`} inputMode="decimal" value={opening} invalid={!!opening && parseEuro(opening) === null} onChange={setOpening} />
        <FieldSet>
          <FieldLegend variant="label">Weiteres Vermögen</FieldLegend>
          {assets.map((item) => <div key={item.id} className="grid grid-cols-[minmax(0,1fr)_7rem_auto] items-end gap-2">
            <TextField label="Was" value={item.label} onChange={(label) => setAssets(assets.map((other) => other.id === item.id ? { ...other, label } : other))} />
            <TextField label="Wert" inputMode="decimal" value={item.amount} invalid={!!item.amount && parseEuro(item.amount) === null} onChange={(amount) => setAssets(assets.map((other) => other.id === item.id ? { ...other, amount } : other))} />
            <Button size="icon" variant="ghost" aria-label="Entfernen" onClick={() => setAssets(assets.filter((other) => other.id !== item.id))}><XIcon /></Button>
          </div>)}
          <Button variant="outline" className="w-fit" onClick={() => setAssets([...assets, { id: crypto.randomUUID(), label: "", amount: "" }])}><PlusIcon data-icon="inline-start" />Gegenstand</Button>
        </FieldSet>
      </>}
      <TextField label="Notiz" value={note} onChange={setNote} multiline />
    </FieldGroup>
  </BookkeepingDrawer>
}
function PlanDrawer({ owner, canWrite, today, id, opener, onClosed, onEdit }: { owner: BookkeepingOwner; canWrite: boolean; today: string; id: string; opener: HTMLElement; onClosed: () => void; onEdit: (plan: Plan) => void }) {
  const [revision, setRevision] = useState(0)
  const [resolvedOn, setResolvedOn] = useState(today)
  const [voiding, setVoiding] = useState<HTMLElement | null>(null)
  const [closed, setClosed] = useState(false)
  const resource = useBookkeepingResource<Plan>(owner, `/v1/community-plans/${id}`, revision)
  const { busy, error, write } = useWrite(owner)
  const plan = resource.data
  const statement = plan?.kind === "statement"
  const sum = (pick: (item: Plan["allocations"][number]) => number | null) => plan?.allocations.reduce((total, item) => total + Math.round((pick(item) ?? 0) * 100), 0) ?? 0
  const path = `/v1/community-plans/${id}`
  return <>
    <BookkeepingDrawer title={plan ? `${kindLabel[plan.kind]} ${plan.year}` : "Plan"} description="Kosten und Anteile je Eigentümer" opener={opener} onClosed={onClosed} busy={busy} closed={closed}
      footer={canWrite && plan && <>
        {plan.status === "draft" && <><Button variant="ghost" disabled={busy} onClick={() => void write("DELETE", path, undefined, { title: "Entwurf gelöscht" }).then((done) => { if (done) setClosed(true) })}>Löschen</Button>
          <Button variant="outline" disabled={busy} onClick={() => onEdit(plan)}>Bearbeiten</Button></>}
        {plan.status === "resolved" && <Button variant="ghost" onClick={(event) => setVoiding(event.currentTarget)}>Aufheben</Button>}
      </>}>
      <WriteError error={error} />
      <ResourceState loading={resource.loading} error={resource.error} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="" emptyDescription="">
        {plan && <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Badge variant={plan.status === "resolved" ? "secondary" : "outline"}>{statusLabel[plan.status]}{plan.resolved_on ? ` am ${formatDate(plan.resolved_on)}` : ""}</Badge>
            {plan.allocations.length > 0 && <div className="flex flex-wrap gap-2"><DownloadLink href={`${path}?format=csv`}>CSV</DownloadLink><DownloadLink href={`${path}?format=pdf`}>PDF</DownloadLink></div>}
          </div>
          {plan.issues.map((issue) => <Alert key={issue.code} role="note"><TriangleAlertIcon /><AlertDescription>{issue.message}</AlertDescription></Alert>)}
          {canWrite && plan.status === "draft" && plan.issues.length === 0 && <section className="flex flex-wrap items-end gap-3 rounded-lg border p-4" aria-label="Beschluss">
            <div className="w-44"><TextField label="Beschlossen am" type="date" value={resolvedOn} onChange={setResolvedOn} /></div>
            <SaveButton busy={busy} disabled={!resolvedOn} onClick={() => void write("POST", `${path}/resolve`, { resolved_on: resolvedOn }, { title: "Beschluss eingetragen" })}>Beschluss eintragen</SaveButton>
          </section>}
          <section className="flex min-w-0 flex-col gap-2"><h3 className="font-medium">Kosten</h3><div className="overflow-hidden rounded-lg border"><Table aria-label="Kosten">
            <TableBody>{plan.positions.map((item, index) => <TableRow key={`${item.cost_type}:${index}`}><TableCell className="w-full max-w-0 whitespace-normal break-words">{item.cost_type}<span className="block text-xs text-muted-foreground">{item.from_reserve ? "Aus der Erhaltungsrücklage" : distribution.find((key) => key.value === item.distribution_key)?.label}</span></TableCell><TableCell className="text-right tabular-nums">{formatAmount(item.amount)}</TableCell></TableRow>)}
              {plan.reserve_amount > 0 && <TableRow><TableCell>Erhaltungsrücklage</TableCell><TableCell className="text-right tabular-nums">{formatAmount(plan.reserve_amount)}</TableCell></TableRow>}</TableBody>
            <TableFooter><TableRow><TableCell>Verteilt</TableCell><TableCell className="text-right tabular-nums">{formatAmount(plan.cost_total + plan.reserve_amount)}</TableCell></TableRow></TableFooter>
          </Table></div></section>
          {plan.allocations.length > 0 && <section className="flex min-w-0 flex-col gap-2"><h3 className="font-medium">Je Eigentümer</h3><div className="overflow-hidden rounded-lg border"><Table aria-label="Anteile je Eigentümer">
            <TableHeader><TableRow><TableHead>Eigentümer</TableHead><TableHead className="hidden text-right sm:table-cell">Kosten</TableHead>{statement && <TableHead className="hidden text-right sm:table-cell">Vorschuss</TableHead>}{!statement && <TableHead className="hidden text-right sm:table-cell">Rücklage</TableHead>}<TableHead className="text-right">{statement ? "Nachschuss" : "Im Monat"}</TableHead></TableRow></TableHeader>
            <TableBody>{plan.allocations.map((item) => <TableRow key={item.key}>
              <TableCell className="w-full max-w-0 whitespace-normal break-words">{item.name}<span className="block text-xs text-muted-foreground">{item.unit_label}{statement && item.arrears ? `${item.unit_label ? " · " : ""}${item.arrears > 0 ? "Rückstand" : "Zu viel gezahlt"} ${formatAmount(Math.abs(item.arrears))}` : ""}</span>
                {item.vat?.map((vat) => <span key={vat.rate} className="block text-xs text-muted-foreground">inkl. {formatAmount(vat.tax)} Umsatzsteuer ({vat.rate} %)</span>)}
                <a className="text-xs underline-offset-4 hover:underline" href={`${path}?format=pdf&unit=${encodeURIComponent(item.key)}`} download>Einzelblatt (PDF)</a></TableCell>
              <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatAmount(item.cost_total)}</TableCell>
              <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatAmount(statement ? item.advance_due ?? 0 : item.reserve)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatAmount(statement ? item.adjustment ?? 0 : item.total / 12)}{!statement && <span className="block text-xs text-muted-foreground">{formatAmount(item.total)} im Jahr</span>}</TableCell>
            </TableRow>)}</TableBody>
            <TableFooter><TableRow><TableCell>Summe</TableCell><TableCell className="hidden text-right tabular-nums sm:table-cell">{formatAmount(sum((item) => item.cost_total) / 100)}</TableCell><TableCell className="hidden text-right tabular-nums sm:table-cell">{formatAmount(sum((item) => statement ? item.advance_due : item.reserve) / 100)}</TableCell><TableCell className="text-right tabular-nums">{formatAmount(statement ? sum((item) => item.adjustment) / 100 : sum((item) => item.total) / 1200)}</TableCell></TableRow></TableFooter>
          </Table></div></section>}
          {plan.vat && plan.vat.input_tax > 0 && <section className="flex min-w-0 flex-col gap-2"><h3 className="font-medium">Umsatzsteuer, die ihr zurückbekommt</h3><div className="overflow-hidden rounded-lg border"><Table aria-label="Abziehbare Vorsteuer">
            <TableBody>{plan.vat.positions.filter((item) => item.input_tax).map((item, index) => <TableRow key={index}><TableCell className="w-full max-w-0 whitespace-normal break-words">{item.cost_type}<span className="block text-xs text-muted-foreground">{(item.deductible_percent ?? 0).toLocaleString("de-DE")} % von {formatAmount(item.input_tax)}</span></TableCell><TableCell className="text-right tabular-nums">{formatAmount(item.deductible)}</TableCell></TableRow>)}</TableBody>
            <TableFooter><TableRow><TableCell>Summe</TableCell><TableCell className="text-right tabular-nums">{formatAmount(plan.vat.deductible)}</TableCell></TableRow></TableFooter>
          </Table></div><p className="text-xs text-muted-foreground">Trag bei der Buchung der Rechnung diesen Prozentsatz als Vorsteuerabzug ein.</p></section>}
          {plan.assets && <section className="flex min-w-0 flex-col gap-2"><h3 className="font-medium">Vermögen am {formatDate(plan.assets.as_of)}</h3><div className="overflow-hidden rounded-lg border"><Table aria-label="Vermögensbericht"><TableBody>
            {[
              { label: "Erhaltungsrücklage am Jahresanfang", amount: plan.assets.reserve_opening }, { label: "Zugeführt", amount: plan.assets.reserve_added }, { label: "Entnommen", amount: 0 - plan.assets.reserve_used },
              { label: "Erhaltungsrücklage am Jahresende", amount: plan.assets.reserve_closing, strong: true },
              ...plan.assets.money, ...plan.assets.receivables, ...plan.assets.liabilities.map((item) => ({ ...item, amount: -item.amount })), ...plan.other_assets,
            ].map((item, index) => <TableRow key={index} className={"strong" in item ? "font-medium" : undefined}><TableCell className="w-full max-w-0 whitespace-normal break-words">{item.label}</TableCell><TableCell className="text-right tabular-nums">{item.amount === null ? "ohne Wert" : formatAmount(item.amount)}</TableCell></TableRow>)}
          </TableBody></Table></div></section>}
          {plan.note && <p className="text-sm whitespace-pre-wrap break-words text-muted-foreground">{plan.note}</p>}
        </>}
      </ResourceState>
    </BookkeepingDrawer>
    {voiding && plan && <ReasonDrawer owner={owner} title="Beschluss aufheben" text={`${kindLabel[plan.kind]} ${plan.year}, Fassung ${plan.version} gilt danach nicht mehr.`} action="Aufheben" path={`${path}/void`} opener={voiding} onClosed={() => setVoiding(null)} onDone={() => setClosed(true)} />}
  </>
}
