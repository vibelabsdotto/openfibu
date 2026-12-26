import { useState } from "react"
import { PlusIcon, TriangleAlertIcon } from "lucide-react"
import { BookkeepingDrawer, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { CheckField, ReasonDrawer, SaveButton, SelectField, TextField, useWrite, WriteError } from "@/components/nonprofit/parts"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { FieldGroup } from "@/components/ui/field"
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BankTransactionList } from "@/lib/bank-transactions"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatAmount, formatDate, formatMinor } from "@/lib/format"
import { euroInput, parseEuro, type FeePreview, type FeeRun, type FeeRunDetail, type FeeRuns, type PlanSummary } from "@/lib/nonprofit"

const statusLabel = { draft: "Entwurf", posted: "Fällig gestellt", reversed: "Zurückgenommen" } as const
export function FeesTab({ owner, canWrite, today }: { owner: BookkeepingOwner; canWrite: boolean; today: string }) {
  const [revision, setRevision] = useState(0)
  const [creating, setCreating] = useState<HTMLElement | null>(null)
  const [open, setOpen] = useState<{ opener: HTMLElement; id: string } | null>(null)
  const resource = useBookkeepingResource<FeeRuns>(owner, "/v1/fee-runs", revision)
  const data = resource.data
  const housing = data?.kind === "housing"
  const add = canWrite && data ? <Button onClick={(event) => setCreating(event.currentTarget)}><PlusIcon data-icon="inline-start" />{housing ? "Hausgeld anfordern" : "Beiträge erheben"}</Button> : null
  // The drawers stay outside, so the first entry can be created from the empty state.
  return <><ResourceState loading={resource.loading} error={resource.error} empty={!!data && data.data.length === 0} onRetry={() => setRevision((value) => value + 1)}
    emptyTitle={housing ? "Noch kein Hausgeld" : "Noch keine Beiträge"} emptyDescription={housing ? "Aus einem beschlossenen Plan entsteht für jeden Eigentümer ein offener Betrag." : "Für jedes Mitglied mit Beitrag entsteht ein offener Betrag."} emptyAction={add}>
    {data && <div className="flex min-w-0 flex-col gap-4">
      <div className="flex justify-end">{add}</div>
      <div className="min-w-0 overflow-hidden rounded-xl border bg-background"><Table aria-label={housing ? "Hausgeld" : "Beiträge"}>
        <TableHeader><TableRow><TableHead className="pl-4">Lauf</TableHead><TableHead className="hidden text-right sm:table-cell">Summe</TableHead><TableHead className="pr-4 text-right">Offen</TableHead></TableRow></TableHeader>
        <TableBody>{data.data.map((run) => <TableRow key={run.id}>
          <TableCell className="w-full max-w-0 pl-4 whitespace-normal">
            <Button variant="link" className="h-auto max-w-full justify-start px-0 text-left whitespace-normal text-foreground" onClick={(event) => setOpen({ opener: event.currentTarget, id: run.id })}><span className="min-w-0 break-words">{run.label}</span></Button>
            <span className="block text-xs text-muted-foreground">Fällig {formatDate(run.due_on)} · {run.count} {run.count === 1 ? "Betrag" : "Beträge"}</span>
            <RunBadge run={run} />
          </TableCell>
          <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatAmount(run.total)}</TableCell>
          <TableCell className="pr-4 text-right tabular-nums">{run.status === "posted" ? formatAmount(run.open_total) : "–"}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
    </div>}
  </ResourceState>
    {creating && data && <CreateDrawer owner={owner} housing={housing} today={today} opener={creating} onClosed={() => setCreating(null)} />}
    {open && data && <RunDrawer owner={owner} canWrite={canWrite} today={today} runs={data} {...open} onClosed={() => setOpen(null)} />}
  </>
}
function RunBadge({ run }: { run: FeeRun }) {
  return <Badge className="mt-1" variant={run.status === "draft" ? "outline" : "secondary"}>{run.status === "posted" && run.open_total === 0 ? "Bezahlt" : statusLabel[run.status]}</Badge>
}
const lastDay = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`
const planName = (plan: PlanSummary) => plan.kind === "budget" ? `Vorschüsse ${plan.year}` : `Nachschuss ${plan.year}`
function CreateDrawer({ owner, housing, today, opener, onClosed }: { owner: BookkeepingOwner; housing: boolean; today: string; opener: HTMLElement; onClosed: () => void }) {
  const year = Number(today.slice(0, 4))
  const month = Number(today.slice(5, 7))
  const plans = useBookkeepingResource<{ data: PlanSummary[] }>(owner, housing ? "/v1/community-plans" : null)
  const resolved = (plans.data?.data ?? []).filter((plan) => plan.status === "resolved")
  const [chosen, setChosen] = useState("")
  const plan = resolved.find((item) => item.id === chosen) ?? resolved[0]
  const [months, setMonths] = useState({ from: month, to: month })
  const [period, setPeriod] = useState({ from: `${year}-01-01`, to: `${year}-12-31` })
  const [due, setDue] = useState(today)
  const [label, setLabel] = useState("")
  const [closed, setClosed] = useState(false)
  const { busy, error, write } = useWrite(owner)
  const range = !plan ? period : plan.kind === "statement" ? { from: `${plan.year}-01-01`, to: `${plan.year}-12-31` }
    : { from: `${plan.year}-${String(months.from).padStart(2, "0")}-01`, to: lastDay(plan.year, Math.max(months.from, months.to)) }
  const body = { kind: housing ? "housing" : "membership", period_from: range.from, period_to: range.to, ...(plan ? { plan_id: plan.id } : {}) }
  const valid = !!range.from && !!range.to && range.from <= range.to && (!housing || !!plan)
  const preview = useBookkeepingResource<FeePreview>(owner, valid ? `/v1/fee-runs/preview?${new URLSearchParams(body)}` : null)
  const monthOptions = Array.from({ length: 12 }, (_, index) => ({ value: String(index + 1), label: new Date(Date.UTC(2000, index, 1)).toLocaleDateString("de-DE", { month: "long", timeZone: "UTC" }) }))
  async function save() {
    if (await write("POST", "/v1/fee-runs", { ...body, due_on: due, ...(label.trim() ? { label: label.trim() } : {}) }, { title: "Entwurf angelegt" })) setClosed(true)
  }
  return <BookkeepingDrawer title={housing ? "Hausgeld anfordern" : "Beiträge erheben"} description="Beträge für einen Zeitraum" opener={opener} onClosed={onClosed} busy={busy} closed={closed}
    footer={<SaveButton busy={busy} disabled={!due || !preview.data?.items.length} onClick={() => void save()}>Entwurf anlegen</SaveButton>}>
    <WriteError error={error ?? plans.error ?? preview.error} />
    {housing && plans.data && !plan && <Alert role="note"><TriangleAlertIcon /><AlertDescription>Beschließe zuerst einen Wirtschaftsplan unter „Pläne“.</AlertDescription></Alert>}
    <FieldGroup>
      {plan && <SelectField label="Grundlage" value={plan.id} options={resolved.map((item) => ({ value: item.id, label: planName(item) }))} onChange={setChosen} />}
      {!housing && <div className="grid grid-cols-2 gap-3"><TextField label="Zeitraum von" type="date" value={period.from} onChange={(from) => setPeriod({ ...period, from })} /><TextField label="bis" type="date" value={period.to} onChange={(to) => setPeriod({ ...period, to })} /></div>}
      {plan?.kind === "budget" && <div className="grid grid-cols-2 gap-3">
        <SelectField label="Von Monat" value={String(months.from)} options={monthOptions} onChange={(from) => setMonths({ from: Number(from), to: Math.max(Number(from), months.to) })} />
        <SelectField label="Bis Monat" value={String(months.to)} options={monthOptions.slice(months.from - 1)} onChange={(to) => setMonths({ ...months, to: Number(to) })} />
      </div>}
      <TextField label="Fällig am" type="date" value={due} onChange={setDue} />
      <TextField label="Bezeichnung" value={label} onChange={setLabel} placeholder={housing ? "Hausgeld mit Zeitraum" : "Beiträge mit Zeitraum"} />
    </FieldGroup>
    {preview.data && <>
      {preview.data.warnings.map((warning) => <Alert key={warning} role="note"><TriangleAlertIcon /><AlertDescription>{warning}</AlertDescription></Alert>)}
      {preview.data.items.length > 0 ? <div className="overflow-hidden rounded-lg border"><Table aria-label="Vorschau">
        <TableBody>{preview.data.items.map((item) => <TableRow key={`${item.partner_id}:${item.unit_label}`}><TableCell className="w-full max-w-0 whitespace-normal break-words">{item.name}<span className="block text-xs text-muted-foreground">{item.unit_label || item.member_number}</span></TableCell><TableCell className="text-right tabular-nums">{formatAmount(item.amount)}</TableCell></TableRow>)}</TableBody>
        <TableFooter><TableRow><TableCell>Summe</TableCell><TableCell className="text-right tabular-nums">{formatAmount(preview.data.total)}</TableCell></TableRow></TableFooter>
      </Table></div> : <p className="text-sm text-muted-foreground">Für diesen Zeitraum gibt es keine Beträge.</p>}
    </>}
  </BookkeepingDrawer>
}
type Reason = { opener: HTMLElement; title: string; text: string; action: string; path: string; last: boolean }
function RunDrawer({ owner, canWrite, today, runs, id, opener, onClosed }: { owner: BookkeepingOwner; canWrite: boolean; today: string; runs: FeeRuns; id: string; opener: HTMLElement; onClosed: () => void }) {
  const [revision, setRevision] = useState(0)
  const resource = useBookkeepingResource<FeeRunDetail>(owner, `/v1/fee-runs/${id}`, revision)
  const [selected, setSelected] = useState<string[]>([])
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [source, setSource] = useState("")
  const [paidOn, setPaidOn] = useState(today)
  const [reason, setReason] = useState<Reason | null>(null)
  const [closed, setClosed] = useState(false)
  const { busy, error, write } = useWrite(owner)
  const run = resource.data
  const canPay = canWrite && run?.status === "posted" && run.open_total > 0
  const bank = useBookkeepingResource<BankTransactionList>(owner, canPay ? "/v1/bookings/bank-transactions?allocation=open&limit=100" : null)
  const incoming = (bank.data?.items ?? []).filter((item) => item.remainder > 0 && item.currency === "EUR" && item.bank_coa_id)
  const sources = [
    ...incoming.map((item) => ({ value: `bank:${item.id}`, label: `Umsatz ${formatDate(item.booking_date)}, ${item.counterparty_name || item.purpose || item.notes || "ohne Name"}, ${formatMinor(item.remainder)}` })),
    ...runs.money_accounts.map((account) => ({ value: `account:${account.id}`, label: `${account.number} ${account.name}` })),
  ]
  const chosen = run?.items.filter((item) => selected.includes(item.id) && !item.paid) ?? []
  const openItems = run?.items.filter((item) => !item.paid && item.amount > 0) ?? []
  const changed = run?.status === "draft" ? run.items.filter((item) => amounts[item.id] !== undefined && parseEuro(amounts[item.id]) !== item.amount) : []
  const editable = canWrite && run?.status === "draft" && runs.kind === "membership"
  async function pay() {
    const [type, value] = source.split(/:(.*)/)
    if (await write("POST", `/v1/fee-runs/${id}/payments`, { item_ids: chosen.map((item) => item.id), ...(type === "bank" ? { bank_booking_id: value } : { coa_id: value, paid_on: paidOn }) }, { title: "Zahlung gebucht" })) { setSelected([]); setSource("") }
  }
  async function saveAmounts() {
    for (const item of changed)
      if (!await write("PUT", `/v1/fee-runs/${id}/items/${item.id}`, { amount: parseEuro(amounts[item.id]) })) return
    setAmounts({})
  }
  return <>
    <BookkeepingDrawer title={run?.label ?? "Lauf"} description="Offene Beträge" opener={opener} onClosed={onClosed} busy={busy} closed={closed} dirty={changed.length > 0}
      footer={canWrite && run && <>
        {run.status === "draft" && <><Button variant="ghost" disabled={busy} onClick={() => void write("DELETE", `/v1/fee-runs/${id}`, undefined, { title: "Entwurf gelöscht" }).then((done) => { if (done) setClosed(true) })}>Löschen</Button>
          {changed.length > 0 ? <SaveButton busy={busy} disabled={changed.some((item) => parseEuro(amounts[item.id]) === null)} onClick={() => void saveAmounts()}>Beträge speichern</SaveButton>
            : <SaveButton busy={busy} onClick={() => void write("POST", `/v1/fee-runs/${id}/post`, {}, { title: "Fällig gestellt" })}>Fällig stellen</SaveButton>}</>}
        {run.status === "posted" && run.paid_total === 0 && <Button variant="ghost" disabled={busy} onClick={(event) => setReason({ opener: event.currentTarget, title: "Lauf zurücknehmen", text: "Die offenen Beträge entfallen. Buchungen dazu werden storniert.", action: "Zurücknehmen", path: `/v1/fee-runs/${id}/reverse`, last: true })}>Zurücknehmen</Button>}
      </>}>
      <WriteError error={error} />
      <ResourceState loading={resource.loading} error={resource.error} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="" emptyDescription="">
        {run && <>
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
            <div><dt className="text-muted-foreground">Fällig am</dt><dd>{formatDate(run.due_on)}</dd></div>
            <div><dt className="text-muted-foreground">Summe</dt><dd className="tabular-nums">{formatAmount(run.total)}</dd></div>
            <div><dt className="text-muted-foreground">Bezahlt</dt><dd className="tabular-nums">{formatAmount(run.paid_total)}</dd></div>
            <div><dt className="text-muted-foreground">Status</dt><dd>{statusLabel[run.status]}</dd></div>
          </dl>
          {canPay && <section className="flex flex-col gap-4 rounded-lg border p-4" aria-label="Zahlung buchen">
            <CheckField label={`Alle offenen auswählen (${openItems.length})`} checked={openItems.length > 0 && chosen.length === openItems.length} onChange={(all) => setSelected(all ? openItems.map((item) => item.id) : [])} />
            <div className="grid items-start gap-3 sm:grid-cols-2">
              <SelectField label="Bezahlt über" value={source} options={[{ value: "", label: "Umsatz oder Konto wählen" }, ...sources]} onChange={setSource} />
              {!source.startsWith("bank:") && <TextField label="Bezahlt am" type="date" value={paidOn} onChange={setPaidOn} />}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-sm tabular-nums">{chosen.length} ausgewählt: {formatAmount(chosen.reduce((sum, item) => sum + item.amount, 0))}</span>
              <SaveButton busy={busy} disabled={!chosen.length || !source || (!source.startsWith("bank:") && !paidOn)} onClick={() => void pay()}>Zahlung buchen</SaveButton></div>
          </section>}
          <div className="overflow-hidden rounded-lg border"><Table aria-label="Beträge">
            <TableBody>{run.items.map((item) => <TableRow key={item.id}>
              {canPay && <TableCell className="w-10"><Checkbox aria-label={`${item.name} auswählen`} checked={item.paid || selected.includes(item.id)} disabled={item.paid || item.amount === 0} onCheckedChange={(on) => setSelected(on ? [...selected, item.id] : selected.filter((other) => other !== item.id))} /></TableCell>}
              <TableCell className="w-full max-w-0 whitespace-normal break-words">{item.name}<span className="block text-xs text-muted-foreground">{[item.unit_label || item.member_number, item.paid && item.paid_on && `bezahlt ${formatDate(item.paid_on)}`, item.note].filter(Boolean).join(" · ")}</span></TableCell>
              <TableCell className="text-right tabular-nums">
                {editable ? <div className="ml-auto w-28"><TextField label={`Betrag ${item.name}`} hideLabel inputMode="decimal" value={amounts[item.id] ?? euroInput(item.amount)} invalid={amounts[item.id] !== undefined && parseEuro(amounts[item.id]) === null} onChange={(value) => setAmounts({ ...amounts, [item.id]: value })} /></div> : formatAmount(item.amount)}
                {run.status === "posted" && item.vat && <a className="block text-xs underline-offset-4 hover:underline" href={`/v1/fee-runs/${id}/items/${item.id}/invoice`} download>Rechnung (PDF)</a>}
                {canWrite && item.paid && item.payment_booking_id && <Button variant="link" size="sm" className="ml-auto h-auto px-0" onClick={(event) => setReason({ opener: event.currentTarget, title: "Zahlung zurücknehmen", text: `${item.name}, ${formatAmount(item.amount)}. Der Betrag ist danach wieder offen.`, action: "Zurücknehmen", path: `/v1/fee-runs/${id}/items/${item.id}/undo-payment`, last: false })}>Zurücknehmen</Button>}
              </TableCell>
            </TableRow>)}</TableBody>
          </Table></div>
        </>}
      </ResourceState>
    </BookkeepingDrawer>
    {reason && <ReasonDrawer owner={owner} {...reason} onClosed={() => setReason(null)} onDone={() => { if (reason.last) setClosed(true) }} />}
  </>
}
