"use client"

import { useEffect, useRef, useState } from "react"
import { AlertCircleIcon, DownloadIcon, InfoIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import { currentBookkeepingOwner, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { readZ3Export, taxReportError } from "@/lib/tax-reports"
import { ReportSession } from "./report-session"

export function Z3ExportSection({ userId }: { userId: string }) {
  return <ReportSession userId={userId}>{(owner) => <Z3ExportView owner={owner} />}</ReportSession>
}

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
    <header className="flex flex-col gap-2"><h2 id="z3-title" className="text-lg font-semibold">Z3-Export</h2><p className="text-sm text-muted-foreground">Fachdaten und Originalnachweise zur Prüfung herunterladen.</p></header>
    <Alert><InfoIcon /><AlertTitle>Gesamter Mandantenbestand</AlertTitle><AlertDescription>Die API exportiert den aktuellen Datenstand des angemeldeten Mandanten über alle Jahre. Eine Zeitraum- oder Stichtagsauswahl wird nicht unterstützt. Die Jahreswahl der EÜR begrenzt diesen Export nicht.</AlertDescription></Alert>
    <Card className="min-w-0">
      <CardHeader><CardTitle>GoBD-Z3-Bundle als JSON</CardTitle><CardDescription>Enthält Daten- und Feldbeschreibungen, Stammdaten samt Historie, Journal, Audit-Ereignisse, Beziehungen, Originalbelege und ein Manifest mit SHA-256-Prüfsummen.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">Der Export enthält vertrauliche Geschäftsdaten. Bewahre die Datei geschützt auf und gib sie nur an berechtigte Empfänger weiter. Dies ist ein Fachprüfungsexport, kein Systembackup und keine Übermittlung an eine Behörde.</p>
        <Button className="h-auto min-h-9 w-fit max-w-full whitespace-normal" disabled={busy} onClick={() => void exportBundle()}>
          {busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}{busy ? "Z3 wird erstellt und geprüft …" : "Z3 exportieren"}
        </Button>
        {busy && <p role="status" className="text-sm text-muted-foreground">Der Server stellt das Bundle einschließlich Originaldateien zusammen. Große Bestände können länger dauern. Bitte diese Ansicht geöffnet lassen.</p>}
        {download && <p role="status" className="break-all text-sm">Download gestartet: {download}</p>}
      </CardContent>
    </Card>
    {error && <Alert variant="destructive"><AlertCircleIcon /><AlertTitle>Z3-Export fehlgeschlagen</AlertTitle><AlertDescription>{error} Es wurde kein Download gestartet. Du kannst den Export ausdrücklich erneut anfordern.</AlertDescription></Alert>}
  </section>
}
