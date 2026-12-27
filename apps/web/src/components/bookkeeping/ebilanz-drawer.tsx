import { useQuery } from "@tanstack/react-query"
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react"
import { ChevronRightIcon, DownloadIcon } from "lucide-react"
import { BookkeepingDrawer, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { SetupGuideLink } from "@/components/setup-guide-link"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { closingFileUrl, draftFileUrl, type YearKey } from "@/lib/annual-closing"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { ebilanzQuery } from "@/lib/closing-queries"
import { queryOptions } from "@/lib/resources"
import { checkEBilanz, clearEBilanz, sendEBilanz, type EBilanzReportKey, type EBilanzRow, type EBilanzTransmission, type EBilanzYear } from "@/lib/ebilanz"
import { formatDate, formatDateTime, formatMinor } from "@/lib/format"

const message = (cause: unknown) => (cause instanceof Error ? cause.message : "Das hat nicht geklappt. Lade neu und prüfe den Stand.")
type Closing = { id: string; version: number; signed: boolean }

/** What the E-Bilanz says, whether it is right, and the way to send it. */
export function EBilanzDrawer({ owner, yearKey, report, closing, opener, onClosed, onSent }: {
  owner: BookkeepingOwner
  yearKey: YearKey
  report: EBilanzReportKey
  /** The version that counts, null while nothing current is frozen. */
  closing: Closing | null
  opener: HTMLElement
  onClosed: () => void
  onSent: () => void
}) {
  const { data = null, error: failed, refetch } = useQuery(queryOptions(ebilanzQuery(owner, yearKey, report)))
  const error = failed && message(failed)
  const [busy, setBusy] = useState(false)
  const load = useCallback(async () => { await refetch({ cancelRefetch: false }) }, [refetch])
  const title = report === "opening" ? `E-Bilanz der Eröffnungsbilanz ${yearKey.year}` : `E-Bilanz ${yearKey.year}`
  return <BookkeepingDrawer title={title} description="Vorschau, Prüfung und Versand der E-Bilanz" opener={opener} onClosed={onClosed} busy={busy}>
    <ResourceState loading={!data && !error} error={data ? null : error} empty={false} onRetry={() => void load()} emptyTitle="" emptyDescription="">
      {data && <>
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <p className="min-w-0 text-sm">{data.company.name}<span className="block text-muted-foreground">{report === "opening" ? `Zum ${formatDate(data.period.from)}` : `${formatDate(data.period.from)} bis ${formatDate(data.period.to)}`}, Taxonomie {data.taxonomy}{data.revision === "corrected" && ", berichtigt"}</span></p>
          <Button variant="outline" size="sm" className="w-fit shrink-0" nativeButton={false} render={<a href={closing ? closingFileUrl(closing.id, data.file) : draftFileUrl(yearKey, data.file)} download={data.file} />}><DownloadIcon data-icon="inline-start" />Datei (XBRL)</Button>
        </div>
        <Issues issues={data.issues} />
        <Preview data={data} />
        <Sending yearKey={yearKey} data={data} closing={closing} busy={busy} setBusy={setBusy} reload={load} onSent={onSent} />
      </>}
    </ResourceState>
  </BookkeepingDrawer>
}

function Issues({ issues }: { issues: EBilanzYear["issues"] }) {
  const errors = issues.filter((i) => i.level === "error")
  const hints = issues.filter((i) => i.level !== "error")
  const list = (items: typeof issues) => <ul className="flex list-disc flex-col gap-1 pl-4">{items.map((i) => <li key={i.message} className="break-words">{i.message}</li>)}</ul>
  return <>
    {errors.length > 0 && <Alert variant="destructive"><AlertTitle>{errors.length === 1 ? "Das fehlt noch" : `${errors.length} Punkte fehlen noch`}</AlertTitle><AlertDescription>{list(errors)}</AlertDescription></Alert>}
    {hints.length > 0 && <Alert><AlertTitle>Bitte ansehen</AlertTitle><AlertDescription>{list(hints)}</AlertDescription></Alert>}
  </>
}

function Block({ title, summary, open = false, children }: { title: string; summary?: string; open?: boolean; children: ReactNode }) {
  return <Collapsible defaultOpen={open} className="min-w-0 rounded-xl border bg-background">
    <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-3 rounded-xl px-4 py-3 text-left text-sm font-medium outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" /><span className="min-w-0 flex-1">{title}</span>{summary && <span className="shrink-0 font-normal text-muted-foreground tabular-nums">{summary}</span>}
    </CollapsibleTrigger>
    <CollapsibleContent className="min-w-0 border-t">{children}</CollapsibleContent>
  </Collapsible>
}

function Preview({ data }: { data: EBilanzYear }) {
  return <section aria-label="Vorschau" className="flex min-w-0 flex-col gap-3">
    {data.sections.map((section, index) => <Block key={section.key} title={section.title} open={index === 0}>
      <ul className="divide-y">{section.rows.map((row) => <Row key={row.id} row={row} />)}</ul>
    </Block>)}
    {data.capital.length > 0 && <Block title="Kapital je Gesellschafter">
      <div className="divide-y">{data.capital.map((c) => <Figures key={c.owner} title={c.owner} rows={[["Am Anfang", c.start], ["Anteil am Ergebnis", c.result], ["Einlagen", c.contributions], ["Entnahmen", c.withdrawals], ["Sonstiges", c.other], ["Am Ende", c.end]]} />)}</div>
    </Block>}
    {data.assets.length > 0 && <Block title="Anlagen">
      <div className="divide-y">{data.assets.map((a) => <Figures key={a.id} title={a.label} rows={[["Anschaffung am Anfang", a.cost_start], ["Zugänge", a.additions], ["Abgänge", a.disposals], ["Abschreibung gesamt", a.depreciation], ["Buchwert am Ende", a.end]]} />)}</div>
    </Block>}
    {data.transfers.length > 0 && <Block title="Abweichungen zur Steuerbilanz">
      <div className="divide-y">{data.transfers.map((t) => <Figures key={t.id} title={t.label} rows={[["Dieses Jahr", t.current], ["Aus Vorjahren", t.earlier]]} />)}</div>
    </Block>}
  </section>
}

function Row({ row }: { row: EBilanzRow }) {
  const differs = row.tax_amount !== null && row.tax_amount !== row.amount
  const line = <>
    <span className={row.total ? "min-w-0 flex-1 break-words font-medium" : "min-w-0 flex-1 break-words"}>{row.label}
      {(row.previous !== null || differs) && <span className="block text-xs font-normal text-muted-foreground tabular-nums">{[row.previous !== null && `Vorjahr ${formatMinor(row.previous)}`, differs && `Steuerbilanz ${formatMinor(row.tax_amount ?? 0)}`].filter(Boolean).join(", ")}</span>}
    </span>
    <span className={row.total ? "shrink-0 font-medium tabular-nums" : "shrink-0 tabular-nums"}>{formatMinor(row.amount)}</span>
  </>
  const indent = { paddingLeft: `${1 + Math.min(row.depth, 6) * 0.625}rem` }
  if (!row.accounts.length) return <li className="flex min-w-0 gap-3 py-2 pr-4 text-sm" style={indent}><span className="size-4 shrink-0" aria-hidden />{line}</li>
  return <li className="min-w-0 text-sm"><Collapsible>
    <CollapsibleTrigger style={indent} className="group flex w-full min-w-0 gap-3 py-2 pr-4 text-left outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"><ChevronRightIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />{line}</CollapsibleTrigger>
    <CollapsibleContent><ul className="flex flex-col gap-1 pr-4 pb-2 text-muted-foreground" style={indent}>
      {row.accounts.map((a) => <li key={`${a.number}-${a.name}`} className="flex min-w-0 gap-3 pl-7"><span className="min-w-0 flex-1 break-words">{a.number} {a.name}</span><span className="shrink-0 tabular-nums">{formatMinor(a.amount)}</span></li>)}
    </ul></CollapsibleContent>
  </Collapsible></li>
}

function Figures({ title, rows }: { title: string; rows: [string, number][] }) {
  return <div className="flex min-w-0 flex-col gap-1 px-4 py-3 text-sm">
    <p className="break-words font-medium">{title}</p>
    <dl className="flex flex-col gap-1">{rows.map(([label, amount]) => <div key={label} className="flex justify-between gap-4"><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{formatMinor(amount)}</dd></div>)}</dl>
  </div>
}

type Result = { good: boolean; title: string; text: string; messages: string[] }
const TITLE: Record<EBilanzTransmission["state"], string> = {
  sending: "Wird gesendet",
  accepted: "Angekommen",
  failed: "Nicht gesendet",
  refused: "Abgelehnt",
  unclear: "Unklar, ob sie angekommen ist",
  not_arrived: "Nicht angekommen",
}

function Sending({ yearKey, data, closing, busy, setBusy, reload, onSent }: { yearKey: YearKey; data: EBilanzYear; closing: Closing | null; busy: boolean; setBusy: (busy: boolean) => void; reload: () => Promise<void>; onSent: () => void }) {
  const id = useId()
  const [working, setWorking] = useState<"check" | "test" | "real" | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [certificate, setCertificate] = useState<File | null>(null)
  const [pin, setPin] = useState("")
  const [confirm, setConfirm] = useState(false)
  const answer = useRef<HTMLDivElement>(null)
  useEffect(() => { if (result) answer.current?.scrollIntoView({ block: "nearest" }) }, [result])
  const own = data.transmissions.filter((t) => t.report === data.report)
  const stuck = own.find((t) => !t.test && (t.state === "sending" || (t.state === "unclear" && !t.recorded)))
  const sent = own.find((t) => !t.test && t.state === "accepted" && t.closing_id === closing?.id)

  async function run(kind: "check" | "test" | "real", work: () => Promise<Result>) {
    setWorking(kind)
    setBusy(true)
    setResult(null)
    try {
      setResult(await work())
    } catch (cause) {
      setResult({ good: false, title: "Das hat nicht geklappt", text: message(cause), messages: [] })
    } finally {
      await reload()
      setWorking(null)
      setBusy(false)
      if (kind === "real") onSent()
    }
  }
  const check = () => run("check", async () => {
    const r = await checkEBilanz(yearKey, data.report)
    return { good: r.valid !== false, title: r.valid === null ? "Amtliche Prüfung fehlt" : r.valid ? "Prüfung bestanden" : "Prüfung nicht bestanden", text: r.text, messages: r.messages.map((m) => m.text) }
  })
  const send = (real: boolean) => {
    if (!closing || !certificate || !pin) return
    void run(real ? "real" : "test", async () => {
      try {
        const { transmission: t, note } = await sendEBilanz(closing.id, data.report, { certificate, pin, real })
        const good = t.state === "accepted"
        return {
          good,
          title: good && t.test ? "Testsendung angekommen" : TITLE[t.state],
          text: [good && t.test ? "Der Test hat geklappt. Beim Finanzamt gilt er nicht als Abgabe." : t.text, t.ticket && `Ticket ${t.ticket}.`, note].filter(Boolean).join(" "),
          messages: t.messages.map((m) => m.text),
        }
      } finally {
        // After a real one the PIN is not needed again.
        if (real) setPin("")
      }
    })
  }
  const submit = (event: FormEvent) => { event.preventDefault(); if (ready) send(false) }
  const ready = !!closing && !!certificate && !!pin && data.valid && !busy

  return <section aria-label="Prüfen und senden" className="flex min-w-0 flex-col gap-4 rounded-xl border p-4">
    <h3 className="font-medium">Prüfen und senden</h3>
    {!data.sending.ready ? <div className="flex flex-col gap-2 text-sm">
      <p>{data.valid ? "Die Prüfung in OpenFibu ist ohne Fehler. Es fehlt nur die amtliche Prüfung, sie ist auf diesem Server nicht eingerichtet, ebenso das Senden." : "Erst die offenen Punkte oben klären. Die amtliche Prüfung und das Senden sind auf diesem Server nicht eingerichtet."}</p>
      <p>Lade die XBRL-Datei herunter und sende sie mit einem Programm, das E-Bilanzen übermittelt, oder gib sie der Steuerberatung. Lege das Protokoll danach beim Jahresabschluss ab. <SetupGuideLink page="e-bilanz#eric-einrichten" /></p>
      <ul className="flex list-disc flex-col gap-1 pl-4 text-muted-foreground">{data.sending.missing.map((text) => <li key={text}>{text}</li>)}</ul>
    </div> : <>
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="min-w-0 text-sm text-muted-foreground">{data.valid ? "Das Prüfprogramm der Finanzverwaltung prüft die Datei. Dabei wird nichts gesendet." : "Erst die offenen Punkte oben klären."}</p>
        <Button variant="outline" className="shrink-0" disabled={!data.valid || busy} onClick={() => void check()}>{working === "check" && <Spinner data-icon="inline-start" aria-hidden />}Prüfen</Button>
      </div>
      {sent ? <p className="text-sm">{sent.recorded ? "Diese Version ist beim Finanzamt. Das Protokoll liegt bei den Belegen." : "Diese Version ist beim Finanzamt. Halte die Einreichung noch von Hand fest."}</p>
        : !closing ? <p className="text-sm text-muted-foreground">Zum Senden zuerst den Stand festhalten.</p>
          : <form className="flex min-w-0 flex-col gap-4 border-t pt-4" onSubmit={submit}>
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <Field><FieldLabel htmlFor={`${id}-certificate`}>ELSTER-Zertifikat (.pfx)</FieldLabel><Input id={`${id}-certificate`} type="file" accept=".pfx,.p12" disabled={busy} onChange={(event) => setCertificate(event.target.files?.[0] ?? null)} /></Field>
              <Field><FieldLabel htmlFor={`${id}-pin`}>PIN des Zertifikats</FieldLabel><Input id={`${id}-pin`} type="password" autoComplete="off" maxLength={64} disabled={busy} value={pin} onChange={(event) => setPin(event.target.value)} /></Field>
            </div>
            <FieldDescription>Zertifikat und PIN werden nur für diese Sendung verwendet und nicht gespeichert.</FieldDescription>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="outline" disabled={!ready}>{working === "test" && <Spinner data-icon="inline-start" aria-hidden />}Test senden</Button>
              <Button type="button" disabled={!ready || !closing.signed || !!stuck} onClick={() => setConfirm(true)}>{working === "real" && <Spinner data-icon="inline-start" aria-hidden />}An das Finanzamt senden</Button>
            </div>
            {!closing.signed && <p className="text-sm text-muted-foreground">Echt senden geht erst mit dem unterschriebenen Abschluss.</p>}
          </form>}
    </>}
    <div ref={answer} aria-live="polite" className="empty:hidden">
      {result && <Alert variant={result.good ? "default" : "destructive"}><AlertTitle>{result.title}</AlertTitle><AlertDescription>
        {result.text && <p className="break-words">{result.text}</p>}
        {result.messages.length > 0 && <ul className="flex list-disc flex-col gap-1 pl-4">{result.messages.map((text, index) => <li key={index} className="break-words">{text}</li>)}</ul>}
      </AlertDescription></Alert>}
    </div>
    {own.length > 0 && <div className="flex min-w-0 flex-col gap-2 border-t pt-4">
      <h4 className="text-sm font-medium">Bisher gesendet</h4>
      <ul className="flex min-w-0 flex-col gap-3">{own.toReversed().map((t) => <Sent key={t.id} yearKey={yearKey} transmission={t} busy={busy} reload={reload} onSent={onSent} />)}</ul>
    </div>}
    <AlertDialog open={confirm} onOpenChange={setConfirm}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>E-Bilanz jetzt an das Finanzamt senden?</AlertDialogTitle><AlertDialogDescription>Version {closing?.version} für {data.company.name} geht echt an das Finanzamt. Zurückholen geht nicht, nur eine berichtigte E-Bilanz senden.</AlertDialogDescription></AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Abbrechen</AlertDialogCancel><AlertDialogAction onClick={() => { setConfirm(false); send(true) }}>Jetzt senden</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </section>
}

function Sent({ yearKey, transmission: t, busy, reload, onSent }: { yearKey: YearKey; transmission: EBilanzTransmission; busy: boolean; reload: () => Promise<void>; onSent: () => void }) {
  const id = useId()
  const [reason, setReason] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (!reason?.trim() || saving) return
    setSaving(true)
    try {
      await clearEBilanz(yearKey, t.id, reason.trim())
      setReason(null)
      await reload()
      onSent()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setSaving(false)
    }
  }
  return <li className="flex min-w-0 flex-col gap-2 text-sm">
    <div className="flex min-w-0 flex-wrap items-center gap-2"><Badge variant={t.state === "accepted" ? "secondary" : t.state === "unclear" || t.state === "refused" ? "destructive" : "outline"}>{TITLE[t.state]}</Badge><span className="tabular-nums">{formatDateTime(t.started_at)}, {t.test ? "Test" : "echt"}, Version {t.closing_version}</span></div>
    {(t.text || t.ticket) && <p className="break-words text-muted-foreground">{t.text}{t.ticket && ` Ticket ${t.ticket}`}</p>}
    {t.reason && <p className="break-words text-muted-foreground">{t.reason}</p>}
    {t.state === "unclear" && !t.test && !t.recorded && (reason === null ? <>
      <p>Sende nicht noch einmal. Frage beim Finanzamt nach, ob die E-Bilanz da ist. Ist sie da, halte die Einreichung von Hand fest.</p>
      <Button size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => setReason("")}>Sie ist nicht angekommen</Button>
    </> : <form className="flex max-w-xl flex-col gap-3" onSubmit={(event) => void save(event)}>
      <Field><FieldLabel htmlFor={`${id}-reason`}>Woher weißt du das?</FieldLabel><Input id={`${id}-reason`} autoFocus maxLength={2000} placeholder="Auskunft vom Finanzamt am …" value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={!reason.trim() || saving}>{saving && <Spinner data-icon="inline-start" aria-hidden />}Speichern</Button><Button type="button" size="sm" variant="ghost" onClick={() => setReason(null)}>Abbrechen</Button></div>
    </form>)}
  </li>
}
