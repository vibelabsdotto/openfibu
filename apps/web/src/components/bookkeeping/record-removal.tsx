"use client"

import { useRef } from "react"
import { RemovalAction } from "@/components/removal/removal-workflow"

import type { BookkeepingOwner } from "@/lib/bookkeeping-api"

type Record = { id: string; archived?: boolean; archived_at?: string | null; can_delete?: boolean; delete_block_reason?: string | null }

export function RecordRemoval({ resource, owner, record, label, description, disabled, onRemoved }: {
  resource: "bookings" | "assets"; owner: BookkeepingOwner; record: Record; label: string;
  description: string; disabled?: boolean; onRemoved: (id: string) => void;
}) {
  const anchor = useRef<HTMLDivElement>(null)
  return record.archived ? null : <div ref={anchor} className="mr-auto flex min-w-0 flex-col gap-3">
      <RemovalAction resource={resource} owner={owner} record={record} label={label} description={description} disabled={disabled} onRemoved={onRemoved}
        finalFocus={() => anchor.current?.closest('[data-slot="drawer-popup"]')?.querySelector<HTMLElement>('[aria-label="Drawer schließen"]') ?? null} />
  </div>
}
