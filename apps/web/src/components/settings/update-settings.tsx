"use client"

import { useEffect, useState } from "react"
import { CheckIcon, CircleIcon } from "lucide-react"
import { cn } from "cn"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { formatDate, formatDateTime } from "@/lib/format"
import { useResourceQuery } from "@/lib/resources"
import { askUpdates, updatesQuery, updateSteps, versionLabel, type Update, type UpdateGuide, type Updates, type UpdateStep } from "@/lib/updates"
import { useSession, useSignedIn } from "@/lib/use-session"

const GUIDES: Record<UpdateGuide, { text: string; url: string }> = {
  coolify: { text: "Neue Versionen holst du in Coolify.", url: "https://openfibu.io/docs/coolify#aktualisieren" },
  terminal: { text: "Hier gibt es kein Update per Klick.", url: "https://openfibu.io/docs/aktualisieren#ohne-den-updater" },
}

const STEP_LABELS: Record<UpdateStep, string> = {
  download: "Neue Version laden",
  backup: "Datenbank sichern",
  install: "Neue Version starten",
  restore: "Vorherige Version wiederherstellen",
}

const REFUSALS: Record<string, string> = {
  update_running: "Es läuft schon ein Update. Lade die Seite neu.",
  update_changed: "Inzwischen gibt es eine andere Version. Suche noch einmal nach Updates.",
  updates_unavailable: "Der Updater antwortet nicht. Prüfe auf dem Server, ob der Dienst „updater“ läuft.",
  updater_failed: "GitHub ist gerade nicht erreichbar. Versuche es später noch einmal.",
}
const refusal = (error: unknown) =>
  REFUSALS[error instanceof Error ? error.message : ""] ?? "Das hat nicht geklappt. Prüfe deine Verbindung und lade die Seite neu."

export function UpdateSettings() {
  const isOwner = useSession().data?.user.role === "owner"
  return (
    <section aria-labelledby="updates-title" className="flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-col gap-1">
        <h2 id="updates-title" className="text-lg font-semibold">Updates</h2>
        <p className="text-sm text-muted-foreground">Neue Versionen von OpenFibu.</p>
      </header>
      {isOwner
        ? <UpdateManagement />
        : <Alert><AlertDescription>Updates installieren kann nur ein Inhaber.</AlertDescription></Alert>}
    </section>
  )
}

function UpdateManagement() {
  const query = updatesQuery(useSignedIn())
  const list = useResourceQuery(query, String)
  // OpenFibu itself goes away during an update. The last answer then stays on the page.
  const [latest, setLatest] = useState<Updates | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const status = latest ?? list.data
  const running = status?.available === true && status.update?.state === "running"

  useEffect(() => {
    if (!running) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const look = async () => {
      const next = await askUpdates("GET", "", undefined, AbortSignal.timeout(5000)).catch(() => null)
      if (!active) return
      if (next?.available) {
        // The page still belongs to the old version.
        if (next.update?.state === "done") return window.location.reload()
        setLatest(next)
      }
      timer = setTimeout(look, 2000)
    }
    timer = setTimeout(look, 2000)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [running])

  async function ask(path: string, body?: object) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      setLatest(await askUpdates("POST", path, body))
    } catch (reason) {
      setError(refusal(reason))
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }

  if (!status) {
    return list.error ? (
      <Alert variant="destructive">
        <AlertDescription className="flex flex-wrap items-center gap-3">
          Der Stand ließ sich nicht laden.
          <Button variant="outline" size="sm" onClick={list.reload}>Erneut laden</Button>
        </AlertDescription>
      </Alert>
    ) : (
      <div role="status">
        <span className="sr-only">Updates werden geladen</span>
        <Skeleton className="h-16 w-full" />
      </div>
    )
  }
  if (!status.available) return <WithoutUpdater current={status.current} guide={status.guide} />
  const coolify = status.guide === "coolify"
  if (running) return <Progress update={status.update!} coolify={coolify} />

  const release = status.update_available ? status.latest : null
  return (
    <>
      {status.update && <LastUpdate update={status.update} />}
      <Item className="rounded-xl bg-card px-4 ring-1 ring-foreground/10">
        <ItemContent className="min-w-0">
          <ItemTitle>{release ? `Version ${release.version} ist da` : versionLabel(status.current)}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {release ? (
              <>
                Erschienen am {formatDate(release.published_at)}, du nutzt {status.current}.{" "}
                <a href={release.url} target="_blank" rel="noopener noreferrer">Was ist neu?</a>
              </>
            ) : status.checked_at ? `Aktuell. Geprüft am ${formatDateTime(status.checked_at)}.` : "Noch nicht nach Updates gesucht."}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          {release ? (
            <Button onClick={() => { setError(null); setConfirming(true) }}>Jetzt aktualisieren</Button>
          ) : (
            <Button variant="outline" disabled={busy} onClick={() => void ask("/check")}>
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              Nach Updates suchen
            </Button>
          )}
        </ItemActions>
      </Item>
      {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}

      <AlertDialog open={confirming} onOpenChange={(open, details) => { if (busy) details.cancel(); else setConfirming(open) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Auf Version {release?.version} aktualisieren?</AlertDialogTitle>
            <AlertDialogDescription>
              OpenFibu ist für alle ein paar Minuten nicht erreichbar. Speichere vorher, was offen ist.{" "}
              {coolify
                ? "Coolify lädt die neue Version, und die Datenbank wird gesichert. Startet die neue Version nicht, bleibt OpenFibu aus, bis du es in Coolify behebst."
                : "Die Datenbank wird gesichert, und wenn die neue Version nicht startet, kommt die jetzige zurück."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Abbrechen</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault()
                if (release) void ask("", { version: release.version })
              }}
            >
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              Aktualisieren
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

export function WithoutUpdater({ current, guide }: { current: string | null; guide: UpdateGuide | null }) {
  return (
    <Item className="rounded-xl bg-card px-4 ring-1 ring-foreground/10">
      <ItemContent className="min-w-0">
        <ItemTitle>{versionLabel(current)}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {guide
            ? <>{GUIDES[guide].text} <a href={GUIDES[guide].url} target="_blank" rel="noopener noreferrer">So geht es</a></>
            : "Um neue Versionen kümmert sich der Betreiber."}
        </ItemDescription>
      </ItemContent>
    </Item>
  )
}

function Progress({ update, coolify }: { update: Update; coolify: boolean }) {
  const at = updateSteps.indexOf(update.step ?? "download")
  const steps = updateSteps.filter((step) => step !== "restore" || update.step === "restore")
  return (
    <div className="flex flex-col gap-4 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <div className="flex flex-col gap-1">
        <p className="font-medium">OpenFibu wird auf Version {update.to} aktualisiert</p>
        <p className="text-sm text-muted-foreground">Lass diese Seite offen. Sie lädt neu, sobald OpenFibu wieder da ist.</p>
      </div>
      {coolify ? (
        <p className="flex items-center gap-2 text-sm">
          <Spinner aria-label="Läuft" />
          Coolify lädt und startet die neue Version. Das dauert meist zwei bis drei Minuten.
        </p>
      ) : (
        <ol className="flex flex-col gap-2 text-sm" aria-live="polite">
          {steps.map((step) => {
            const index = updateSteps.indexOf(step)
            return (
              <li key={step} aria-current={index === at ? "step" : undefined} className={cn("flex items-center gap-2", index !== at && "text-muted-foreground")}>
                {index < at ? <CheckIcon className="size-4" aria-label="Erledigt" />
                  : index === at ? <Spinner aria-label="Läuft" />
                  : <CircleIcon className="size-4" aria-hidden />}
                {STEP_LABELS[step]}
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

function LastUpdate({ update }: { update: Update }) {
  if (update.state === "done") {
    return (
      <Alert>
        <CheckIcon />
        <AlertDescription>Am {formatDateTime(update.finished_at)} von {update.from} auf {update.to} aktualisiert.</AlertDescription>
      </Alert>
    )
  }
  if (update.reason === "webhook" || update.reason === "coolify") {
    return (
      <Alert variant="destructive">
        <AlertTitle>Das Update auf {update.to} hat nicht geklappt</AlertTitle>
        <AlertDescription>
          {update.reason === "webhook"
            ? <p>Coolify hat den Auftrag nicht angenommen. Version {update.from} läuft weiter, deine Daten sind unverändert. Prüfe in Coolify die Werte <code>UPDATE_WEBHOOK</code> und <code>UPDATE_TOKEN</code>.</p>
            : <p>Coolify hat die neue Version nicht vollständig gestartet. Den Grund findest du in Coolify unter „Deployments“ und „Logs“.</p>}
        </AlertDescription>
      </Alert>
    )
  }
  const log = <>Den Grund findest du auf dem Server im Ordner von OpenFibu in <code>.update/update.log</code>.</>
  return (
    <Alert variant="destructive">
      <AlertTitle>Das Update auf {update.to} hat nicht geklappt</AlertTitle>
      <AlertDescription>
        <p>
          {update.state === "rolled_back"
            ? <>Version {update.from} läuft weiter, deine Daten sind unverändert. {log}</>
            : update.reason === "interrupted"
              ? <>Es wurde unterbrochen, zum Beispiel durch einen Neustart des Servers. {log}</>
              : <>
                  {update.reason === "restore" ? "Auch die vorherige Version ließ sich nicht von selbst wiederherstellen. " : "Die neue Version läuft, meldet aber nicht überall Bereitschaft. "}
                  {update.backup && <>Die Sicherung liegt in <code>{update.backup}</code>. </>}{log}
                </>}
        </p>
      </AlertDescription>
    </Alert>
  )
}
