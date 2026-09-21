"use client"

import { useId, useState, type ReactNode } from "react"
import { MoreHorizontalIcon, Trash2Icon } from "lucide-react"
import { RemovalAction } from "@/components/removal/removal-workflow"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import type { RemovalRecord } from "@/lib/removal-api"

type Props = {
  label: string
  blockedReason?: string
  deletion?: { resource: "bookings" | "assets"; owner: BookkeepingOwner; record: RemovalRecord; onDeleted: () => void }
  children?: (opener: () => HTMLButtonElement | null) => ReactNode
}

/** Every row exposes deletion; only the existing, server-checked writer can execute it. */
export function BookkeepingRowMenu({ label, blockedReason, deletion, children }: Props) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  const reasonId = useId()
  const menu = (state?: { open: () => void; disabled: boolean; hint: string | null; pending: boolean; dialogOpen: boolean }) => {
    const reason = blockedReason ?? state?.hint ?? (!deletion ? "Für diesen Datensatz ist kein Löschweg verfügbar." : null)
    return <DropdownMenu>
      <DropdownMenuTrigger ref={setTrigger} render={<Button variant="ghost" size="icon-sm" aria-label={`Aktionen für ${label}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-2rem)]" finalFocus={state?.dialogOpen ? false : undefined}>
        <DropdownMenuGroup>
          {children?.(() => trigger)}
          <DropdownMenuItem variant="destructive" disabled={!!blockedReason || !state || state.disabled || state.pending} aria-describedby={reason ? reasonId : undefined} onClick={state?.open}><Trash2Icon />Löschen</DropdownMenuItem>
          {state?.pending && <DropdownMenuItem onClick={state.open}>Löschstatus prüfen</DropdownMenuItem>}
        </DropdownMenuGroup>
        {reason && <p id={reasonId} className="px-2 py-1.5 text-xs whitespace-normal text-muted-foreground">{reason}</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  }
  return deletion ? <RemovalAction resource={deletion.resource} owner={deletion.owner} record={deletion.record} label={label}
    disabled={!!blockedReason} onRemoved={deletion.onDeleted} renderTrigger={menu} returnFocus={() => trigger}
    finalFocus={() => document.getElementById("bookkeeping-title")} /> : menu()
}
