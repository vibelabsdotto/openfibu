import { useState } from "react"
import { PlusIcon, TriangleAlertIcon } from "lucide-react"
import { BookkeepingDrawer, BookkeepingSelect, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatAmount } from "@/lib/format"
import { euroInput, parseEuro, type ReserveKind, type Reserves } from "@/lib/nonprofit"
import { INPUT_LOST, SaveButton, TextField, useDirty, useWrite, WriteError } from "./parts"

const amountCell = "text-right tabular-nums"
type Editing = { opener: HTMLElement; release?: Reserves["reserves"][number] }
export function ReservesTab({ owner, year, canWrite, onAssign }: { owner: BookkeepingOwner; year: number; canWrite: boolean; onAssign: (year: number) => void }) {
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<Editing | null>(null)
  const resource = useBookkeepingResource<Reserves>(owner, `/v1/charitable-reserves?year=${year}`, revision)
  const { busy, error, write } = useWrite(owner)
  const data = resource.data
  const free = data?.free_reserve
  const funds = data?.use_of_funds.at(-1)
  return <ResourceState loading={resource.loading} error={resource.error} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="" emptyDescription="">
    {data && free && <div className="flex min-w-0 flex-col gap-5">
      {data.unassigned_count > 0 && <Alert role="note"><TriangleAlertIcon /><AlertTitle>{data.unassigned_count} {data.unassigned_count === 1 ? "Buchung" : "Buchungen"} ohne Bereich</AlertTitle><AlertDescription>Bis sie zugeordnet sind, stimmen die Beträge hier nicht.<Button variant="outline" className="mt-2 w-fit" onClick={() => onAssign(data.unassigned_year ?? year)}>{data.unassigned_year && data.unassigned_year !== year ? `${data.unassigned_year} zuordnen` : "Jetzt zuordnen"}</Button></AlertDescription></Alert>}
      <WriteError error={error} />
      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader><CardDescription>Freie Rücklage {year}: noch möglich</CardDescription><CardTitle className="text-2xl font-semibold tabular-nums">{formatAmount(free.available)}</CardTitle>
            {free.exceeded > 0 && <CardAction><Badge variant="destructive">{formatAmount(free.exceeded)} zu viel</Badge></CardAction>}</CardHeader>
          <CardContent><dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            <Row label="⅓ aus Vermögensverwaltung, 10 % vom Rest" value={free.own} />
            {free.carried.map((item) => <Row key={item.year} label={`Nicht genutzt aus ${item.year}`} value={item.amount} />)}
            {free.overhang_before > 0 && <Row label="Beteiligungen aus Vorjahren" value={0 - free.overhang_before} />}
            <Row label="Höchstbetrag" value={free.maximum} strong />
            <Row label="Schon zurückgelegt" value={0 - free.used} />
          </dl></CardContent>
        </Card>
        <Card>
          <CardHeader><CardDescription>Noch auszugeben bis Ende {year}</CardDescription><CardTitle className="text-2xl font-semibold tabular-nums">{formatAmount(funds?.open_total ?? 0)}</CardTitle>
            {funds?.exempt && <CardAction><Badge variant="secondary">Keine Frist in {year}</Badge></CardAction>}</CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {funds?.open.length ? <ul className="flex flex-col gap-1">{funds.open.map((item) => <li key={item.year} className="flex flex-wrap items-center justify-between gap-2"><span>Aus {item.year}, bis Ende {item.use_by} {item.overdue && <Badge variant="destructive">Frist vorbei</Badge>}</span><span className="tabular-nums">{formatAmount(item.amount)}</span></li>)}</ul>
              : <p className="text-muted-foreground">Alles ausgegeben oder zurückgelegt.</p>}
          </CardContent>
        </Card>
      </div>
      <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b"><CardTitle><h2>Rücklagen</h2></CardTitle><CardDescription>Stand Ende {year}: {formatAmount(data.total)}</CardDescription>
          {canWrite && <CardAction><Button onClick={(event) => setEditing({ opener: event.currentTarget })}><PlusIcon data-icon="inline-start" />Rücklage bilden</Button></CardAction>}</CardHeader>
        <CardContent className="px-0">
          {data.reserves.length ? <Table aria-label="Rücklagen">
            <TableHeader><TableRow><TableHead className="pl-4">Rücklage</TableHead><TableHead className={amountCell}>Noch da</TableHead>{canWrite && <TableHead className="pr-4"><span className="sr-only">Aktionen</span></TableHead>}</TableRow></TableHeader>
            <TableBody>{data.reserves.map((reserve) => <TableRow key={reserve.id}>
              <TableCell className="w-full max-w-0 pl-4 whitespace-normal">
                <span className="font-medium break-words">{reserve.purpose || data.kinds.find((kind) => kind.key === reserve.kind)?.label || "Rücklage"}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{data.kinds.find((kind) => kind.key === reserve.kind)?.label}, {reserve.opening ? `Bestand ab ${reserve.year}` : `gebildet ${reserve.year}`}{reserve.planned_until ? `, geplant bis ${reserve.planned_until}` : ""}</span>
                {reserve.releases.map((release) => <span key={release.id} className="block text-xs text-muted-foreground">{release.year} aufgelöst: {formatAmount(release.amount)}</span>)}
                {reserve.due && <Badge variant="destructive" className="mt-1">Plan abgelaufen, bitte auflösen</Badge>}
              </TableCell>
              <TableCell className={amountCell}>{formatAmount(reserve.left)}<span className="block text-xs text-muted-foreground">von {formatAmount(reserve.amount)}</span></TableCell>
              {canWrite && <TableCell className="pr-4"><div className="flex flex-col items-end gap-1 sm:flex-row sm:justify-end">
                {reserve.left > 0 && <Button size="sm" variant="outline" onClick={(event) => setEditing({ opener: event.currentTarget, release: reserve })}>Auflösen</Button>}
                {reserve.releases.length === 0 && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void write("DELETE", `/v1/charitable-reserves/${reserve.id}`, undefined, { title: "Rücklage gelöscht" })}>Löschen</Button>}
              </div></TableCell>}
            </TableRow>)}</TableBody>
          </Table> : <p className="p-4 text-sm text-muted-foreground">Noch keine Rücklage.</p>}
        </CardContent>
      </Card>
      <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b"><CardTitle><h2>Mittelverwendung</h2></CardTitle><CardDescription>Einnahmen müssen spätestens zwei Jahre nach dem Zufluss ausgegeben sein (§ 55 Abs. 1 Nr. 5 AO).</CardDescription></CardHeader>
        <CardContent className="px-0"><Table aria-label="Mittelverwendung">
          <TableHeader><TableRow><TableHead className="pl-4">Jahr</TableHead><TableHead className={amountCell}>Zugeflossen</TableHead><TableHead className={amountCell}>Zurückgelegt</TableHead><TableHead className={amountCell}>Ausgegeben</TableHead><TableHead className={`pr-4 ${amountCell}`}>Noch offen</TableHead></TableRow></TableHeader>
          <TableBody>{data.use_of_funds.map((item) => <TableRow key={item.year}><TableCell className="pl-4 tabular-nums">{item.year}</TableCell><TableCell className={amountCell}>{formatAmount(item.inflow + item.released)}</TableCell><TableCell className={amountCell}>{formatAmount(item.reserved)}</TableCell><TableCell className={amountCell}>{formatAmount(item.spent)}</TableCell><TableCell className={`pr-4 ${amountCell}`}>{formatAmount(item.open_total)}</TableCell></TableRow>)}</TableBody>
        </Table></CardContent>
      </Card>
      {editing && <ReserveDrawer owner={owner} year={year} data={data} {...editing} onClosed={() => setEditing(null)} />}
    </div>}
  </ResourceState>
}
function Row({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return <><dt className={strong ? "font-medium" : "text-muted-foreground"}>{label}</dt><dd className={`text-right tabular-nums ${strong ? "font-medium" : ""}`}>{formatAmount(value)}</dd></>
}
function ReserveDrawer({ owner, year, data, opener, release, onClosed }: Editing & { owner: BookkeepingOwner; year: number; data: Reserves; onClosed: () => void }) {
  const [kind, setKind] = useState<ReserveKind>("free")
  const [amount, setAmount] = useState(euroInput(release?.left))
  const [purpose, setPurpose] = useState("")
  const [until, setUntil] = useState("")
  const [opening, setOpening] = useState(false)
  const [closed, setClosed] = useState(false)
  const { busy, error, write } = useWrite(owner)
  const value = parseEuro(amount)
  const dirty = useDirty([kind, amount, purpose, until, opening])
  const rule = data.kinds.find((item) => item.key === kind)
  const needsPurpose = ["project", "replacement", "shareholding", "assets"].includes(kind)
  const ready = value !== null && value > 0 && (!!release || ((!needsPurpose || !!purpose.trim()) && (!until || /^\d{4}$/.test(until)) && (kind !== "project" || !!until)))
  async function save() {
    const result = release
      ? await write("POST", `/v1/charitable-reserves/${release.id}/release`, { year, amount: value }, { title: "Rücklage aufgelöst" })
      : await write("POST", "/v1/charitable-reserves", { year, kind, amount: value, purpose: purpose.trim(), ...(until ? { planned_until: Number(until) } : {}), ...(opening ? { opening: true } : {}) }, { title: "Rücklage gebildet" })
    if (result) setClosed(true)
  }
  return <BookkeepingDrawer title={release ? "Rücklage auflösen" : `Rücklage bilden ${year}`} description="Rücklage nach § 62 AO" opener={opener} onClosed={onClosed} busy={busy} dirty={dirty} discardText={INPUT_LOST} closed={closed} size="sm"
    footer={<SaveButton busy={busy} disabled={!ready} onClick={() => void save()}>{release ? "Auflösen" : "Speichern"}</SaveButton>}>
    <WriteError error={error} />
    <FieldGroup>
      {!release && <Field><FieldLabel>Art</FieldLabel><BookkeepingSelect label="Art" value={kind} options={data.kinds.map((item) => ({ value: item.key, label: item.label }))} onChange={(next) => setKind(next as ReserveKind)} /><FieldDescription>{rule?.hint} ({rule?.basis}).</FieldDescription></Field>}
      <TextField label="Betrag in Euro" value={amount} onChange={setAmount} inputMode="decimal" invalid={!!amount && value === null} hint={release ? `Noch da: ${formatAmount(release.left)}` : kind === "free" && !opening ? `Höchstens ${formatAmount(data.free_reserve.available)}` : undefined} />
      {!release && kind !== "free" && kind !== "foundation" && <TextField label="Wofür?" value={purpose} onChange={setPurpose} />}
      {!release && (kind === "project" || kind === "replacement") && <TextField label="Geplant bis (Jahr)" value={until} onChange={setUntil} inputMode="numeric" />}
      {!release && <Field orientation="horizontal"><Checkbox id="reserve-opening" checked={opening} onCheckedChange={setOpening} /><FieldLabel htmlFor="reserve-opening">Gab es schon vor OpenFibu</FieldLabel></Field>}
    </FieldGroup>
  </BookkeepingDrawer>
}
