"use client"

import { useEffect, useId, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { toast } from "@/components/ui/toast"
import { BookkeepingDrawer } from "@/components/bookkeeping/bookkeeping-shared"
import type { AppropriationInput, AppropriationRecord, ChurchRate, Proposal } from "@/lib/appropriations"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { listEvidenceDocuments, type EvidenceDocument } from "@/lib/closings"
import { parseDocumentAmount } from "@/lib/documents"
import { formatDate, formatMinor } from "@/lib/format"
import Link from "@/lib/navigation"
import { Amounts, Findings, PlannedBookings } from "./appropriation-shared"

type Form = Record<string, string>
const churchRates = [{ value: "", label: "Noch nicht abgefragt" }, { value: "0", label: "Keine" }, { value: "8", label: "8 %" }, { value: "9", label: "9 %" }]
const text = (minor: number) => minor ? (minor / 10000).toFixed(2).replace(".", ",") : ""

/** Proposal, check, booking. Only what the server checked last can be booked. */
export function AppropriationDrawer({ owner, proposal, opener, onClosed, onDone }: { owner: BookkeepingOwner; proposal: Proposal; opener: HTMLElement; onClosed: () => void; onDone: () => void }) {
  const id = useId()
  const year = proposal.fiscal_year.year
  const [form, setForm] = useState<Form>(() => Object.fromEntries(proposal.reserves.map((line) => [`add:${line.key}`, text(line.add)])))
  const [ownShares, setOwnShares] = useState(false)
  const [credit, setCredit] = useState(false)
  const [document, setDocument] = useState<EvidenceDocument | null>(null)
  const [documents, setDocuments] = useState<EvidenceDocument[] | null>(null)
  const [checked, setChecked] = useState<{ input: string; body: AppropriationInput; key: string; result: Proposal } | null>(null)
  const [busy, setBusy] = useState<"check" | "book" | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const action = useRef<AbortController | null>(null)
  useEffect(() => () => action.current?.abort(), [])
  useEffect(() => {
    const controller = new AbortController()
    void listEvidenceDocuments(AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]))
      .then((items) => { if (!controller.signal.aborted) setDocuments(items) })
      .catch(() => { if (!controller.signal.aborted) setDocuments([]) })
    return () => controller.abort()
  }, [])

  // The answer stands below the form.
  const answer = useRef<HTMLElement | null>(null)
  useEffect(() => { if (checked) answer.current?.scrollIntoView({ block: "nearest" }) }, [checked])

  const reserves = proposal.reserves.filter((line) => line.can_add || (line.can_release && line.balance > 0))
  const partners = proposal.partners.filter((line) => line.partner_id)
  const distribution = proposal.distribution.possible
  const generalPartners = proposal.general_partners_share_possible
  const cents = (key: string) => parseDocumentAmount(form[key] ?? "")
  const invalid = (key: string) => { const value = cents(key); return value === undefined || (value !== null && value < 0 && !key.includes("share")) }
  const euro = (key: string) => (cents(key) ?? 0) / 100
  const fields = [
    ...reserves.flatMap((line) => [`add:${line.key}`, `release:${line.key}`]),
    ...partners.flatMap((line) => [`advance:${line.partner_id}`, ...(ownShares ? [`share:${line.partner_id}`] : [])]),
    ...(distribution ? ["distribution"] : []),
    ...(generalPartners ? ["general_partners_share"] : []),
  ]
  const problem = fields.some(invalid)
  const churchOwners = distribution && euro("distribution") > 0 ? proposal.distribution.church_owners : []
  const dated = distribution || reserves.some((line) => line.key === "other")
  const body: AppropriationInput = {
    year,
    reserves: reserves.map((line) => ({ key: line.key, add: euro(`add:${line.key}`), release: euro(`release:${line.key}`) })),
    ...(partners.length > 1 ? { advances: partners.filter((line) => euro(`advance:${line.partner_id}`)).map((line) => ({ partner_id: line.partner_id!, amount: euro(`advance:${line.partner_id}`) })) } : {}),
    ...(ownShares ? { shares: partners.map((line) => ({ partner_id: line.partner_id!, amount: euro(`share:${line.partner_id}`) })) } : {}),
    ...(generalPartners ? { general_partners_share: euro("general_partners_share") } : {}),
    ...(distribution ? { distribution: euro("distribution"), credit_to_shares: credit } : {}),
    ...(churchOwners.length ? { church_tax: churchOwners.filter((owner) => form[`church:${owner.partner_id}`]).map((owner) => {
      const rate = Number(form[`church:${owner.partner_id}`]) as ChurchRate
      return { partner_id: owner.partner_id, rate, ...(rate ? { community: form[`community:${owner.partner_id}`]?.trim() ?? "" } : {}) }
    }) } : {}),
    ...(dated ? { resolved_on: form.resolved_on || null, payout_on: form.payout_on || null } : {}),
  }
  const input = JSON.stringify(body)
  const current = checked?.input === input ? checked : null
  const set = (key: string, value: string) => { setForm((before) => ({ ...before, [key]: value })); setError(null) }

  async function run(kind: "check" | "book") {
    if (action.current) return
    const controller = new AbortController(); action.current = controller
    const signal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    setBusy(kind); setError(null)
    try {
      if (kind === "check") {
        const result = await bookkeepingRequest<Proposal>(owner, "/v1/appropriations/preview", signal(), "POST", body)
        setChecked({ input, body, key: crypto.randomUUID(), result })
      } else if (current) {
        const request = { ...current.body, expected_fingerprint: current.result.fingerprint, idempotency_key: current.key, ...(document ? { document_id: document.id } : {}) }
        const record = await bookkeepingRequest<AppropriationRecord>(owner, "/v1/appropriations", signal(), "POST", request)
          // A lost answer is not a failed booking: the key names the record.
          .catch(async (cause: unknown) => bookkeepingRequest<AppropriationRecord>(owner, `/v1/appropriations/${current.key}`, signal()).catch(() => { throw cause }))
        if (record.id !== current.key) throw new Error("unconfirmed")
        setDone(true); onDone()
        toast.add({ title: `Ergebnis ${year} gebucht`, description: record.bookings.length ? "Die Buchungen stehen als Entwurf im Journal." : "Es war nichts zu buchen.", type: "success" })
      }
    } catch (cause) { if (!controller.signal.aborted) setError(bookkeepingError(cause)) }
    finally { action.current = null; if (!controller.signal.aborted) setBusy(null) }
  }

  const money = (key: string, label: string, hint?: string) => <Field data-invalid={invalid(key) || undefined}>
    <FieldLabel htmlFor={`${id}-${key}`}>{label}</FieldLabel>
    <Input id={`${id}-${key}`} inputMode="decimal" placeholder="0,00" className="tabular-nums" disabled={!!busy || done} aria-invalid={invalid(key) || undefined} value={form[key] ?? ""} onChange={(event) => set(key, event.target.value)} />
    {invalid(key) ? <FieldError>Betrag wie 1234,56 eingeben.</FieldError> : hint && <FieldDescription>{hint}</FieldDescription>}
  </Field>
  const result = current?.result
  return <BookkeepingDrawer title={`Ergebnis ${year} verwenden`} description="Beträge festlegen, prüfen und buchen." opener={opener} onClosed={onClosed} busy={!!busy} dirty={!done && !!checked} closed={done}
    footer={<>
      <Button variant={result?.can_book ? "outline" : "default"} disabled={!!busy || problem || done || !!current} onClick={() => void run("check")}>{busy === "check" && <Spinner data-icon="inline-start" />}Prüfen</Button>
      <Button disabled={!!busy || done || !result?.can_book} onClick={() => void run("book")}>{busy === "book" && <Spinner data-icon="inline-start" />}Buchen</Button>
    </>}>
    {error && <Alert variant="destructive"><AlertTitle>Nicht bestätigt</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
    <Amounts rows={[["Ergebnis", proposal.figures.result], ["Noch frei", proposal.figures.available]]} />
    {reserves.map((line) => <FieldSet key={line.key}>
      <FieldLegend>{line.label}</FieldLegend>
      <FieldDescription>Bestand {formatMinor(line.balance)}.{line.required > 0 && ` Pflicht sind ${formatMinor(line.required)} (${line.basis}).`}</FieldDescription>
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        {line.can_add && money(`add:${line.key}`, "Einstellen")}
        {line.can_release && line.balance > 0 && money(`release:${line.key}`, "Entnehmen")}
      </FieldGroup>
    </FieldSet>)}
    {partners.length > 1 && <FieldSet>
      <FieldLegend>Vorabvergütung</FieldLegend>
      <FieldDescription>Vereinbarte Beträge, die vor der Verteilung abgehen.</FieldDescription>
      <FieldGroup className="grid gap-4 sm:grid-cols-2">{partners.map((line) => <div key={line.partner_id}>{money(`advance:${line.partner_id}`, line.name)}</div>)}</FieldGroup>
      <Field orientation="horizontal"><Switch id={`${id}-own`} checked={ownShares} disabled={!!busy || done} onCheckedChange={(next) => { setOwnShares(next); if (next) setForm((before) => ({ ...Object.fromEntries(partners.map((line) => [`share:${line.partner_id}`, text(line.share)])), ...before })) }} /><FieldLabel htmlFor={`${id}-own`}>Anteile selbst eintragen</FieldLabel></Field>
      {ownShares && <FieldGroup className="grid gap-4 sm:grid-cols-2">{partners.map((line) => <div key={line.partner_id}>{money(`share:${line.partner_id}`, `Anteil ${line.name}`)}</div>)}</FieldGroup>}
    </FieldSet>}
    {generalPartners && money("general_partners_share", "Anteil der persönlich haftenden Gesellschafter", "Ein Verlust mit Minus davor.")}
    {dated && <FieldSet>
      <FieldLegend>{distribution ? "Ausschüttung" : "Beschluss"}</FieldLegend>
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        {distribution && money("distribution", "Betrag vor Steuer", `Frei sind ${formatMinor(result?.figures.max_distribution ?? proposal.figures.max_distribution)}.`)}
        <Field><FieldLabel htmlFor={`${id}-resolved`}>Tag des Beschlusses</FieldLabel><Input id={`${id}-resolved`} type="date" disabled={!!busy || done} value={form.resolved_on ?? ""} onChange={(event) => set("resolved_on", event.target.value)} /></Field>
        {distribution && <Field><FieldLabel htmlFor={`${id}-payout`}>Tag der Auszahlung</FieldLabel><Input id={`${id}-payout`} type="date" disabled={!!busy || done} value={form.payout_on ?? ""} onChange={(event) => set("payout_on", event.target.value)} /></Field>}
      </FieldGroup>
      {proposal.distribution.credit_to_shares_possible && <Field orientation="horizontal"><Switch id={`${id}-credit`} checked={credit} disabled={!!busy || done} onCheckedChange={setCredit} /><FieldLabel htmlFor={`${id}-credit`}>Dem Geschäftsguthaben gutschreiben</FieldLabel></Field>}
    </FieldSet>}
    {churchOwners.length > 0 && <FieldSet>
      <FieldLegend>Kirchensteuer</FieldLegend>
      <FieldDescription>Den Satz nennt das Bundeszentralamt für Steuern auf Abfrage.</FieldDescription>
      {churchOwners.map((owner) => {
        const key = `church:${owner.partner_id}`
        return <FieldGroup key={owner.partner_id} className="grid gap-4 sm:grid-cols-2">
          <Field><FieldLabel htmlFor={`${id}-${key}`}>{owner.name}</FieldLabel>
            <Select items={churchRates} value={form[key] ?? ""} disabled={!!busy || done} onValueChange={(next) => set(key, next ?? "")}>
              <SelectTrigger id={`${id}-${key}`} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{churchRates.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
            </Select></Field>
          {Number(form[key]) > 0 && <Field><FieldLabel htmlFor={`${id}-community:${owner.partner_id}`}>Religionsgemeinschaft</FieldLabel><Input id={`${id}-community:${owner.partner_id}`} maxLength={100} disabled={!!busy || done} value={form[`community:${owner.partner_id}`] ?? ""} onChange={(event) => set(`community:${owner.partner_id}`, event.target.value)} /></Field>}
        </FieldGroup>
      })}
    </FieldSet>}
    <Field>
      <FieldLabel htmlFor={`${id}-document`}>Beschluss als Beleg</FieldLabel>
      <Combobox items={documents ?? []} value={document} disabled={!!busy || done || !documents} onValueChange={setDocument}
        itemToStringValue={(item) => item.id} itemToStringLabel={(item) => `${item.number} ${item.filename}`} isItemEqualToValue={(a, b) => a.id === b.id}
        filter={(item, query) => `${item.number} ${item.filename} ${item.info} ${formatDate(item.date)}`.toLocaleLowerCase("de-DE").includes(query.toLocaleLowerCase("de-DE"))}>
        <ComboboxInput id={`${id}-document`} placeholder={documents ? "Belegnummer oder Dateiname" : "Belege werden geladen"} showClear />
        <ComboboxContent>
          <ComboboxEmpty>Kein Beleg gefunden.</ComboboxEmpty>
          <ComboboxList>{(item: EvidenceDocument) => <ComboboxItem key={item.id} value={item}><span className="flex min-w-0 flex-col"><span className="break-all">{item.filename}</span><span className="text-xs text-muted-foreground tabular-nums">{item.number}, {formatDate(item.date)}</span></span></ComboboxItem>}</ComboboxList>
        </ComboboxContent>
      </Combobox>
      <FieldDescription>Nötig, damit du den Monat sperren kannst. Neue Belege lädst du unter <Link href="/documents" className="underline underline-offset-4">Belege</Link> hoch.</FieldDescription>
    </Field>
    {result ? <section ref={answer} className="flex min-w-0 flex-col gap-3" aria-label="Ergebnis der Prüfung" aria-live="polite">
      <h3 className="font-medium">{result.can_book ? "Das wird gebucht" : "Ergebnis der Prüfung"}</h3>
      <Findings blockers={result.blockers} warnings={result.warnings} />
      {result.can_book && (result.bookings.length > 0 ? <PlannedBookings bookings={result.bookings} /> : <p className="text-sm text-muted-foreground">Keine Buchung nötig. Das Ergebnis wird vorgetragen.</p>)}
      {result.can_book && result.distribution.recipients.length > 0 && <>
        <Amounts rows={[["Ausschüttung", result.distribution.amount], ["Kapitalertragsteuer", -result.distribution.capital_gains_tax], ["Solidaritätszuschlag", -result.distribution.solidarity], ...(result.distribution.church_tax ? [["Kirchensteuer", -result.distribution.church_tax] as [string, number]] : [])]} total={["Auszahlung", result.distribution.net]} />
        {result.distribution.remittance && <p className="text-sm text-muted-foreground">{formatMinor(result.distribution.remittance.amount)} Steuer bis {formatDate(result.distribution.remittance.due_on)} anmelden und abführen.</p>}
      </>}
      {result.can_book && result.mode !== "owner" && result.mode !== "partners" && <Amounts rows={[["Vortrag ins nächste Jahr", result.figures.carry_after]]} />}
    </section> : checked && <p className="text-sm text-muted-foreground">Die Angaben haben sich geändert. Bitte neu prüfen.</p>}
  </BookkeepingDrawer>
}

