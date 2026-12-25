import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDownIcon, DownloadIcon, LandmarkIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import {
  BankingApiError,
  bankingCodeMessage,
  bankingError,
  bankingInvalidationEvent,
  bankingRequest,
  currentBankingOwner,
  type BankingOwner,
  type BankPrompt,
  type BankSync,
  type SyncAccount,
} from "@/lib/banking-api"
import { bankSyncPath, reportChange } from "@/lib/changes"
import { formatAmount, formatDate, formatDateTime } from "@/lib/format"
import Link from "@/lib/navigation"
import { bankSyncQuery } from "@/lib/queries"
import { queryOptions } from "@/lib/resources"
import { BankOperationStep, type BankAnswer } from "./bank-operation-step"

const connectionsHref = "/transactions?tab=connections"
const going = (view: BankSync | undefined) => view?.state === "running" || view?.state === "waiting"
const movements = (count: number) => (count === 1 ? "1 neuer Umsatz" : `${count} neue Umsätze`)
/** "Giro", "Giro und Sparen", "Giro, Sparen und Kasse". */
const names = (list: string[]) => [list.slice(0, -1).join(", "), list.at(-1)].filter(Boolean).join(" und ")

/** One sentence for the whole fetch, such as "12 neue Umsätze auf 3 Konten". */
export function syncSummary({ accounts, preview }: BankSync) {
  const found = accounts.filter((account) => account.state === "done" && account.new > 0)
  const count = found.reduce((sum, account) => sum + account.new, 0)
  if (!count) return "Keine neuen Umsätze"
  return `${movements(count)} auf ${found.length === 1 ? "1 Konto" : `${found.length} Konten`}${preview ? ", noch nicht übernommen" : ""}`
}

/** Reads all accounts. A fetch that is going on is followed to its end, on whatever page the owner is. */
function useBankSync(owner: BankingOwner, enabled: boolean) {
  return useQuery({
    ...queryOptions(bankSyncQuery(owner)),
    enabled: ({ state }) => (enabled || going(state.data)) && !import.meta.env.SSR,
    refetchInterval: ({ state }) => (going(state.data) ? 2000 : false),
  })
}

/** The one button that fetches every account of every bank. */
export function BankSyncButton({
  owner,
  variant,
  watch = false,
}: {
  owner: BankingOwner
  variant?: "default" | "outline"
  /** The page shows the accounts as well, so a fetch started elsewhere counts too. */
  watch?: boolean
}) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const [started, setStarted] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<{ code: string; message: string } | null>(null)
  const { data, error: failed } = useBankSync(owner, started || watch)
  const button = useRef<HTMLButtonElement>(null)

  // Every account that is through may have brought movements. All views read again then.
  const seen = useRef<{ id: string | null; through: number; going: boolean } | null>(null)
  const announce = useRef(false)
  useEffect(() => {
    announce.current = !open
  }, [open])
  useEffect(() => {
    if (!data) return
    const through = data.accounts.filter((account) => account.state === "done").length
    const last = seen.current
    seen.current = { id: data.id, through, going: going(data) }
    if (!last || !data.id) return
    const news = last.id === data.id ? through > last.through : through > 0
    const ended = last.going && !going(data)
    if (news || ended) reportChange(bankSyncPath)
    if (ended && announce.current)
      toast.add({
        title: data.state === "completed" ? syncSummary(data) : "Nicht alle Konten sind abgerufen",
        description: data.state === "completed" ? undefined : syncSummary(data),
        type: data.state === "completed" ? "success" : "error",
        timeout: 6000,
      })
  }, [data])
  useEffect(() => {
    const close = () => {
      setOpen(false)
      setStarted(false)
    }
    window.addEventListener(bankingInvalidationEvent, close)
    return () => window.removeEventListener(bankingInvalidationEvent, close)
  }, [])

  async function start(from?: string) {
    setOpen(true)
    if (sending) return
    setSending(true)
    setError(null)
    const { queryKey } = bankSyncQuery(owner)
    try {
      await currentBankingOwner(owner.userId, owner)
      const view = await bankingRequest<BankSync>(bankSyncPath, { method: "POST", body: from ? { from } : {} })
      // An older read must not replace the state of the fetch that has just started.
      await client.cancelQueries({ queryKey })
      seen.current ??= { id: null, through: 0, going: false }
      client.setQueryData(queryKey, view)
      setStarted(true)
    } catch (cause) {
      setError({ code: cause instanceof BankingApiError ? cause.code : "", message: bankingError(cause) })
    } finally {
      setSending(false)
    }
  }
  const view = started ? data : undefined
  const busy = sending || going(data)
  return (
    <>
      <Button ref={button} variant={variant} onClick={() => void start()}>
        {busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
        Umsätze abrufen
      </Button>
      {open && (
        <Drawer open swipeDirection="right" onOpenChange={setOpen}>
          <DrawerContent
            className="h-dvh w-full max-w-full sm:w-[min(36rem,calc(100vw-3rem))] motion-reduce:transition-none"
            finalFocus={button}
          >
            <DrawerHeader className="gap-1 border-b p-4 sm:p-6">
              <DrawerTitle>Umsätze abrufen</DrawerTitle>
              <DrawerDescription aria-live="polite">
                {error
                  ? "Der Abruf hat nicht begonnen."
                  : sending || !view || view.state === "running"
                    ? "Alle Konten werden abgerufen."
                    : view.state === "waiting"
                      ? "Eine Freigabe fehlt noch."
                      : `${view.state === "completed" ? "" : "Nicht alle Konten sind abgerufen. "}${syncSummary(view)}.`}
              </DrawerDescription>
            </DrawerHeader>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 sm:p-6">
              {error?.code === "no_bank_connection" ? (
                <Alert role="status">
                  <AlertTitle>Noch keine Bank verbunden</AlertTitle>
                  <AlertDescription>
                    <p>Verbinde deine Bank einmal. Danach reicht ein Klick für alle Konten.</p>
                    <Link href={connectionsHref} className={buttonVariants()} onClick={() => setOpen(false)}>
                      Bank verbinden
                    </Link>
                  </AlertDescription>
                </Alert>
              ) : (
                error && (
                  <Alert variant="destructive">
                    <AlertTitle>Abruf nicht gestartet</AlertTitle>
                    <AlertDescription>
                      <p>{error.message}</p>
                      <Button variant="outline" className="w-fit" onClick={() => void start()}>
                        Noch einmal versuchen
                      </Button>
                    </AlertDescription>
                  </Alert>
                )
              )}
              {!error && failed && (
                <Alert variant="destructive">
                  <AlertTitle>Stand nicht gelesen</AlertTitle>
                  <AlertDescription>
                    <p>{bankingError(failed)}</p>
                    <Button
                      variant="outline"
                      className="w-fit"
                      onClick={() => void client.refetchQueries({ queryKey: bankSyncQuery(owner).queryKey })}
                    >
                      Erneut lesen
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
              {!view && !error && !failed && <AccountsLoading />}
              {view && !error && (
                <>
                  <SyncPrompts owner={owner} accounts={view.accounts} />
                  <SyncAccounts accounts={view.accounts} onLeave={() => setOpen(false)} />
                  {!busy && <EarlierMovements onStart={(from) => void start(from)} />}
                </>
              )}
            </div>
            <DrawerFooter className="flex-row flex-wrap items-center justify-end gap-2 border-t p-4 sm:px-6">
              {busy && <p className="mr-auto text-sm text-muted-foreground">Läuft weiter, auch wenn du schließt.</p>}
              <Button variant={busy ? "outline" : "default"} onClick={() => setOpen(false)}>
                Schließen
              </Button>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>
      )}
    </>
  )
}

/** Every bank account in the same shape, with what the last fetch brought. */
export function BankSyncAccounts({ owner }: { owner: BankingOwner }) {
  const { data, error, refetch } = useBankSync(owner, true)
  if (error)
    return (
      <Alert variant="destructive">
        <AlertTitle>Konten nicht geladen</AlertTitle>
        <AlertDescription>
          <p>{bankingError(error)}</p>
          <Button variant="outline" className="w-fit" onClick={() => void refetch()}>
            Erneut laden
          </Button>
        </AlertDescription>
      </Alert>
    )
  if (!data) return <AccountsLoading />
  if (!data.accounts.length)
    return (
      <p className="text-sm text-muted-foreground">
        Noch kein Bankkonto.{" "}
        <Link href={connectionsHref} className="text-foreground underline underline-offset-4">
          Verbinde deine Bank
        </Link>{" "}
        oder lade einen Kontoauszug hoch.
      </p>
    )
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <SyncPrompts owner={owner} accounts={data.accounts} />
      <SyncAccounts accounts={data.accounts} />
    </div>
  )
}

function AccountsLoading() {
  return (
    <div role="status" className="flex flex-col gap-3">
      <span className="sr-only">Konten werden geladen</span>
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
    </div>
  )
}

/** What the owner has to do, once per bank and with the accounts it is about. */
function SyncPrompts({ owner, accounts }: { owner: BankingOwner; accounts: SyncAccount[] }) {
  const prompts = new Map<string, { prompt: BankPrompt; accounts: string[] }>()
  for (const { operation, name } of accounts)
    if (operation) {
      const known = prompts.get(operation.id)
      if (known) known.accounts.push(name)
      else prompts.set(operation.id, { prompt: operation, accounts: [name] })
    }
  return [...prompts.values()].map(({ prompt, accounts }) => (
    <SyncPrompt key={prompt.id} owner={owner} prompt={prompt} accounts={accounts} />
  ))
}

function SyncPrompt({ owner, prompt, accounts }: { owner: BankingOwner; prompt: BankPrompt; accounts: string[] }) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const send = useCallback(
    async (action: "continue" | "cancel", body: BankAnswer | Record<string, never>) => {
      setBusy(true)
      setError(null)
      try {
        await currentBankingOwner(owner.userId, owner)
        await bankingRequest(`/v1/banking/operations/${encodeURIComponent(prompt.id)}/${action}`, { method: "POST", body })
      } catch (cause) {
        setError(bankingError(cause))
      } finally {
        await client.refetchQueries({ queryKey: bankSyncQuery(owner).queryKey })
        setBusy(false)
      }
    },
    [client, owner, prompt.id],
  )
  return (
    <section aria-label={`Freigabe für ${names(accounts)}`} className="flex min-w-0 flex-col gap-3 rounded-xl border p-4">
      <h3 className="font-medium [overflow-wrap:anywhere]">{names(accounts)}</h3>
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Nicht bestätigt</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <BankOperationStep prompt={prompt} busy={busy} onAnswer={(answer) => void send("continue", answer)} />
      <Button variant="ghost" size="sm" className="w-fit" disabled={busy} onClick={() => void send("cancel", {})}>
        Diesen Abruf abbrechen
      </Button>
    </section>
  )
}

const waitingLabels: Partial<Record<BankPrompt["state"], string>> = {
  approval_pending: "Wartet auf deine Freigabe in der Banking-App",
  tan_required: "Wartet auf deine TAN",
  select_tan_method: "Wartet auf deine Auswahl oben",
  select_tan_media: "Wartet auf deine Auswahl oben",
}

function accountStatus(account: SyncAccount): ReactNode {
  switch (account.state) {
    case "manual":
      return "Umsätze kommen aus Kontoauszügen"
    case "idle":
      return account.last_sync_at ? `Zuletzt abgerufen ${formatDateTime(account.last_sync_at)}` : "Noch nicht abgerufen"
    case "running":
      return "Wird abgerufen"
    case "waiting":
      return waitingLabels[account.operation?.state ?? "approval_pending"] ?? "Wartet auf dich"
    case "done":
      return account.new ? movements(account.new) : "Nichts Neues"
    default:
      return (
        <span className="text-destructive">
          {(account.error && (bankingCodeMessage(account.error.code) ?? account.error.message)) || "Abruf fehlgeschlagen"}
        </span>
      )
  }
}

function SyncAccounts({ accounts, onLeave }: { accounts: SyncAccount[]; onLeave?: () => void }) {
  return (
    <ItemGroup className="gap-1">
      {accounts.map((account) => {
        const difference = account.difference_eur && !/^-?0+(\.0+)?$/.test(account.difference_eur) ? account.difference_eur : null
        const access = account.state === "setup_required" || !!account.error?.code.includes("credentials")
        return (
          <Item key={account.id} role="listitem" className="-mx-2.5 w-auto flex-nowrap items-start px-2.5">
            <ItemMedia variant="icon">{account.state === "running" ? <Spinner aria-hidden /> : <LandmarkIcon />}</ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="[overflow-wrap:anywhere]">{account.name}</ItemTitle>
              {/* Full sentences: what to do must not be cut off. */}
              <ItemDescription className="line-clamp-none">{accountStatus(account)}</ItemDescription>
              {access && (
                <Link href={connectionsHref} className="w-fit text-sm underline underline-offset-4" onClick={onLeave}>
                  Zugangsdaten eintragen
                </Link>
              )}
              {account.review > 0 && (
                <Link
                  href={`/transactions?tab=import&import=${encodeURIComponent(account.review_import_id ?? "")}`}
                  className="w-fit text-sm underline underline-offset-4"
                  onClick={onLeave}
                >
                  {account.review === 1 ? "1 Umsatz zu klären" : `${account.review} Umsätze zu klären`}
                </Link>
              )}
              {account.gap && (
                <p className="text-sm">
                  {`Vom ${formatDate(account.gap.from)} bis ${formatDate(account.gap.to)} liefert die Bank nichts mehr. Lade dafür einen Kontoauszug hoch.`}
                </p>
              )}
              {difference && (
                <p className="text-sm">
                  {`Bank und Bücher weichen um ${formatAmount(difference.replace("-", ""), "EUR")} ab. Es fehlt ein Umsatz, einer ist doppelt oder der Anfangsbestand stimmt nicht.`}
                </p>
              )}
            </ItemContent>
            {account.balance_eur !== null && (
              <ItemActions className="shrink-0 flex-col items-end gap-0.5">
                <span className="font-medium tabular-nums">{formatAmount(account.balance_eur, "EUR")}</span>
                <span className="text-xs text-muted-foreground">Stand {formatDate(account.balance_as_of)}</span>
              </ItemActions>
            )}
          </Item>
        )
      })}
    </ItemGroup>
  )
}

/** The first fetch reaches back 30 days. Older movements come with a day of the owner's choice. */
function EarlierMovements({ onStart }: { onStart: (from: string) => void }) {
  const [from, setFrom] = useState("")
  return (
    <Collapsible>
      <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group/trigger -ml-2.5" />}>
        Ältere Umsätze holen
        <ChevronDownIcon
          data-icon="inline-end"
          className="transition-transform group-data-[panel-open]/trigger:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-3">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (from) onStart(from)
          }}
        >
          <FieldGroup className="flex-row flex-wrap items-end gap-3">
            <Field className="w-auto">
              <FieldLabel htmlFor="bank-sync-from">Alle Konten ab</FieldLabel>
              <Input id="bank-sync-from" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
            </Field>
            <Button type="submit" variant="outline" disabled={!from}>
              Abrufen
            </Button>
          </FieldGroup>
        </form>
      </CollapsibleContent>
    </Collapsible>
  )
}
