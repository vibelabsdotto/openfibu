import { useState } from "react"
import { PlusIcon } from "lucide-react"
import { BookkeepingDrawer, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { CheckField, ContactField, INPUT_LOST, SaveButton, SelectField, TextField, useDirty, useWrite, WriteError } from "@/components/nonprofit/parts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { parseNumber } from "@/lib/company-setup"
import { formatAmount, formatDate } from "@/lib/format"
import { euroInput, feeIntervals, parseEuro, type Member, type Members } from "@/lib/nonprofit"

const count = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 4 })
export function MembersTab({ owner, canWrite }: { owner: BookkeepingOwner; canWrite: boolean }) {
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<{ opener: HTMLElement; member?: Member } | null>(null)
  const resource = useBookkeepingResource<Members>(owner, "/v1/members", revision)
  const data = resource.data
  const housing = data?.kind === "housing"
  const cooperative = data?.capital === "cooperative"
  const add = canWrite && data ? <Button onClick={(event) => setEditing({ opener: event.currentTarget })}><PlusIcon data-icon="inline-start" />{data.role.label} anlegen</Button> : null
  const facts: [string, string][] = data ? [
    [data.role.label_plural, String(data.totals.active)],
    ...(housing ? [["Miteigentumsanteile", count.format(data.totals.share_parts)] as [string, string]] : []),
    ...(cooperative ? [["Geschäftsanteile", String(data.totals.shares ?? 0)], ["Geschäftsguthaben", formatAmount(data.totals.contribution_paid ?? 0)]] as [string, string][] : []),
    [housing ? "Offenes Hausgeld" : "Offene Beiträge", formatAmount(data.totals.open)],
  ] : []
  // The drawers stay outside, so the first entry can be created from the empty state.
  return <><ResourceState loading={resource.loading} error={resource.error} empty={!!data && data.data.length === 0} onRetry={() => setRevision((value) => value + 1)}
    emptyTitle={`Noch keine ${data?.role.label_plural ?? "Mitglieder"}`} emptyDescription={housing ? "Mit den Eigentümern und ihren Anteilen lassen sich Kosten verteilen." : "Mit Beitrag und Turnus entsteht daraus der Beitragslauf."} emptyAction={add}>
    {data && <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">{facts.map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="text-lg font-semibold tabular-nums">{value}</dd></div>)}</dl>
        {add}
      </div>
      <div className="min-w-0 overflow-hidden rounded-xl border bg-background"><Table aria-label={data.role.label_plural}>
        <TableHeader><TableRow>
          <TableHead className="pl-4">Name</TableHead>
          {housing && <TableHead className="hidden text-right sm:table-cell">Anteile</TableHead>}
          {cooperative && <TableHead className="hidden text-right sm:table-cell">Guthaben</TableHead>}
          {!housing && <TableHead className="hidden text-right sm:table-cell">Beitrag</TableHead>}
          <TableHead className="pr-4 text-right">Offen</TableHead>
        </TableRow></TableHeader>
        <TableBody>{data.data.map((member) => <TableRow key={member.id}>
          <TableCell className="w-full max-w-0 pl-4 whitespace-normal">
            {canWrite ? <Button variant="link" className="h-auto max-w-full justify-start px-0 text-left whitespace-normal text-foreground" onClick={(event) => setEditing({ opener: event.currentTarget, member })}><span className="min-w-0 break-words">{member.name}</span></Button> : <span className="font-medium break-words">{member.name}</span>}
            <span className="block text-xs text-muted-foreground">{[housing ? member.unit_label : member.member_number && `Nr. ${member.member_number}`, member.joined_on && `seit ${formatDate(member.joined_on)}`, member.left_on && `bis ${formatDate(member.left_on)}`].filter(Boolean).join(" · ")}</span>
            <span className="block text-xs text-muted-foreground sm:hidden">{housing ? `${count.format(member.share_parts ?? 0)} Anteile` : feeText(member)}{cooperative ? ` · Guthaben ${formatAmount(member.contribution_paid ?? 0)}` : ""}</span>
            {data.vat_option && member.extras.vat_option === true && <Badge variant="outline" className="mt-1">Mit Umsatzsteuer</Badge>}
            {!member.active && <Badge variant="outline" className="mt-1">Nicht aktiv</Badge>}
            {member.payout && <Badge variant="secondary" className="mt-1">{formatAmount(member.payout.amount)} auszahlen bis {formatDate(member.payout.due_by)}</Badge>}
          </TableCell>
          {housing && <TableCell className="hidden text-right tabular-nums sm:table-cell">{count.format(member.share_parts ?? 0)}</TableCell>}
          {cooperative && <TableCell className="hidden text-right tabular-nums sm:table-cell">{formatAmount(member.contribution_paid ?? 0)}<span className="block text-xs text-muted-foreground">{member.share_count ?? 0} Anteile, {formatAmount(member.contribution)}</span></TableCell>}
          {!housing && <TableCell className="hidden text-right tabular-nums sm:table-cell">{feeText(member)}</TableCell>}
          <TableCell className="pr-4 text-right tabular-nums">{member.open ? formatAmount(member.open) : <span className="text-muted-foreground">–</span>}</TableCell>
        </TableRow>)}</TableBody>
      </Table></div>
    </div>}
  </ResourceState>
    {editing && data && <MemberDrawer owner={owner} data={data} {...editing} onClosed={() => setEditing(null)} />}
  </>
}
const feeText = (member: Member) => member.fee_amount === null ? "Kein Beitrag" : `${formatAmount(member.fee_amount)} ${feeIntervals.find((item) => item.value === (member.fee_interval ?? "yearly"))?.label}`
/** "" → null, invalid → undefined. */
const optionalEuro = (text: string) => text.trim() ? parseEuro(text) ?? undefined : null
const optionalNumber = (text: string, digits: number) => {
  if (!text.trim()) return null
  const value = parseNumber(text)
  return value !== null && Number(value.toFixed(digits)) === value ? value : undefined
}
function MemberDrawer({ owner, data, member, opener, onClosed }: { owner: BookkeepingOwner; data: Members; member?: Member; opener: HTMLElement; onClosed: () => void }) {
  const housing = data.kind === "housing"
  const cooperative = data.capital === "cooperative"
  const [form, setForm] = useState({
    contactId: member?.contact_id ?? null, name: member?.name ?? "", number: member?.member_number ?? "", unit: member?.unit_label ?? "",
    parts: member?.share_parts == null ? "" : String(member.share_parts), units: member?.unit_count == null ? "" : String(member.unit_count).replace(".", ","),
    fee: euroInput(member?.fee_amount), interval: member?.fee_interval ?? "yearly",
    shares: member?.share_count == null ? "" : String(member.share_count), contribution: member?.contribution ? euroInput(member.contribution) : "", paid: euroInput(member?.contribution_paid),
    joined: member?.joined_on ?? "", left: member?.left_on ?? "", vat: member?.extras.vat_option === true,
  })
  const [closed, setClosed] = useState(false)
  const { busy, error, write } = useWrite(owner)
  const dirty = useDirty(form)
  const change = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }))
  const values = {
    share_parts: optionalNumber(form.parts, 0), unit_count: optionalNumber(form.units, 4), share_count: optionalNumber(form.shares, 0),
    fee_amount: optionalEuro(form.fee), contribution: optionalEuro(form.contribution), contribution_paid: optionalEuro(form.paid),
  }
  const ready = !!form.name.trim() && Object.values(values).every((value) => value !== undefined)
  async function save() {
    const body = {
      name: form.name.trim(), contact_id: form.contactId, joined_on: form.joined || null, left_on: form.left || null,
      ...(housing ? { unit_label: form.unit.trim(), share_parts: values.share_parts, unit_count: values.unit_count,
        ...(data.vat_option || form.vat ? { extras: { ...member?.extras, vat_option: form.vat } } : {}) }
        : { member_number: form.number.trim(), fee_amount: values.fee_amount, fee_interval: values.fee_amount === null ? null : form.interval }),
      ...(cooperative ? { share_count: values.share_count, contribution: values.contribution ?? 0, contribution_paid: values.contribution_paid } : {}),
    }
    const saved = member ? await write("PATCH", `/v1/company-partners/${member.id}`, body, { title: "Gespeichert" })
      : await write("POST", "/v1/company-partners", { ...body, role: data.role.role }, { title: `${data.role.label} angelegt` })
    if (saved) setClosed(true)
  }
  return <BookkeepingDrawer title={member ? member.name : `${data.role.label} anlegen`} description={data.role.label} opener={opener} onClosed={onClosed} busy={busy} dirty={dirty} discardText={INPUT_LOST} closed={closed} size="sm"
    footer={<>{member && <Button variant="ghost" disabled={busy} onClick={() => void write("DELETE", `/v1/company-partners/${member.id}`, undefined, { title: "Gelöscht" }).then((done) => { if (done) setClosed(true) })}>Löschen</Button>}<SaveButton busy={busy} disabled={!ready} onClick={() => void save()}>Speichern</SaveButton></>}>
    <WriteError error={error} />
    <FieldGroup>
      <ContactField owner={owner} label="Kontakt" value={form.contactId} onChange={(contact) => change({ contactId: contact?.id ?? null, ...(contact ? { name: contact.display_name } : {}) })} />
      <TextField label="Name" value={form.name} onChange={(name) => change({ name })} />
      {housing ? <>
        <TextField label="Einheit" value={form.unit} onChange={(unit) => change({ unit })} placeholder="z. B. Wohnung 3" />
        <TextField label="Miteigentumsanteile" value={form.parts} inputMode="numeric" invalid={values.share_parts === undefined} onChange={(parts) => change({ parts })} hint="Nur der Zähler, z. B. 125 bei 125/1.000" />
        <TextField label="Zählt als Einheiten" value={form.units} inputMode="decimal" invalid={values.unit_count === undefined} onChange={(units) => change({ units })} hint="Leer: 1" />
        {(data.vat_option || form.vat) && <CheckField label="Zahlt mit Umsatzsteuer" checked={form.vat} onChange={(vat) => change({ vat })} />}
      </> : <>
        <TextField label="Mitgliedsnummer" value={form.number} onChange={(number) => change({ number })} />
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Beitrag in Euro" value={form.fee} inputMode="decimal" invalid={values.fee_amount === undefined} onChange={(fee) => change({ fee })} />
          <SelectField label="Turnus" value={form.interval} options={feeIntervals} onChange={(interval) => change({ interval: interval as typeof form.interval })} />
        </div>
      </>}
      {cooperative && <>
        <TextField label="Geschäftsanteile (Anzahl)" value={form.shares} inputMode="numeric" invalid={values.share_count === undefined} onChange={(shares) => change({ shares })} />
        <div className="grid grid-cols-2 gap-3">
          <TextField label="Gezeichnet in Euro" value={form.contribution} inputMode="decimal" invalid={values.contribution === undefined} onChange={(contribution) => change({ contribution })} />
          <TextField label="Eingezahlt in Euro" value={form.paid} inputMode="decimal" invalid={values.contribution_paid === undefined} onChange={(paid) => change({ paid })} />
        </div>
      </>}
      <div className="grid grid-cols-2 gap-3">
        <TextField label={housing ? "Eigentümer seit" : "Eintritt"} type="date" value={form.joined} onChange={(joined) => change({ joined })} />
        <TextField label={housing ? "Eigentümer bis" : "Austritt"} type="date" value={form.left} onChange={(left) => change({ left })} />
      </div>
    </FieldGroup>
  </BookkeepingDrawer>
}
