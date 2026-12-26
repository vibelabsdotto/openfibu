import { useState } from "react"
import { InfoIcon, PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { BookkeepingDrawer, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatAmount, formatDate } from "@/lib/format"
import { euroInput, parseEuro, type DonationCandidate, type Receipt, type ReceiptKind, type ReceiptOptions } from "@/lib/nonprofit"
import { CheckField, contactAddress, ContactField, INPUT_LOST, ReasonDrawer, SaveButton, SelectField, TextField, useDirty, useWrite, WriteError } from "./parts"

const statusLabel = { draft: "Entwurf", issued: "Ausgestellt", void: "Ungültig" } as const
type Prefill = { contactId: string; name: string; items: DonationCandidate[] }
type Editing = { opener: HTMLElement; receipt?: Receipt; prefill?: Prefill }
export function ReceiptsTab({ owner, year, canWrite }: { owner: BookkeepingOwner; year: number; canWrite: boolean }) {
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [voiding, setVoiding] = useState<{ opener: HTMLElement; receipt: Receipt } | null>(null)
  const options = useBookkeepingResource<ReceiptOptions>(owner, "/v1/donation-receipts/options", revision)
  const receipts = useBookkeepingResource<{ data: Receipt[] }>(owner, `/v1/donation-receipts?year=${year}`, revision)
  const candidates = useBookkeepingResource<{ data: DonationCandidate[] }>(owner, `/v1/donation-receipts/candidates?year=${year}`, revision)
  const { busy, error, write } = useWrite(owner)
  const donors = new Map<string, Prefill>()
  for (const item of candidates.data?.data ?? []) {
    const donor = donors.get(item.contact_id) ?? { contactId: item.contact_id, name: item.contact, items: [] }
    donor.items.push(item)
    donors.set(item.contact_id, donor)
  }
  const rows = receipts.data?.data ?? []
  const open = [...donors.values()]
  const label = (receipt: Receipt) => receipt.collective ? "Sammelbestätigung" : options.data?.kinds.find((item) => item.key === receipt.kind)?.label ?? "Bestätigung"
  return <div className="flex min-w-0 flex-col gap-5">
    <ResourceState loading={options.loading || receipts.loading || candidates.loading} error={options.error ?? receipts.error ?? candidates.error} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="" emptyDescription="">
      {options.data && !options.data.allowed && <Alert role="note"><TriangleAlertIcon /><AlertTitle>Ausstellen geht gerade nicht</AlertTitle><AlertDescription>{options.data.message}</AlertDescription></Alert>}
      {options.data?.allowed && options.data.valid_until && <p className="flex items-center gap-2 text-sm text-muted-foreground"><InfoIcon className="size-4 shrink-0" />Der Bescheid gilt für Bestätigungen bis {formatDate(options.data.valid_until)}.</p>}
      <WriteError error={error} />
      {open.length > 0 && <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b"><CardTitle><h2>Noch ohne Bestätigung</h2></CardTitle><CardDescription>Gebuchte Spenden und Beiträge aus {year}</CardDescription></CardHeader>
        <CardContent className="px-0"><Table aria-label="Spenden ohne Bestätigung"><TableBody>{open.map((donor) => <TableRow key={donor.contactId}>
          <TableCell className="w-full max-w-0 pl-4 whitespace-normal"><span className="font-medium break-words">{donor.name}</span><span className="block text-xs text-muted-foreground">{donor.items.length === 1 ? formatDate(donor.items[0].date) : `${donor.items.length} Zahlungen`}</span></TableCell>
          <TableCell className="text-right tabular-nums">{formatAmount(donor.items.reduce((sum, item) => sum + item.amount, 0))}</TableCell>
          {canWrite && <TableCell className="pr-4 text-right"><Button size="sm" variant="outline" onClick={(event) => setEditing({ opener: event.currentTarget, prefill: donor })}>Bestätigen</Button></TableCell>}
        </TableRow>)}</TableBody></Table></CardContent>
      </Card>}
      <Card className="min-w-0 gap-0 pb-0">
        <CardHeader className="border-b"><CardTitle><h2>Zuwendungsbestätigungen {year}</h2></CardTitle>
          {canWrite && <CardAction><Button onClick={(event) => setEditing({ opener: event.currentTarget })}><PlusIcon data-icon="inline-start" />Neu</Button></CardAction>}</CardHeader>
        <CardContent className="px-0">{rows.length ? <Table aria-label="Zuwendungsbestätigungen">
          <TableHeader><TableRow><TableHead className="pl-4">Spender</TableHead><TableHead className="text-right">Betrag</TableHead><TableHead className="pr-4"><span className="sr-only">Aktionen</span></TableHead></TableRow></TableHeader>
          <TableBody>{rows.map((receipt) => <TableRow key={receipt.id}>
            <TableCell className="w-full max-w-0 pl-4 whitespace-normal">
              <span className="font-medium break-words">{receipt.donor_name}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{[receipt.number, label(receipt), receipt.collective ? `${formatDate(receipt.period_from!)} bis ${formatDate(receipt.period_to!)}` : formatDate(receipt.donated_on!)].filter(Boolean).join(" · ")}</span>
              <Badge className="mt-1" variant={receipt.status === "issued" ? "secondary" : receipt.status === "void" ? "destructive" : "outline"}>{statusLabel[receipt.status]}</Badge>
              {receipt.void_reason && <span className="block text-xs break-words text-muted-foreground">{receipt.void_reason}</span>}
            </TableCell>
            <TableCell className="text-right align-top tabular-nums">{formatAmount(receipt.amount)}</TableCell>
            <TableCell className="pr-4 align-top"><div className="flex flex-col items-end gap-1 sm:flex-row sm:justify-end">
              <a className={buttonVariants({ size: "sm", variant: "outline" })} href={`/v1/donation-receipts/${receipt.id}/pdf`} download>PDF</a>
              {canWrite && receipt.status === "draft" && <>
                <Button size="sm" variant="outline" onClick={(event) => setEditing({ opener: event.currentTarget, receipt })}>Öffnen</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void write("DELETE", `/v1/donation-receipts/${receipt.id}`, undefined, { title: "Entwurf gelöscht" })}>Löschen</Button></>}
              {canWrite && receipt.status === "issued" && <Button size="sm" variant="ghost" onClick={(event) => setVoiding({ opener: event.currentTarget, receipt })}>Ungültig machen</Button>}
            </div></TableCell>
          </TableRow>)}</TableBody>
        </Table> : <p className="p-4 text-sm text-muted-foreground">Für {year} gibt es noch keine Bestätigung.</p>}</CardContent>
      </Card>
      {editing && options.data && <ReceiptDrawer owner={owner} options={options.data} year={year} {...editing} onClosed={() => setEditing(null)} />}
      {voiding && <ReasonDrawer owner={owner} title="Bestätigung ungültig machen" text={`${voiding.receipt.number} für ${voiding.receipt.donor_name} bleibt als Doppel erhalten. Lass dir das Original zurückgeben.`} action="Ungültig machen" path={`/v1/donation-receipts/${voiding.receipt.id}/void`} opener={voiding.opener} onClosed={() => setVoiding(null)} />}
    </ResourceState>
  </div>
}
type Item = { id: string; date: string; amount: string; fee: boolean; endowment: boolean; waiver: boolean; booking_id?: string }
const emptyItem = (): Item => ({ id: crypto.randomUUID(), date: "", amount: "", fee: false, endowment: false, waiver: false })
function ReceiptDrawer({ owner, options, year, receipt, prefill, opener, onClosed }: Editing & { owner: BookkeepingOwner; options: ReceiptOptions; year: number; onClosed: () => void }) {
  const content = receipt?.content
  const [id, setId] = useState(receipt?.id)
  const [kind, setKind] = useState<ReceiptKind>(receipt?.kind ?? "money")
  const [contactId, setContactId] = useState(receipt?.contact_id ?? prefill?.contactId ?? null)
  // Empty name and address: the API takes them from the contact.
  const [name, setName] = useState(receipt?.donor_name ?? prefill?.name ?? "")
  const [address, setAddress] = useState(receipt?.donor_address ?? "")
  const [items, setItems] = useState<Item[]>(() => content ? content.items.map((item) => ({ ...item, id: crypto.randomUUID(), amount: euroInput(item.amount) }))
    : prefill ? prefill.items.map((item) => ({ id: item.id, date: item.date, amount: euroInput(item.amount), fee: item.fee, endowment: item.endowment, waiver: false, booking_id: item.id })) : [emptyItem()])
  const [from, setFrom] = useState(receipt?.period_from ?? `${year}-01-01`)
  const [to, setTo] = useState(receipt?.period_to ?? `${year}-12-31`)
  const [purpose, setPurpose] = useState(content?.purpose ?? options.defaults.purpose)
  const [assessment, setAssessment] = useState(content?.notice?.assessment_period ?? options.defaults.assessment_period)
  const [noFee, setNoFee] = useState(content?.no_excluded_fee ?? false)
  const [notConsumable, setNotConsumable] = useState(content?.not_consumable ?? false)
  const [goods, setGoods] = useState(content?.goods?.description ?? "")
  const [origin, setOrigin] = useState<string>(content?.goods?.origin ?? "private")
  const [documents, setDocuments] = useState(content?.goods?.documents ?? false)
  const [valueBasis, setValueBasis] = useState(content?.records.value_basis ?? "")
  const [waiverBasis, setWaiverBasis] = useState(content?.records.waiver_basis ?? "")
  const [closed, setClosed] = useState(false)
  const { busy, error, write } = useWrite(owner)
  const [issuing, setIssuing] = useState(false)
  const dirty = useDirty([kind, contactId, name, address, items, from, to, purpose, assessment, noFee, notConsumable, goods, origin, documents, valueBasis, waiverBasis])
  const fees = options.issuer_type === "body" || options.issuer_type === "party"
  const foundation = options.issuer_type === "foundation" || options.issuer_type === "public_foundation"
  const shown = kind === "money" ? items : items.slice(0, 1)
  const collective = shown.length > 1
  const ready = shown.every((item) => item.date && (parseEuro(item.amount) ?? 0) > 0) && !!name.trim()
  const change = (index: number, patch: Partial<Item>) => setItems(items.map((item, position) => position === index ? { ...item, ...patch } : item))
  async function save(issue: boolean) {
    const saved = await write<Receipt>(id ? "PUT" : "POST", id ? `/v1/donation-receipts/${id}` : "/v1/donation-receipts", {
      kind, collective, contact_id: contactId, donor_name: name.trim(), donor_address: address.trim(),
      items: shown.map((item) => ({ date: item.date, amount: parseEuro(item.amount), fee: kind === "money" && item.fee, endowment: item.endowment, waiver: item.waiver, ...(item.booking_id ? { booking_id: item.booking_id } : {}) })),
      ...(collective ? { period_from: from, period_to: to } : {}),
      ...(purpose.trim() ? { purpose: purpose.trim() } : {}), assessment_period: assessment.trim(),
      no_excluded_fee: noFee, not_consumable: notConsumable,
      ...(kind === "goods" ? { goods_description: goods.trim(), goods_origin: origin, goods_documents: documents, value_basis: valueBasis.trim() } : {}),
      ...(kind === "waiver" ? { waiver_basis: waiverBasis.trim() } : {}),
    }, issue ? undefined : { title: "Entwurf gespeichert" })
    if (!saved) return
    // Issuing can fail after the draft was saved; a retry must not create a second one.
    setId(saved.id)
    if (!issue || await write("POST", `/v1/donation-receipts/${saved.id}/issue`, {}, { title: "Bestätigung ausgestellt" })) setClosed(true)
  }
  return <BookkeepingDrawer title={id ? "Bestätigung bearbeiten" : "Neue Bestätigung"} description="Zuwendungsbestätigung" opener={opener} onClosed={onClosed} busy={busy} dirty={dirty} discardText={INPUT_LOST} closed={closed}
    footer={<><Button variant="outline" disabled={busy || !ready} onClick={() => void save(false)}>Entwurf speichern</Button><SaveButton busy={busy} disabled={!ready || !options.allowed} onClick={() => setIssuing(true)}>Ausstellen</SaveButton></>}>
    <WriteError error={error} />
    <AlertDialog open={issuing} onOpenChange={setIssuing}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Bestätigung ausstellen?</AlertDialogTitle><AlertDialogDescription>{formatAmount(shown.reduce((sum, item) => sum + (parseEuro(item.amount) ?? 0), 0))} für {name.trim()}. Danach lässt sie sich nicht mehr ändern, nur noch ungültig machen.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Abbrechen</AlertDialogCancel><AlertDialogAction onClick={() => { setIssuing(false); void save(true) }}>Ausstellen</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    <FieldGroup>
      <SelectField label="Art" value={kind} options={options.kinds.map((item) => ({ value: item.key, label: item.label }))} onChange={(next) => setKind(next as ReceiptKind)} />
      <ContactField owner={owner} label="Kontakt" value={contactId} onChange={(contact) => { setContactId(contact?.id ?? null); if (contact) { setName(contact.display_name); setAddress(contactAddress(contact)) } }} />
      <TextField label="Name" value={name} onChange={setName} />
      <TextField label="Anschrift" value={address} onChange={setAddress} multiline hint={contactId && !address ? "Leer: Anschrift aus dem Kontakt" : undefined} />
      <FieldSet>
        <FieldLegend variant="label">{kind === "money" ? "Zahlungen" : kind === "goods" ? "Wert" : "Verzicht"}</FieldLegend>
        {shown.map((item, index) => <div key={item.id} className="flex flex-col gap-3 rounded-lg border p-3">
          <div className="grid grid-cols-2 gap-3">
            <TextField label="Tag" type="date" value={item.date} onChange={(date) => change(index, { date })} />
            <TextField label="Betrag in Euro" inputMode="decimal" value={item.amount} invalid={!!item.amount && parseEuro(item.amount) === null} onChange={(amount) => change(index, { amount })} />
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            {kind === "money" && fees && <div><CheckField label="Mitgliedsbeitrag" checked={item.fee} onChange={(fee) => change(index, { fee })} /></div>}
            {foundation && <div><CheckField label="In das Stiftungsvermögen" checked={item.endowment} onChange={(endowment) => change(index, { endowment })} /></div>}
            {shown.length > 1 && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setItems(items.filter((other) => other !== item))}><XIcon data-icon="inline-start" />Entfernen</Button>}
          </div>
        </div>)}
        {kind === "money" && <Button variant="outline" className="w-fit" onClick={() => setItems([...items, emptyItem()])}><PlusIcon data-icon="inline-start" />Zahlung hinzufügen</Button>}
      </FieldSet>
      {collective && <div className="grid grid-cols-2 gap-3"><TextField label="Zeitraum von" type="date" value={from} onChange={setFrom} /><TextField label="bis" type="date" value={to} onChange={setTo} /></div>}
      {kind === "goods" && <>
        <TextField label="Was wurde gespendet?" value={goods} onChange={setGoods} multiline hint="Mit Alter, Zustand und Kaufpreis" />
        <SelectField label="Herkunft" value={origin} options={[{ value: "private", label: "Aus Privatvermögen" }, { value: "business", label: "Aus einem Betrieb" }, { value: "unknown", label: "Keine Angabe" }]} onChange={setOrigin} />
        <TextField label="Wie wurde der Wert ermittelt?" value={valueBasis} onChange={setValueBasis} multiline />
        <CheckField label="Unterlagen zum Wert liegen vor" checked={documents} onChange={setDocuments} />
      </>}
      {kind === "waiver" && <TextField label="Woher kommt der Anspruch?" value={waiverBasis} onChange={setWaiverBasis} multiline hint="Vertrag, Satzung oder Beschluss, mit Datum" />}
      {options.issuer_type !== "party" && <TextField label="Wofür wird es verwendet?" value={purpose} onChange={setPurpose} multiline hint={options.notice ? "Zweck aus dem Bescheid" : "Zum Beispiel „der Bildung“"} />}
      {options.notice?.kind === "exemption" && <TextField label="Zeitraum im Freistellungsbescheid" value={assessment} onChange={setAssessment} placeholder="z. B. 2023 bis 2025" />}
      {options.issuer_type === "body" && kind !== "goods" && <CheckField label="Es ist kein Mitgliedsbeitrag, dessen Abzug ausgeschlossen ist" checked={noFee} onChange={setNoFee} />}
      {foundation && <CheckField label="Fließt nicht in verbrauchbares Vermögen" checked={notConsumable} onChange={setNotConsumable} />}
    </FieldGroup>
  </BookkeepingDrawer>
}
