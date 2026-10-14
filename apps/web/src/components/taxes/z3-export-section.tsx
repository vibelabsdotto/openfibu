"use client"

import { useEffect, useRef, useState } from "react"
import { AlertCircleIcon, CalendarRangeIcon, DownloadIcon, FileJsonIcon, ShieldAlertIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { readZ3Export, taxReportError } from "@/lib/tax-reports"
import { ReportSession } from "./report-session"

export function Z3ExportSection({ userId }: { userId: string }) {
  return <ReportSession userId={userId}>{(owner) => <Z3ExportView owner={owner} />}</ReportSession>
}

const facts = [
  { icon: CalendarRangeIcon, title: "Alle Jahre, ganzer Mandant", text: "Der Export enthält immer den aktuellen Gesamtbestand. Eine Auswahl nach Zeitraum oder Stichtag gibt es nicht, auch die Jahreswahl der EÜR gilt hier nicht." },
  { icon: FileJsonIcon, title: "Inhalt", text: "Daten- und Feldbeschreibungen, Stammdaten mit Historie, Journal, Audit-Ereignisse, Beziehungen, Originalbelege und ein Manifest mit SHA-256-Prüfsummen." },
  { icon: ShieldAlertIcon, title: "Vertraulich", text: "Bewahre die Datei geschützt auf und gib sie nur an berechtigte Empfänger weiter. Sie ist kein Systembackup und keine Übermittlung an eine Behörde." },
]

function Z3ExportView({ owner }: { owner: BookkeepingOwner }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [download, setDownload] = useState<string | null>(null)
  const pending = useRef<AbortController | null>(null)
  const objectUrl = useRef<string | null>(null)
  useEffect(() => () => {
    pending.current?.abort()
    pending.current = null
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
  }, [])

  async function exportBundle() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    const timeout = setTimeout(() => controller.abort(), 120000)
    setBusy(true)
    setError(null)
    setDownload(null)
    try {
      const result = await readZ3Export(owner, controller.signal)
      await currentBookkeepingOwner(owner.userId, owner, controller.signal)
      controller.signal.throwIfAborted()
      if (pending.current !== controller) return
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
      objectUrl.current = URL.createObjectURL(result.blob)
      const link = document.createElement("a")
      link.href = objectUrl.current
      link.download = result.filename
      document.body.appendChild(link)
      link.click()
      link.remove()
      setDownload(result.filename)
    } catch (cause) {
      if (pending.current === controller) setError(taxReportError(cause))
    } finally {
      clearTimeout(timeout)
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }

  return <section className="flex min-w-0 flex-col gap-5" aria-labelledby="z3-title">
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle><h2 id="z3-title">Datenexport für die Betriebsprüfung</h2></CardTitle>
        <CardDescription>Fordert das Finanzamt bei einer Außenprüfung deine Daten an (Datenträgerüberlassung nach GoBD, Z3), lädst du hier alle Buchhaltungsdaten samt Originalbelegen als eine JSON-Datei herunter.</CardDescription>
      </CardHeader>
      <CardContent>
        <ItemGroup className="gap-2">{facts.map((fact) => <Item key={fact.title} variant="muted" size="sm" className="items-start">
          <ItemMedia variant="icon"><fact.icon /></ItemMedia>
          <ItemContent className="min-w-0"><ItemTitle>{fact.title}</ItemTitle><ItemDescription className="line-clamp-none">{fact.text}</ItemDescription></ItemContent>
        </Item>)}</ItemGroup>
      </CardContent>
      <CardFooter className="flex-col items-start gap-2">
        <Button className="h-auto min-h-9 w-fit max-w-full whitespace-normal" disabled={busy} onClick={() => void exportBundle()}>
          {busy ? <Spinner data-icon="inline-start" aria-hidden /> : <DownloadIcon data-icon="inline-start" />}{busy ? "Export wird erstellt und geprüft …" : "Z3-Export herunterladen"}
        </Button>
        {busy && <p role="status" className="text-sm text-muted-foreground">Mit vielen Belegen kann das einige Minuten dauern. Lass diese Seite so lange geöffnet.</p>}
        {download && <p role="status" className="break-all text-sm">Download gestartet: {download}</p>}
      </CardFooter>
    </Card>
    {error && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Z3-Export fehlgeschlagen</AlertTitle><AlertDescription>{error} Es wurde nichts heruntergeladen.<Button variant="outline" className="mt-2 w-fit" disabled={busy} onClick={() => void exportBundle()}>Erneut versuchen</Button></AlertDescription></Alert>}
  </section>
}
