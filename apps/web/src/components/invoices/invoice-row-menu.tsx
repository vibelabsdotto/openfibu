"use client"

import { useId, useState, type ReactNode } from "react"
import { MoreHorizontalIcon, Trash2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"

/** Keep overlay openers tied to the persistent row button, not a menu item. */
export function InvoiceRowMenu({ id, label, overlayOpen, children }: {
  id?: string
  label: string
  overlayOpen?: boolean
  children: (opener: () => HTMLButtonElement | null) => ReactNode
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null)
  return <DropdownMenu>
    <DropdownMenuTrigger ref={setTrigger} onClick={(event) => event.stopPropagation()} render={<Button id={id} variant="ghost" size="icon-sm" aria-label={label} />}>
      <MoreHorizontalIcon />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]" finalFocus={overlayOpen ? false : undefined} onClick={(event) => event.stopPropagation()}>
      <DropdownMenuGroup>{children(() => trigger)}</DropdownMenuGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}

export function InvoiceDeleteMenuItem({ reason, onClick, label = "Löschen" }: {
  reason?: string | null
  onClick: () => void
  label?: string
}) {
  const reasonId = useId()
  return <>
    <DropdownMenuItem variant="destructive" disabled={!!reason} aria-describedby={reason ? reasonId : undefined} onClick={onClick}>
      <Trash2Icon />{label}
    </DropdownMenuItem>
    {reason && <p id={reasonId} className="px-1.5 py-1 text-xs text-muted-foreground whitespace-normal [overflow-wrap:anywhere]">{reason}</p>}
  </>
}
