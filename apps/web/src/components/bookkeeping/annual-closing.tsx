import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState, type ReactNode } from "react"
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CircleIcon, DownloadIcon, ExternalLinkIcon, MinusIcon, RefreshCwIcon } from "lucide-react"
import { AnnualFormDrawer, type AnnualForm } from "@/components/bookkeeping/annual-forms"
import { EBilanzDrawer } from "@/components/bookkeeping/ebilanz-drawer"
import { ClosingsSection } from "@/components/bookkeeping/closings-section"
import { BookkeepingSelect, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import {
  bookable,
  bookAllProposals,
  bookProposal,
  closingFileUrl,
  draftFileUrl,
  freezeAnnual,
  keyOf,
  saveAnnualItem,
  submissionFileUrl,
  submissionOf,
  type AnnualItem,
  type AnnualPackage,
  type AnnualProposal,
  type AnnualYear,
} from "@/lib/annual-closing"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { annualYearQuery } from "@/lib/closing-queries"
import { queryOptions } from "@/lib/resources"
import { EBILANZ_REPORT, type EBilanzReportKey } from "@/lib/ebilanz"
import { formatDate, formatMinor, formatMonth } from "@/lib/format"
import Link, { useFilters, useSearchParams } from "@/lib/navigation"

const PAGE = "/bookkeeping?tab=closing"
/** Points that are answered in a form of this page. */
const FORMS: Record<string, { form: AnnualForm; label: string }> = {
  shareholder_questions: { form: { kind: "questions", group: "shareholders" }, label: "Fragen beantworten" },
  questions: { form: { kind: "questions", group: "other" }, label: "Fragen beantworten" },
  deferrals: { form: { kind: "deferrals" }, label: "Eintragen" },
  tax_adjustments: { form: { kind: "adjustments" }, label: "Eintragen" },
  prepared: { form: { kind: "resolution" }, label: "Datum eintragen" },
  adopted: { form: { kind: "resolution" }, label: "Beschluss eintragen" },
  euer_lines: { form: { kind: "euer_lines" }, label: "Eintragen" },
  turn_of_year: { form: { kind: "euer_lines" }, label: "Eintragen" },
  partner_split: { form: { kind: "partner_amounts" }, label: "Beträge eintragen" },
}

/** Files kept with an E-Bilanz sent from here. */
const SENT_FILES: Record<string, string> = { "uebermittlung.xml": "Gesendete Datei", "serverantwort.xml": "Antwort des Servers" }

const isAnnualYear = (value: unknown): value is AnnualYear =>
  !!value && typeof value === "object" && "supported" in value && value.supported === true && "items" in value

const ProfileLink = () => <Link href="/settings/company" className="mt-1 block w-fit underline underline-offset-4">Unternehmensprofil öffnen</Link>

type Run = (key: string, work: () => Promise<unknown>, done?: string) => void
type Open = (form: AnnualForm, opener: HTMLElement) => void

/** The guided closing for every covered company; the others keep the plain
 * list of closings. */
export function ClosingTab({ owner }: { owner: BookkeepingOwner }) {
  const params = useSearchParams()
  const filters = useFilters()
  const requested = Number(params.get("year"))
  const wanted = Number.isInteger(requested) && requested >= 1900 && requested <= 9998 ? requested : null
  const last = params.get("ends_on") ?? ""
  const endsOn = wanted !== null && last.startsWith(`${wanted}-`) && /^\d{4}-\d{2}-\d{2}$/.test(last) ? last : null
  const [revision, setRevision] = useState(0)
  const client = useQueryClient()
  const query = annualYearQuery(owner, wanted === null ? null : { year: wanted, ...(endsOn ? { ends_on: endsOn } : {}) })
  const result = useQuery(queryOptions(query))
  const { data = null } = result
  const error = result.error?.message ?? null
  // A save answers with the whole year: show it at once and let the read confirm it.
  const reload = (answer?: unknown) => {
    if (isAnnualYear(answer)) client.setQueryData(query.queryKey, answer)
    else setRevision((value) => value + 1)
    void result.refetch({ cancelRefetch: false })
  }

  const shown = data && (wanted === null || data.year === wanted) && (!endsOn || !data.supported || data.period.to === endsOn) ? data : null
  // Without a company profile nothing changes for the tenant.
  if (shown && !shown.supported && wanted === null)
    return <div className="flex min-w-0 flex-col gap-4">
      {shown.code === "no_profile" ? <Alert><AlertTitle>Unternehmensprofil fehlt</AlertTitle><AlertDescription>{shown.message}<ProfileLink /></AlertDescription></Alert> : <p className="text-sm text-muted-foreground">{shown.message}</p>}
      <ClosingsSection owner={owner} />
    </div>
  return <div className="flex min-w-0 flex-col gap-6">
    <ResourceState loading={!shown && !error} error={shown ? null : error} empty={false} onRetry={() => reload()} emptyTitle="" emptyDescription="">
      {shown && <>
        <header className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold tracking-tight">Jahresabschluss {shown.year}</h2>
            {shown.supported && <p className="text-sm text-muted-foreground">{formatDate(shown.period.from)} bis {formatDate(shown.period.to)}{shown.period.short && ", Rumpfjahr"}</p>}
          </div>
          <div className="flex items-center gap-1">
            <Button variant="outline" size="icon" aria-label={`Jahr ${shown.year - 1}`} onClick={() => filters.replace({ year: String(shown.year - 1), ends_on: null })}><ChevronLeftIcon /></Button>
            <Button variant="outline" size="icon" aria-label={`Jahr ${shown.year + 1}`} onClick={() => filters.replace({ year: String(shown.year + 1), ends_on: null })}><ChevronRightIcon /></Button>
            <Button variant="ghost" size="icon" aria-label="Neu laden" onClick={() => reload()}><RefreshCwIcon /></Button>
          </div>
        </header>
        {shown.supported && !!shown.choices?.length && <Field className="max-w-sm"><FieldLabel>Welches Geschäftsjahr?</FieldLabel>
          <BookkeepingSelect label="Welches Geschäftsjahr?" value={shown.period.to} options={shown.choices.map((day) => ({ value: day, label: `Bis ${formatDate(day)}` }))} onChange={(ends_on) => filters.replace({ year: String(shown.year), ends_on })} /></Field>}
        {error && <Alert variant="destructive"><AlertTitle>Nicht aktualisiert</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
        {shown.supported ? <GuidedClosing key={shown.period.to} data={shown} owner={owner} onChanged={reload} />
          : <Alert><AlertTitle>Für {shown.year} gibt es keinen Abschluss</AlertTitle><AlertDescription>{shown.message}{shown.code === "no_profile" && <ProfileLink />}</AlertDescription></Alert>}
      </>}
    </ResourceState>
    {shown && <Disclosure title="Alle festgehaltenen Stände"><ClosingsSection key={revision} owner={owner} /></Disclosure>}
  </div>
}

function Disclosure({ title, children }: { title: string; children: ReactNode }) {
  return <Collapsible className="flex min-w-0 flex-col gap-3">
    <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group -ml-2 w-fit" />}><ChevronRightIcon data-icon="inline-start" className="transition-transform group-data-panel-open:rotate-90" />{title}</CollapsibleTrigger>
    <CollapsibleContent className="min-w-0">{children}</CollapsibleContent>
  </Collapsible>
}

function GuidedClosing({ data, owner, onChanged }: { data: AnnualYear; owner: BookkeepingOwner; onChanged: (answer?: unknown) => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null)
  const [form, setForm] = useState<{ form: AnnualForm; opener: HTMLElement } | null>(null)
  const [ebilanz, setEBilanz] = useState<{ report: EBilanzReportKey; opener: HTMLElement } | null>(null)
  const run: Run = (key, work, done) => {
    if (busy) return
    setBusy(key)
    setFailed(null)
    void work()
      .then((answer) => { if (done) toast.add({ title: done, type: "success" }); onChanged(answer) })
      .catch((cause: Error) => { setFailed({ key, message: cause.message }); onChanged() })
      .finally(() => setBusy(null))
  }
  const open: Open = (next, opener) => setForm({ form: next, opener })
  const problem = (key: string) => failed?.key === key && <p role="alert" className="text-sm text-destructive">{failed.message}</p>

  const applicable = data.items.filter((item) => item.status !== "not_applicable")
  const settled = applicable.filter((item) => item.status === "done").length
  const next = data.next && data.items.find((item) => item.title === data.next?.title && item.status === "open")
  const nextForm = next && formOf(next, data)
  const { closing } = data
  const valid = !!closing?.current && !closing.archived && closing.status !== "rejected"
  const { signature } = data
  const signed = valid && (!signature || closing.status === "approved_preparation")
  const [yearKey] = useState(() => keyOf(data))
  const packages = valid ? closing.packages : data.packages
  const fileUrl = (name: string) => (valid ? closingFileUrl(closing.id, name) : draftFileUrl(yearKey, name))

  return <>
    <section aria-label="Nächster Schritt" className="flex min-w-0 flex-col gap-3 rounded-xl border bg-muted/40 p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground tabular-nums">{settled} von {applicable.length} Punkten erledigt</p>
        <p className="font-medium">{data.next ? data.next.title : "Alles eingereicht"}</p>
        {data.next?.text && <p className="text-sm text-muted-foreground">{data.next.text}</p>}
      </div>
      {nextForm ? <Button className="shrink-0" onClick={(event) => open(nextForm.form, event.currentTarget)}>{nextForm.label}</Button>
        : data.next && data.next.link !== PAGE && <Button className="shrink-0" render={<Link href={data.next.link} />} nativeButton={false}>Öffnen<ArrowRightIcon data-icon="inline-end" /></Button>}
    </section>

    {!!data.proposals?.length && <BookAll data={data} busy={busy} run={run} problem={problem} />}

    {Object.entries(data.labels.item_groups).map(([group, title]) => {
      const items = data.items.filter((item) => item.group === group)
      return items.length > 0 && <Section key={group} title={title}>
        <ul className="divide-y rounded-xl border bg-background">
          {items.map((item) => <ItemRow key={item.key} item={item} data={data} busy={busy} run={run} open={open} problem={problem} />)}
        </ul>
      </Section>
    })}

    <Section title={signature ? "Festhalten und unterschreiben" : "Festhalten"}>
      <div className="flex min-w-0 flex-col gap-4 rounded-xl border bg-background p-4">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="min-w-0 text-sm">
            {!closing ? "Wenn alle Punkte erledigt sind, hältst du den Stand fest. Er ändert sich danach nicht mehr."
              : signed ? `Version ${closing.version} ist festgehalten${signature ? " und unterschrieben" : ""}.`
                : valid ? `Version ${closing.version} ist festgehalten. ${signature?.text}`
                  : `Version ${closing.version} gilt nicht mehr oder hatte offene Punkte. Halte einen neuen Stand fest.`}
          </p>
          {valid ? !signed && <Button className="shrink-0" onClick={(event) => open({ kind: "sign" }, event.currentTarget)}>{signature?.label} hochladen</Button>
            : <Button className="shrink-0" disabled={!data.accounts_ready || !data.over || busy !== null} onClick={() => run("freeze", () => freezeAnnual(keyOf(data), closing ? `Korrektur Jahresabschluss ${data.year}` : `Jahresabschluss ${data.year}`, closing?.id), "Stand festgehalten")}>
              {busy === "freeze" && <Spinner data-icon="inline-start" aria-hidden />}{closing ? "Neuen Stand festhalten" : "Stand festhalten"}</Button>}
        </div>
        {problem("freeze")}
        <div className="flex min-w-0 flex-col gap-2">
          {!valid && <p className="text-xs text-muted-foreground">Bis dahin sind das Entwürfe.</p>}
          <Files files={data.closing && valid ? data.closing.documents : data.documents} url={fileUrl} />
        </div>
      </div>
    </Section>

    <Section title="Einreichen">
      <ul className="flex min-w-0 flex-col gap-3">
        {packages.map((pack) => <PackageCard key={pack.key} pack={pack} data={data} signed={signed} fileUrl={fileUrl} busy={busy} run={run} open={open} openEBilanz={(report, opener) => setEBilanz({ report, opener })} problem={problem} />)}
      </ul>
    </Section>
    {ebilanz && <EBilanzDrawer owner={owner} yearKey={yearKey} report={ebilanz.report} closing={valid ? { id: closing.id, version: closing.version, signed } : null} opener={ebilanz.opener} onClosed={() => setEBilanz(null)} onSent={() => onChanged()} />}

    {form && <AnnualFormDrawer form={form.form} data={data} owner={owner} opener={form.opener} onClosed={() => setForm(null)} onSaved={onChanged} />}
  </>
}

/** Costs, taxes and reserve depend on each other, so one step books them all. */
function BookAll({ data, busy, run, problem }: Pick<RowProps, "data" | "busy" | "run" | "problem">) {
  const [reason, setReason] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const proposals = data.proposals ?? []
  const ready = proposals.filter(bookable)
  const locked = [...new Set(ready.flatMap((proposal) => proposal.locked_period ?? []))]
  const months = [...new Set(ready.map((proposal) => proposal.date.slice(0, 7)))].sort()
  const wrong = proposals.find((proposal) => proposal.differs)
  const before = data.items.filter((item) => item.before_taxes && item.status === "open").map((item) => item.title)
  const book = (why?: string) => run("book-all", () => bookAllProposals(keyOf(data), ready, why), "Abschlussbuchungen gebucht")
  return <section aria-label="Abschlussbuchungen" className="flex min-w-0 flex-col gap-3 rounded-xl border bg-background p-4">
    <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="font-medium">Abschlussbuchungen</p>
        <p className="text-sm text-muted-foreground">{ready.length
          ? `Bucht ${ready.map((proposal) => proposal.title).join(", ")} und alles, was sich daraus ergibt. ${locked.length ? "Der gesperrte Monat wird dafür geöffnet und gleich wieder gesperrt." : "Der Monat ist danach gesperrt."}`
          : wrong ? `${wrong.title}: ${wrong.note}`
          : before.length ? `Vorher noch erledigen: ${before.join(", ")}.`
          : "Erst die offenen Punkte erledigen, dann lassen sich die Abschlussbuchungen buchen."}</p>
      </div>
      {reason === null && ready.length > 0 && <Button className="shrink-0" disabled={busy !== null} onClick={() => locked.length ? setReason(`Abschlussbuchungen ${data.year}`) : setConfirming(true)}>{busy === "book-all" && <Spinner data-icon="inline-start" aria-hidden />}Alles buchen</Button>}
    </div>
    {reason !== null && <form className="flex max-w-xl flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (reason.trim()) { book(reason.trim()); setReason(null) } }}>
      <Field><FieldLabel htmlFor="book-all-reason">Warum wird {locked.map(formatMonth).join(", ")} noch einmal geöffnet?</FieldLabel><Input id="book-all-reason" autoFocus maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={!reason.trim()}>Buchen</Button><Button type="button" size="sm" variant="ghost" onClick={() => setReason(null)}>Abbrechen</Button></div>
    </form>}
    {problem("book-all")}
    <AlertDialog open={confirming} onOpenChange={setConfirming}><AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>Abschlussbuchungen buchen?</AlertDialogTitle><AlertDialogDescription>Danach {months.length > 1 ? "sind" : "ist"} {months.map(formatMonth).join(", ")} gesperrt.</AlertDialogDescription></AlertDialogHeader>
      <dl className="flex min-w-0 flex-col gap-1 text-sm">{ready.map((proposal) => <div key={proposal.key} className="flex min-w-0 justify-between gap-4"><dt className="min-w-0 break-words text-muted-foreground">{proposal.title}</dt><dd className="shrink-0 tabular-nums">{formatMinor(proposal.amount)}</dd></div>)}</dl>
      <AlertDialogFooter><AlertDialogCancel>Abbrechen</AlertDialogCancel><AlertDialogAction onClick={() => { setConfirming(false); book() }}>Buchen und sperren</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent></AlertDialog>
  </section>
}

function formOf(item: AnnualItem, data: AnnualYear) {
  if (data.kind === "cash") {
    if (item.key === "questions") return { form: { kind: "questions", group: "all" } as AnnualForm, label: "Fragen beantworten" }
    if (item.key === "depreciation" && data.register.open.length) return { form: { kind: "asset_groups" } as AnnualForm, label: "Anlagen zuordnen" }
  } else if (item.key === "accounts" && data.position_options.length)
    return { form: { kind: "account_positions" } as AnnualForm, label: "Konten zuordnen" }
  return FORMS[item.key] ?? null
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section aria-label={title} className="flex min-w-0 flex-col gap-3"><h3 className="text-sm font-medium">{title}</h3>{children}</section>
}

function Files({ files, url }: { files: { name: string; label: string }[]; url: (name: string) => string }) {
  return <div className="flex min-w-0 flex-wrap gap-2">
    {files.map((file) => <Button key={file.name} variant="outline" size="sm" className="h-auto min-h-8 max-w-full whitespace-normal text-left" nativeButton={false} render={<a href={url(file.name)} download={file.name} />}><DownloadIcon data-icon="inline-start" />{file.label}</Button>)}
  </div>
}

const states = {
  open: { label: "Offen", icon: <CircleIcon className="size-4 text-muted-foreground" /> },
  done: { label: "Erledigt", icon: <CheckIcon className="size-4 text-emerald-600 dark:text-emerald-400" /> },
  not_applicable: { label: "Entfällt", icon: <MinusIcon className="size-4 text-muted-foreground" /> },
}

type RowProps = { data: AnnualYear; busy: string | null; run: Run; open: Open; problem: (key: string) => ReactNode }

function ItemRow({ item, data, busy, run, open, problem }: RowProps & { item: AnnualItem }) {
  const [skip, setSkip] = useState<string | null>(null)
  const form = formOf(item, data)
  const proposals = (data.proposals ?? []).filter((proposal) => proposal.item === item.key)
  const save = (status: AnnualItem["status"], reason?: string) =>
    run(item.key, () => saveAnnualItem(keyOf(data), { key: item.key, status, fingerprint: item.fingerprint, ...(reason ? { reason } : {}) }))
  return <li className="min-w-0">
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left outline-none hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <span className="shrink-0">{states[item.status].icon}<span className="sr-only">{states[item.status].label}</span></span>
        <span className="min-w-0 flex-1">
          <span className={item.status === "open" ? "block text-sm font-medium" : "block text-sm"}>{item.title}</span>
          {item.status !== "done" && <span className="block text-sm text-muted-foreground group-data-panel-open:hidden">{item.status === "open" ? <span className="line-clamp-1">{item.missing[0]}</span> : item.reason}</span>}
        </span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0">
        <div className="flex min-w-0 flex-col gap-3 px-4 pb-4 sm:pl-11">
          {item.changed && <p className="text-sm">Die Zahlen haben sich seit deiner Bestätigung geändert.</p>}
          {item.reason && <p className="text-sm text-muted-foreground">{item.reason}</p>}
          {item.missing.length > 0 && <ul className="flex list-disc flex-col gap-1 pl-4 text-sm">{item.missing.map((text) => <li key={text} className="break-words">{text}</li>)}</ul>}
          {item.figures.length > 0 && <dl className="flex max-w-xl flex-col gap-1 text-sm">{item.figures.map((figure) => <div key={figure.label} className="flex min-w-0 justify-between gap-4"><dt className="min-w-0 break-words text-muted-foreground">{figure.label}</dt><dd className="shrink-0 tabular-nums">{figure.text === undefined ? formatMinor(figure.amount) : /^\d{4}-\d{2}-\d{2}$/.test(figure.text) ? formatDate(figure.text) : figure.text}</dd></div>)}</dl>}
          {proposals.map((proposal) => <Proposal key={proposal.key} proposal={proposal} busy={busy} problem={problem} onBook={() => run(proposal.key, () => bookProposal(keyOf(data), proposal.key), "Entwurf angelegt")} />)}
          {problem(item.key)}
          {skip !== null ? <form className="flex max-w-xl flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (skip.trim()) { save("not_applicable", skip.trim()); setSkip(null) } }}>
            <Field><FieldLabel htmlFor={`skip-${item.key}`}>Warum trifft das nicht zu?</FieldLabel><Input id={`skip-${item.key}`} autoFocus maxLength={2000} value={skip} onChange={(event) => setSkip(event.target.value)} /></Field>
            <div className="flex gap-2"><Button type="submit" size="sm" disabled={!skip.trim()}>Speichern</Button><Button type="button" size="sm" variant="ghost" onClick={() => setSkip(null)}>Abbrechen</Button></div>
          </form> : <div className="flex flex-wrap gap-2">
            {form && <Button size="sm" variant={item.status === "open" ? "default" : "outline"} onClick={(event) => open(form.form, event.currentTarget)}>{item.status === "open" ? form.label : "Ändern"}</Button>}
            {!form && item.link !== PAGE && <Button size="sm" variant="outline" nativeButton={false} render={<Link href={item.link} />}>Dort prüfen<ArrowRightIcon data-icon="inline-end" /></Button>}
            {item.check === "person" && (item.status === "open" ? <>
              <Button size="sm" disabled={busy !== null || item.confirmed} onClick={() => save("done")}>{busy === item.key && <Spinner data-icon="inline-start" aria-hidden />}{item.confirmed ? "Bestätigt" : "Geprüft"}</Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setSkip("")}>Trifft nicht zu</Button>
            </> : <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => save("open")}>Wieder öffnen</Button>)}
          </div>}
        </div>
      </CollapsibleContent>
    </Collapsible>
  </li>
}

function Proposal({ proposal, busy, problem, onBook }: { proposal: AnnualProposal; busy: string | null; problem: RowProps["problem"]; onBook: () => void }) {
  return <div className="flex max-w-2xl min-w-0 flex-col gap-2 rounded-lg border p-3">
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <p className="text-sm font-medium">{proposal.title}</p>
      <p className="text-sm tabular-nums">{formatMinor(proposal.amount)}</p>
    </div>
    <p className="text-sm text-muted-foreground">{proposal.debit} an {proposal.credit}, {formatDate(proposal.date)}. {proposal.reason}</p>
    {proposal.note && <p className="text-sm">{proposal.note}</p>}
    {problem(proposal.key)}
    <div className="flex flex-wrap gap-2">
      {proposal.status === "open" && !proposal.replaces && <Button size="sm" disabled={busy !== null} onClick={onBook}>{busy === proposal.key && <Spinner data-icon="inline-start" aria-hidden />}Entwurf anlegen</Button>}
      {proposal.booking_id && <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/bookkeeping?booking=${proposal.booking_id}`} />}>Buchung ansehen</Button>}
      {(proposal.status === "draft" || proposal.locked_period) && <Button size="sm" variant="outline" nativeButton={false} render={<Link href={`/bookkeeping?tab=months&month=${proposal.date.slice(0, 7)}`} />}>Zum Monat<ArrowRightIcon data-icon="inline-end" /></Button>}
    </div>
  </div>
}

function PackageCard({ pack, data, signed, fileUrl, busy, run, open, openEBilanz, problem }: RowProps & { pack: AnnualPackage; signed: boolean; fileUrl: (name: string) => string; openEBilanz: (report: EBilanzReportKey, opener: HTMLElement) => void }) {
  const [skip, setSkip] = useState<string | null>(null)
  const key = `package:${pack.key}`
  const sent = submissionOf(data, pack.key)
  const current = !!sent && sent.closing_id === data.closing?.id
  const status = current ? "Eingereicht" : !pack.needed ? "Entfällt" : pack.ready ? "Bereit" : "Offen"
  const save = (next: "open" | "not_applicable", reason?: string) => run(key, () => saveAnnualItem(keyOf(data), { key, status: next, ...(reason ? { reason } : {}) }))
  const fileLabel = (name: string) => pack.files.find((file) => file.name === name)?.label ?? SENT_FILES[name] ?? name
  // The E-Bilanz has its own page to look at, check and send it. A version
  // frozen before that has only the files for the other program.
  const report = EBILANZ_REPORT[pack.key]
  const own = report ? pack.files.filter((file) => file.name.endsWith(".xbrl")) : pack.files
  const foreign = pack.files.filter((file) => !own.includes(file))
  const record = pack.needed && pack.ready && !current && <Button size="sm" variant={report ? "outline" : "default"} disabled={!signed} onClick={(event) => open({ kind: "submit", pack }, event.currentTarget)}>Einreichung festhalten</Button>
  const older = data.submissions.filter((s) => s.kind === pack.key && s.id !== sent?.id)
  return <li className="flex min-w-0 flex-col gap-3 rounded-xl border bg-background p-4">
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="font-medium">{pack.order}. {pack.title}</p>
        <p className="text-sm text-muted-foreground">An {pack.recipient}{pack.place !== pack.recipient && " über "}{pack.place === pack.recipient ? null : pack.url ? <a href={pack.url} target="_blank" rel="noreferrer" className="underline underline-offset-4">{pack.place}<ExternalLinkIcon className="ml-1 inline size-3" aria-hidden /></a> : pack.place}{pack.due_on && `, bis ${formatDate(pack.due_on)}`}</p>
      </div>
      <Badge variant={current ? "default" : pack.ready ? "secondary" : "outline"}>{status}</Badge>
    </div>
    {!pack.needed && pack.reason && <p className="text-sm text-muted-foreground">{pack.reason}</p>}
    {sent && <div className="flex min-w-0 flex-col gap-2">
      <p className="text-sm">Eingereicht am {formatDate(sent.submitted_on)} mit Version {sent.version}{sent.reference && `, ${sent.reference}`}.{!current && " Es gibt einen neueren Stand."}</p>
      <Files files={sent.files.map((file) => ({ name: file.name, label: fileLabel(file.name) }))} url={(name) => submissionFileUrl(sent.id, name)} />
    </div>}
    {pack.needed && !current && <>
      {pack.missing.length > 0 && <ul className="flex list-disc flex-col gap-1 pl-4 text-sm">{pack.missing.map((text) => <li key={text} className="break-words">{text}</li>)}</ul>}
      <Disclosure title="So geht es">
        <div className="flex min-w-0 flex-col gap-3 text-sm">
          <ol className="flex list-decimal flex-col gap-1 pl-5">{pack.steps.map((step) => <li key={step}>{step}</li>)}</ol>
          <p className="text-muted-foreground">Zugang: {pack.access}{pack.cost && ` Kosten: ${pack.cost}`}{pack.due_basis && (pack.due_on ? ` Frist nach ${pack.due_basis}.` : ` ${pack.due_basis}`)}</p>
        </div>
      </Disclosure>
      {pack.ready && own.length > 0 && <Files files={own} url={fileUrl} />}
      {report && pack.ready && <Disclosure title="Mit einem anderen Programm senden">
        <div className="flex min-w-0 flex-col gap-3 text-sm">
          <p className="text-muted-foreground">Hast du die E-Bilanz anders gesendet, lege hier das Protokoll ab.</p>
          {!data.ebilanz_sending && foreign.length > 0 && <Files files={foreign} url={fileUrl} />}
          <div>{record}</div>
        </div>
      </Disclosure>}
    </>}
    {older.length > 0 && <Disclosure title="Frühere Einreichungen"><ul className="flex min-w-0 flex-col gap-2">{older.map((s) => <li key={s.id} className="flex min-w-0 flex-col gap-2 text-sm"><span>{formatDate(s.submitted_on)}, Version {s.version}</span><Files files={s.files.map((file) => ({ name: file.name, label: fileLabel(file.name) }))} url={(name) => submissionFileUrl(s.id, name)} /></li>)}</ul></Disclosure>}
    {problem(key)}
    {skip !== null ? <form className="flex max-w-xl flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (skip.trim()) { save("not_applicable", skip.trim()); setSkip(null) } }}>
      <Field><FieldLabel htmlFor={`skip-${pack.key}`}>Wo wird das stattdessen gemacht?</FieldLabel><Input id={`skip-${pack.key}`} autoFocus maxLength={2000} value={skip} onChange={(event) => setSkip(event.target.value)} /></Field>
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={!skip.trim()}>Speichern</Button><Button type="button" size="sm" variant="ghost" onClick={() => setSkip(null)}>Abbrechen</Button></div>
    </form> : <div className="flex flex-wrap items-center gap-2 empty:hidden">
      {report && pack.needed && <Button size="sm" variant={pack.ready && !current ? "default" : "outline"} onClick={(event) => openEBilanz(report, event.currentTarget)}>{data.ebilanz_sending && !current ? "Ansehen und senden" : "Ansehen"}</Button>}
      {!report && record}
      {pack.needed && pack.ready && !current && !signed && <span className="text-sm text-muted-foreground">{data.signature ? "Erst festhalten und unterschreiben." : "Erst den Stand festhalten."}</span>}
      {pack.can_skip && pack.needed && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setSkip("")}>Außerhalb erledigen</Button>}
      {pack.can_skip && !pack.needed && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => save("open")}>Wieder öffnen</Button>}
    </div>}
  </li>
}
