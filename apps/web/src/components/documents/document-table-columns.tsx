"use client"

import { useId, useRef } from "react"
import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
  type Column,
} from "@tanstack/react-table"
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  EyeIcon,
  LinkIcon,
  MoreHorizontalIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  documentDate,
  documentDeleteBlockReason,
  hasDocumentOriginal,
  type DocumentRecord,
  type DocumentView,
} from "@/lib/documents"

type DocumentColumnMeta = {
  headerClassName?: string
  cellClassName?: string
}

export const documentTableFeatures = tableFeatures({
  columnFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic, text: sortFn_text },
  columnMeta: {} as DocumentColumnMeta,
})

type DocumentTableFeatures = typeof documentTableFeatures
export type OpenDocument = (
  id: string,
  view: DocumentView,
  opener: HTMLElement,
) => void
export type DeleteDocument = (document: DocumentRecord, opener: HTMLElement) => void
const columnHelper = createColumnHelper<DocumentTableFeatures, DocumentRecord>()
const germanCollator = new Intl.Collator("de-DE", {
  numeric: true,
  sensitivity: "base",
})

function DocumentLinks({ document, onOpen }: { document: DocumentRecord; onOpen: OpenDocument }) {
  const link = document.links[0]
  if (!link)
    return <Badge variant="outline" className="text-muted-foreground">Nicht verknüpft</Badge>
  const kind = link.type === "booking" ? link.booking_type === "bank" ? "Umsatz" : "Buchung" : "Rechnung"
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden">
      <Button
        variant="link"
        className="h-auto min-w-0 max-w-full shrink justify-start p-0 text-left text-xs"
        aria-label={`Verknüpfungen für ${document.number || document.filename || "Beleg"} anzeigen`}
        title={link.label}
        onClick={(event) => onOpen(document.id, "data", event.currentTarget)}
      >
        <span className="truncate">{kind} {link.number || link.label || "ohne Nummer"}</span>
      </Button>
      {document.links.length > 1 && <Badge variant="secondary" className="shrink-0">+{document.links.length - 1}</Badge>}
    </div>
  )
}

function SortableHeader<TValue>({
  column,
  title,
  onSort,
}: {
  column: Column<DocumentTableFeatures, DocumentRecord, TValue>
  title: string
  onSort: () => void
}) {
  const sorted = column.getIsSorted()
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 max-w-full gap-1 px-1"
      aria-label={`${title} ${sorted === "asc" ? "absteigend" : "aufsteigend"} sortieren`}
      onClick={() => {
        column.toggleSorting(sorted === "asc")
        onSort()
      }}
    >
      {title}
      {sorted === "asc" ? (
        <ArrowUpIcon data-icon="inline-end" />
      ) : sorted === "desc" ? (
        <ArrowDownIcon data-icon="inline-end" />
      ) : (
        <ArrowUpDownIcon data-icon="inline-end" />
      )}
    </Button>
  )
}

function DocumentActions({
  document,
  onOpen,
  onDownload,
  downloadingId,
  onDelete,
}: {
  document: DocumentRecord
  onOpen: OpenDocument
  onDownload: (id: string) => void
  downloadingId: string | null
  onDelete: DeleteDocument
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const handingOff = useRef(false)
  const reasonId = useId()
  const deleteReason = documentDeleteBlockReason(document)
  const label = document.number || document.filename || "Beleg ohne Nummer"
  const hasOriginal = hasDocumentOriginal(document)
  return (
    <div className="flex min-w-0 items-center justify-end gap-0.5">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="hidden sm:inline-flex"
              aria-label={`Vorschau für ${label}`}
              disabled={!hasOriginal}
              onClick={(event) => onOpen(document.id, "preview", event.currentTarget)}
            />
          }
        >
          <EyeIcon />
        </TooltipTrigger>
        <TooltipContent>{hasOriginal ? "Vorschau" : "Kein Original vorhanden"}</TooltipContent>
      </Tooltip>
      {!document.archived && document.kind !== "bank_source" && <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="hidden sm:inline-flex"
              aria-label={`${label} verknüpfen`}
              disabled={!hasOriginal}
              onClick={(event) => onOpen(document.id, "link", event.currentTarget)}
            />
          }
        >
          <LinkIcon />
        </TooltipTrigger>
        <TooltipContent>{hasOriginal ? "Mit Umsatz oder Buchung verknüpfen" : "Zum Verknüpfen fehlt das Original"}</TooltipContent>
      </Tooltip>}
      <DropdownMenu onOpenChange={(open) => { if (open) handingOff.current = false }}>
        <DropdownMenuTrigger
          ref={trigger}
          render={
            <Button
              id={`document-actions-${document.id}`}
              variant="ghost"
              size="icon-sm"
              aria-label={`Aktionen für ${label}`}
            />
          }
        >
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]" finalFocus={() => handingOff.current ? false : trigger.current}>
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => {
                // The menu item disappears. Restore focus to its durable trigger.
                if (trigger.current) {
                  handingOff.current = true
                  onOpen(document.id, "data", trigger.current)
                }
              }}
            >
              <PencilIcon />
              {document.archived ? "Ansehen" : "Öffnen"}
            </DropdownMenuItem>
            <DropdownMenuItem
              className="sm:hidden"
              disabled={!hasOriginal}
              onClick={() => {
                if (trigger.current) {
                  handingOff.current = true
                  onOpen(document.id, "preview", trigger.current)
                }
              }}
            >
              <EyeIcon />
              Vorschau
            </DropdownMenuItem>
            {!document.archived && document.kind !== "bank_source" && <DropdownMenuItem
              className="sm:hidden"
              disabled={!hasOriginal}
              onClick={() => {
                if (trigger.current) {
                  handingOff.current = true
                  onOpen(document.id, "link", trigger.current)
                }
              }}
            >
              <LinkIcon />
              Verknüpfen
            </DropdownMenuItem>}
            <DropdownMenuItem
              disabled={!hasOriginal || downloadingId !== null}
              onClick={() => onDownload(document.id)}
            >
              <DownloadIcon />
              {downloadingId === document.id ? "Wird heruntergeladen …" : "Original herunterladen"}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem variant="destructive" disabled={!!deleteReason} aria-describedby={deleteReason ? reasonId : undefined} onClick={() => {
              if (trigger.current) {
                handingOff.current = true
                onDelete(document, trigger.current)
              }
            }}><Trash2Icon />Löschen</DropdownMenuItem>
          </DropdownMenuGroup>
          {deleteReason && <p id={reasonId} className="px-2 py-1 text-xs text-muted-foreground whitespace-normal">{deleteReason}</p>}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function documentTableColumns(
  onOpen: OpenDocument,
  onDownload: (id: string) => void,
  downloadingId: string | null,
  onDelete: DeleteDocument,
  kind: DocumentRecord["kind"] = "document",
) {
  return columnHelper.columns([
    columnHelper.accessor("number", {
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title={kind === "bank_source" ? "Import-Nachweis-ID" : "Beleg"}
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: {
        headerClassName: "pl-3",
        cellClassName: "min-w-0 py-4 pl-4 whitespace-normal",
      },
      sortFn: (a, b) =>
        germanCollator.compare(a.getValue("number"), b.getValue("number")) ||
        a.id.localeCompare(b.id),
      filterFn: (row, _columnId, value: string) =>
        [row.original.number, row.original.filename, row.original.info]
          .join(" ")
          .toLocaleLowerCase("de-DE")
          .includes(value.trim().toLocaleLowerCase("de-DE")),
      cell: ({ row }) => {
        const document = row.original
        const label = document.number || (document.kind === "bank_source" ? "Bankimport-Nachweis" : "Beleg ohne Nummer")
        return (
          <div className="flex min-w-0 flex-col items-start gap-1.5">
            <Button
              id={`document-open-${document.id}`}
              data-document-open
              variant="link"
              className="h-auto max-w-full justify-start whitespace-normal p-0 text-left [overflow-wrap:anywhere]"
              aria-label={`${label}, ${document.filename || "ohne Original"}, ${document.archived ? "Archivierte Angaben ansehen" : "Angaben bearbeiten"}`}
              onClick={(event) => onOpen(document.id, "data", event.currentTarget)}
            >
              {label}
            </Button>
            <span
              className="max-w-full truncate text-xs text-muted-foreground"
              title={document.filename || "Kein Original vorhanden"}
            >
              {document.filename || "Kein Original vorhanden"}
            </span>
            {document.archived && <Badge variant="secondary">Archiviert</Badge>}
            {document.kind === "bank_source" && (
              <Badge variant="outline" className="h-auto max-w-full whitespace-normal">Bankimport-Nachweis</Badge>
            )}
            <span className="text-xs text-muted-foreground xl:hidden">
              {documentDate(document.date)}
            </span>
            {document.info && (
              <span
                className="line-clamp-2 max-w-full whitespace-pre-wrap text-xs text-muted-foreground [overflow-wrap:anywhere] lg:hidden"
                title={document.info}
              >
                {document.info}
              </span>
            )}
            <div className="max-w-full md:hidden">
              <DocumentLinks document={document} onOpen={onOpen} />
            </div>
          </div>
        )
      },
    }),
    columnHelper.accessor("date", {
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title={kind === "bank_source" ? "Nachweisdatum" : "Datum"}
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: {
        headerClassName: kind === "bank_source" ? "hidden w-36 xl:table-cell" : "hidden w-28 xl:table-cell",
        cellClassName: "hidden xl:table-cell",
      },
      sortDescFirst: true,
      sortFn: (a, b) =>
        a.getValue<string>("date").localeCompare(b.getValue<string>("date")) ||
        a.original.created_at.localeCompare(b.original.created_at) ||
        a.id.localeCompare(b.id),
      filterFn: (row, _columnId, value: string) => row.original.date.startsWith(value),
      cell: ({ getValue }) => documentDate(getValue()),
    }),
    columnHelper.accessor("info", {
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title="Beschreibung"
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: {
        headerClassName: "hidden lg:table-cell",
        cellClassName: "hidden min-w-0 whitespace-normal lg:table-cell",
      },
      sortFn: (a, b) =>
        germanCollator.compare(a.getValue("info"), b.getValue("info")),
      cell: ({ getValue }) => (
        <span
          className="line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]"
          title={getValue()}
        >
          {getValue() || "Keine Beschreibung"}
        </span>
      ),
    }),
    columnHelper.accessor((document) => document.links.length, {
      id: "links",
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title="Verknüpfungen"
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: {
        headerClassName: "hidden w-40 md:table-cell xl:w-48",
        cellClassName: "hidden min-w-0 whitespace-normal md:table-cell",
      },
      sortFn: "basic",
      filterFn: (row, _columnId, value: string) =>
        value === "linked" ? row.original.links.length > 0 : row.original.links.length === 0,
      cell: ({ row }) => <DocumentLinks document={row.original} onOpen={onOpen} />,
    }),
    columnHelper.display({
      id: "actions",
      header: () => <span className="sr-only">Aktionen</span>,
      meta: {
        headerClassName: "w-14 sm:w-32",
        cellClassName: "min-w-0 whitespace-normal",
      },
      cell: ({ row }) => (
        <DocumentActions
          document={row.original}
          onOpen={onOpen}
          onDownload={onDownload}
          downloadingId={downloadingId}
          onDelete={onDelete}
        />
      ),
    }),
  ])
}
