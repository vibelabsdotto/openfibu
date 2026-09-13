"use client"

import { useEffect, useState } from "react"
import { DownloadIcon, FileTextIcon, RefreshCwIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { currentDocumentOwner, documentError, documentPreviewType, downloadDocument, type DocumentOwner } from "@/lib/document-api"
import { documentFileIssue } from "@/lib/documents"

type Preview = { status: "ready"; url: string; type: "pdf" | "image" | null; filename: string } | { status: "loading" } | { status: "error"; message: string }
export function DocumentPreview({ documentId, file, owner }: { documentId?: string; file: File | null; owner: DocumentOwner }) {
  if (!documentId && !file) return <Empty className="min-h-72"><EmptyHeader><EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia><EmptyTitle>Noch keine Datei ausgewählt</EmptyTitle><EmptyDescription>Wähle unter Daten eine Datei aus. Die Vorschau speichert keinen Beleg.</EmptyDescription></EmptyHeader></Empty>
  return <LoadedPreview key={`${owner.tenantId}:${owner.userId}:${documentId ?? "local"}`} documentId={documentId} file={file} owner={owner} />
}
function LoadedPreview({ documentId, file, owner }: { documentId?: string; file: File | null; owner: DocumentOwner }) {
  const [result, setResult] = useState<Preview>({ status: "loading" })
  const [revision, setRevision] = useState(0)
  const { userId, tenantId } = owner
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    let url: string | undefined
    async function load() {
      try {
        const expected = { userId, tenantId }
        await currentDocumentOwner(userId, expected, signal)
        let original
        if (documentId) original = await downloadDocument(documentId, expected, signal)
        else {
          if (!file) throw new Error("Bitte eine Datei auswählen.")
          const issue = documentFileIssue(file)
          if (issue) throw new Error(issue)
          const bytes = await file.arrayBuffer()
          const preview = documentPreviewType(new Uint8Array(bytes))
          original = { blob: new Blob([bytes], { type: preview.mime }), filename: file.name, previewType: preview.type }
        }
        await currentDocumentOwner(userId, expected, signal)
        signal.throwIfAborted()
        url = URL.createObjectURL(original.blob)
        setResult({ status: "ready", url, type: original.previewType, filename: original.filename })
      } catch (error) { if (!controller.signal.aborted) setResult({ status: "error", message: documentError(error) }) }
    }
    void load()
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [documentId, file, userId, tenantId, revision])
  if (result.status === "loading") return <div role="status" className="flex min-h-72 items-center justify-center gap-2"><Spinner />Original wird geladen …</div>
  if (result.status === "error") return <div className="flex flex-col gap-4 p-4 sm:p-6"><Alert variant="destructive"><AlertTitle>Vorschau nicht verfügbar</AlertTitle><AlertDescription>{result.message}</AlertDescription></Alert><Button type="button" variant="outline" className="self-start" onClick={() => { setResult({ status: "loading" }); setRevision((value) => value + 1) }}><RefreshCwIcon data-icon="inline-start" />Erneut laden</Button></div>
  return <section aria-label="Belegvorschau" className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="min-w-0 break-all text-xs text-muted-foreground">{documentId ? "Unverändertes Original" : "Lokale Vorschau, noch nicht gespeichert"} · {result.filename}</p>
      <a href={result.url} download={result.filename} className={buttonVariants({ variant: "outline", size: "sm" })}><DownloadIcon data-icon="inline-start" />Herunterladen</a>
    </div>
    {result.type === "pdf" ? <iframe src={`${result.url}#toolbar=0&navpanes=0&view=FitH`} title={`Originalbeleg ${result.filename}`} referrerPolicy="no-referrer" className="min-h-72 w-full flex-1 rounded-lg border bg-muted" />
      : result.type === "image" ? <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-muted/25 p-2">
        {/* Original blob stays private and must not go through the image optimizer. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={result.url} alt={`Originalbeleg ${result.filename}`} className="mx-auto h-auto max-w-full object-contain" />
      </div>
      : <Empty className="min-h-72"><EmptyHeader><EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia><EmptyTitle>Keine Vorschau für dieses Dateiformat</EmptyTitle><EmptyDescription>Du kannst das Original herunterladen. XML-, Text- und ZIP-Dateien werden nicht als Webseite ausgeführt.</EmptyDescription></EmptyHeader></Empty>}
    {result.type === "pdf" && <p className="text-xs text-muted-foreground">Falls dein Browser das PDF nicht darstellt, lade das Original herunter. Die Datei wird nicht verändert.</p>}
  </section>
}
