"use client"

import { useId, useRef, type ComponentProps } from "react"
import Link from "@/lib/navigation"
import { ArrowRightIcon, EllipsisIcon, EyeIcon, Trash2Icon, Undo2Icon } from "lucide-react"
import { RemovalAction } from "@/components/removal/removal-workflow"
import { type RemovalBlockLink } from "@/lib/removal-api"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

type Props = {
  label: string
  onOpen?: (opener: HTMLElement) => void
  openLabel?: string
  openDisabled?: boolean
} & ({ removal: Omit<ComponentProps<typeof RemovalAction>, "renderTrigger" | "returnFocus">; blockedReason?: never } | { removal?: never; blockedReason: string })

/** Keep the removal dialog mounted after its menu popup closes. */
export function BankingRowMenu({ label, onOpen, openLabel = "Details ansehen", openDisabled, removal, blockedReason }: Props) {
  const trigger = useRef<HTMLButtonElement>(null)
  const handoff = useRef(false)
  const hintId = useId()
  const resource = removal?.resource
  const removeLabel = resource === "banking/imports" ? "Import zurücknehmen" : resource === "banking/bookings" ? "Wieder aufnehmen" : "Löschen"
  const checkLabel = resource === "banking/bookings" ? "Wiederaufnahme prüfen" : "Auftragsstatus prüfen"
  function menu(state: { open: () => void; disabled: boolean; hint: string | null; hintLink?: RemovalBlockLink | null; pending: boolean; dialogOpen: boolean }) {
    return <DropdownMenu onOpenChange={(open) => { if (open) handoff.current = false }}>
      <DropdownMenuTrigger render={<Button ref={trigger} variant="ghost" size="icon-sm" aria-label={`Aktionen für ${label}`} />}><EllipsisIcon /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]" finalFocus={() => state.dialogOpen || handoff.current ? false : trigger.current}>
        <DropdownMenuGroup>
          {onOpen && <DropdownMenuItem disabled={openDisabled} onClick={() => { if (trigger.current) { handoff.current = true; onOpen(trigger.current) } }}><EyeIcon />{openLabel}</DropdownMenuItem>}
          <DropdownMenuItem variant="destructive" disabled={state.disabled || state.pending} aria-describedby={state.hint ? hintId : undefined} onClick={() => { handoff.current = true; state.open() }}>{resource === "banking/bookings" ? <Undo2Icon /> : <Trash2Icon />}{removal?.wording?.action ?? removeLabel}</DropdownMenuItem>
          {state.pending && <DropdownMenuItem onClick={() => { handoff.current = true; state.open() }}>{checkLabel}</DropdownMenuItem>}
        </DropdownMenuGroup>
        {state.hint && <p id={hintId} className="px-2 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{state.hint}</p>}
        {state.hintLink && <DropdownMenuGroup><DropdownMenuItem render={<Link href={state.hintLink.href} />} onClick={() => { handoff.current = true }}>{state.hintLink.label}<ArrowRightIcon className="ml-auto" /></DropdownMenuItem></DropdownMenuGroup>}
      </DropdownMenuContent>
    </DropdownMenu>
  }
  return removal ? <RemovalAction {...removal} returnFocus={() => trigger.current} renderTrigger={menu} /> : menu({ open: () => {}, disabled: true, hint: blockedReason, pending: false, dialogOpen: false })
}
