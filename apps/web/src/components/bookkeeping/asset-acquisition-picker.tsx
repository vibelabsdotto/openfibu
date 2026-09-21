"use client"

import { useMemo, useState } from "react"
import { createColumnHelper, rowPaginationFeature, tableFeatures, useTable } from "@tanstack/react-table"
import { SearchIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { BookkeepingRowMenu } from "./bookkeeping-row-menu"
import { BookkeepingPagination, ResourceState } from "./bookkeeping-shared"
import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { SourceLinks } from "./bookkeeping-sources"
import { type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { accountLabel, type AssetAcquisition, type AssetAcquisitions } from "@/lib/bookkeeping-assets"
import { formatDate, formatMoney } from "@/lib/invoices"

const features = tableFeatures({ rowPaginationFeature })
const helper = createColumnHelper<typeof features, AssetAcquisition>()

export function AssetAcquisitionPicker({ owner, documentId, disabled, onSelect }: {
  owner: BookkeepingOwner; documentId?: string; disabled: boolean; onSelect: (item: AssetAcquisition) => void;
}) {
  const [search, setSearch] = useState("")
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 })
  const [revision, setRevision] = useState(0)
  const params = new URLSearchParams({ search, page: String(pagination.pageIndex + 1), limit: String(pagination.pageSize) })
  if (documentId) params.set("document_id", documentId)
  const resource = useBookkeepingResource<AssetAcquisitions>(owner, `/v1/assets/acquisitions?${params}`, revision)
  const data = resource.data
  const valid = data && Array.isArray(data.items) && Number.isSafeInteger(data.total) && data.total >= data.items.length && data.page === pagination.pageIndex + 1 && data.page_size === pagination.pageSize && new Set(data.items.map((row) => row.id)).size === data.items.length
  const columns = useMemo(() => helper.columns([
    helper.accessor("document_number", { header: "Anschaffung", cell: ({ row }) => <div className="flex max-w-72 flex-col gap-1 whitespace-normal"><span>{row.original.document_number || "Ohne Belegnummer"}</span><span className="text-xs text-muted-foreground">{row.original.notes || "Ohne Buchungstext"}</span><SourceLinks owner={owner} sources={[{ kind: "booking", id: row.original.id, label: "Anschaffungsbuchung öffnen" }]} documents={row.original.documents} /></div> }),
    helper.accessor("booking_date", { header: "Datum", cell: ({ row }) => formatDate(row.original.booking_date) }),
    helper.accessor("amount", { header: "Anschaffungswert", cell: ({ row }) => <div className="flex flex-col gap-1"><span className="tabular-nums">{formatMoney(row.original.amount, row.original.currency)}</span><span className="max-w-52 whitespace-normal text-xs text-muted-foreground">{accountLabel(row.original.fixed_asset_account)}</span></div> }),
    helper.display({ id: "choose", header: "Auswahl", cell: ({ row }) => <Button variant="outline" size="sm" disabled={disabled} onClick={() => onSelect(row.original)} aria-label={`${row.original.document_number || formatDate(row.original.booking_date)} als Anschaffung auswählen`}>Auswählen</Button> }),
    helper.display({ id: "actions", header: () => <span className="sr-only">Aktionen</span>, cell: ({ row }) => <BookkeepingRowMenu label={row.original.document_number || "Anschaffung"} blockedReason="Diese Auswahl enthält bereits festgeschriebene Anschaffungsbuchungen. Sie sind unveränderlich und können hier nicht gelöscht werden. Auswählen verknüpft die Anschaffung mit der neuen Anlage." /> }),
  ]), [owner, disabled, onSelect])
  const table = useTable({ features, columns, data: valid ? data.items : [], getRowId: (row) => row.id,
    manualPagination: true, autoResetPageIndex: false, rowCount: valid ? data.total : 0,
    state: { pagination }, onPaginationChange: setPagination,
  })
  return <div className="flex min-w-0 flex-col gap-4">
    <InputGroup>
      <InputGroupInput aria-label="Anschaffungen durchsuchen" placeholder="Beleg, Buchungstext, Datum oder Betrag suchen …" disabled={disabled} value={search} onChange={(event) => { setSearch(event.target.value); setPagination((value) => ({ ...value, pageIndex: 0 })) }} />
      <InputGroupAddon><SearchIcon /></InputGroupAddon>
    </InputGroup>
    <ResourceState loading={resource.loading} error={resource.error ?? (!resource.loading && !valid ? "Die Anschaffungsliste konnte nicht bestätigt werden." : null)} empty={valid ? !data.items.length : false} onRetry={() => setRevision((value) => value + 1)} emptyTitle={documentId && !search ? "Anschaffung noch nicht gebucht oder bereits zugeordnet" : "Keine passende Anschaffung"} emptyDescription={search ? "Ändere die Suche. Sie durchsucht alle geeigneten Anschaffungen, nicht nur diese Seite." : "Benötigt wird eine geeignete, festgeschriebene EUR-Anschaffung mit Originalbeleg und unterstütztem Anlagenkonto. Aus einem ungebuchten Beleg wird hier keine Anschaffungsbuchung erzeugt."}>
      <div className="min-w-0 overflow-hidden rounded-xl border"><Table aria-label="Geeignete Anschaffungen" className="min-w-[640px]">
        <TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id}>{group.headers.map((header) => <TableHead key={header.id} scope="col"><table.FlexRender header={header} /></TableHead>)}</TableRow>)}</TableHeader>
        <TableBody>{table.getRowModel().rows.map((row) => <TableRow key={row.id}>{row.getAllCells().map((cell) => <TableCell key={cell.id}><table.FlexRender cell={cell} /></TableCell>)}</TableRow>)}</TableBody>
      </Table></div>
    </ResourceState>
    {valid && <BookkeepingPagination page={data.page} total={data.total} pageSize={data.page_size} onPage={(page) => table.setPageIndex(page - 1)} label="Anschaffungen" disabled={resource.loading || disabled} />}
  </div>
}
