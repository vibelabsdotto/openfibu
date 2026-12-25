"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ChevronLeftIcon, ChevronRightIcon, FileTextIcon } from "lucide-react"
import { cn } from "cn"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"

export function BookkeepingSelect({ label, value, options, onChange, disabled }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean }) {
  // Long labels (accounts, tax cases) truncate in the trigger and wrap in the list instead of widening a narrow drawer.
  return <Select items={options} value={value} disabled={disabled} onValueChange={(next) => { if (next !== null) onChange(next) }}>
    <SelectTrigger aria-label={label} className="min-w-0 max-w-full"><SelectValue className="min-w-0">{(current: string) => <span className="truncate">{options.find((option) => option.value === current)?.label ?? ""}</span>}</SelectValue></SelectTrigger>
    <SelectContent alignItemWithTrigger={false} className="max-w-[calc(100vw-2rem)]"><SelectGroup>{options.map((option) => <SelectItem key={option.value} value={option.value}><span className="min-w-0 whitespace-normal break-words">{option.label}</span></SelectItem>)}</SelectGroup></SelectContent>
  </Select>
}
export function ResourceState({ loading, error, empty, onRetry, emptyTitle, emptyDescription, emptyAction, children }: { loading: boolean; error: string | null; empty: boolean; onRetry: () => void; emptyTitle: string; emptyDescription: string; emptyAction?: ReactNode; children: ReactNode }) {
  if (loading) return <div role="status" aria-label="Daten werden geladen" className="flex flex-col gap-3 rounded-xl border bg-background p-4"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
  if (error) return <Alert variant="destructive"><AlertTitle>Konnte nicht geladen werden</AlertTitle><AlertDescription>{error}<Button variant="outline" className="w-fit" onClick={onRetry}>Erneut laden</Button></AlertDescription></Alert>
  if (empty) return <Empty className="min-h-64 rounded-xl border bg-background"><EmptyHeader><EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia><EmptyTitle>{emptyTitle}</EmptyTitle><EmptyDescription>{emptyDescription}</EmptyDescription></EmptyHeader>{emptyAction && <EmptyContent>{emptyAction}</EmptyContent>}</Empty>
  return children
}
export function BookkeepingPagination({ page, total, pageSize, onPage, label, disabled }: { page: number; total: number; pageSize: number; onPage: (page: number) => void; label: string; disabled?: boolean }) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1 && page <= 1) return total ? <p role="status" className="text-sm text-muted-foreground tabular-nums">{total === 1 ? `1 ${singular[label] ?? label}` : `${total} ${label}`}</p> : null
  return <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <p role="status" className="text-sm text-muted-foreground tabular-nums">{total ? (page - 1) * pageSize + 1 : 0} bis {Math.min(page * pageSize, total)} von {total} {label}</p>
    <Pagination aria-label={`${label}: Seiten`} className="mx-0 w-auto justify-start"><PaginationContent>
      <PaginationItem><Button variant="outline" size="icon" aria-label={`Vorherige Seite: ${label}`} disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}><ChevronLeftIcon /></Button></PaginationItem>
      <PaginationItem><span className="px-2 text-sm tabular-nums">Seite {page} von {pages}</span></PaginationItem>
      <PaginationItem><Button variant="outline" size="icon" aria-label={`Nächste Seite: ${label}`} disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}><ChevronRightIcon /></Button></PaginationItem>
    </PaginationContent></Pagination>
  </div>
}
const singular: Record<string, string> = { Buchungen: "Buchung", Anlagen: "Anlage", Anschaffungen: "Anschaffung" }
const DrawerActionsContext = createContext<HTMLDivElement | null>(null)
export function BookkeepingDrawerActions({ children }: { children: ReactNode }) {
  const target = useContext(DrawerActionsContext)
  return target ? createPortal(children, target) : null
}
export function BookkeepingDrawer({ title, description, opener, onClosed, children, busy = false, dirty = false, closed = false, aside = false, footer, finalFocus, size = "lg", discardText = "Bereits Gespeichertes bleibt erhalten. Ein noch ungeklärter Auftrag bleibt für diese Sitzung hinterlegt und wird beim nächsten Öffnen geprüft." }: { title: string; description: string; opener: HTMLElement; onClosed: () => void; children: ReactNode; busy?: boolean; dirty?: boolean; closed?: boolean;
  /** Hidden while its write runs; it stays mounted and can come back. */ aside?: boolean; footer?: ReactNode; finalFocus?: () => HTMLElement | null | false; size?: "sm" | "lg"; discardText?: string }) {
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(true)
  const [discard, setDiscard] = useState(false)
  useEffect(() => {
    if (!busy && !dirty) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [busy, dirty])
  function close() { if (busy) return; if (dirty) setDiscard(true); else setOpen(false) }
  return <Drawer open={open && !closed && !aside} swipeDirection="right" onOpenChange={(next, details) => { if (!next) { details.cancel(); close() } }} onOpenChangeComplete={(next) => { if (!next && !aside) onClosed() }}>
    <DrawerContent keepMounted={open && !closed} className={cn("h-dvh w-full max-w-full motion-reduce:transition-none", size === "sm" ? "sm:w-[min(32rem,calc(100vw-3rem))]" : "sm:w-[min(54rem,calc(100vw-3rem))]")} finalFocus={finalFocus ?? (() => opener.isConnected ? opener : document.getElementById("bookkeeping-title") ?? document.getElementById("transactions-title"))}>
      <DrawerHeader className="p-4 sm:p-6"><DrawerTitle className="break-words">{title}</DrawerTitle><DrawerDescription className="sr-only">{description}</DrawerDescription></DrawerHeader>
      <Separator /><DrawerActionsContext.Provider value={actionsTarget}><div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-4 *:shrink-0 sm:p-6">{children}</div></DrawerActionsContext.Provider><Separator />
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6"><div ref={setActionsTarget} className="contents" />{footer}<Button variant="outline" aria-label="Drawer schließen" disabled={busy} onClick={close}>Schließen</Button></DrawerFooter>
      <AlertDialog open={discard} onOpenChange={setDiscard}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Eingaben verwerfen?</AlertDialogTitle><AlertDialogDescription>{discardText}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { setDiscard(false); setOpen(false) }}>Verwerfen und schließen</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
    </DrawerContent>
  </Drawer>
}
