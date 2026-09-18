"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { createColumnHelper, rowPaginationFeature, tableFeatures, useTable } from "@tanstack/react-table"
import { MoreHorizontalIcon, PlusIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { RemovalAction, RemovalRecovery } from "@/components/removal/removal-workflow"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { type BookkeepingOwner } from "@/lib/bookkeeping-api"
import { assetIssue, assetOwnerKey, assetStatusLabels, type AssetRegister, type AssetRegisterRow } from "@/lib/bookkeeping-assets"
import { formatDate, formatMoney } from "@/lib/invoices"
import { AssetCreateDrawer } from "./asset-create-drawer"
import { AssetDrawer } from "./asset-drawer"
import { BookkeepingPagination, BookkeepingSelect, ResourceState } from "./bookkeeping-shared"
import { SourceLinks } from "./bookkeeping-sources"
import { useBookkeepingResource } from "./use-bookkeeping-resource"

const features = tableFeatures({ rowPaginationFeature, columnMeta: {} as { className?: string } })
const helper = createColumnHelper<typeof features, AssetRegisterRow>()
type OpenAsset = (id: string, opener: HTMLElement) => void
function AssetActions({ asset, owner, onOpen, onRemoved }: { asset: AssetRegisterRow; owner: BookkeepingOwner; onOpen: OpenAsset; onRemoved: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null)
  return <div className="flex items-center gap-2"><DropdownMenu>
    <DropdownMenuTrigger ref={trigger} render={<Button variant="ghost" size="icon-sm" aria-label={`Aktionen für ${asset.inventory_number}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger>
    <DropdownMenuContent align="end"><DropdownMenuGroup><DropdownMenuItem onClick={() => { if (trigger.current) onOpen(asset.id, trigger.current) }}>Anlage ansehen</DropdownMenuItem></DropdownMenuGroup></DropdownMenuContent>
  </DropdownMenu>
    {!asset.archived && asset.can_delete === true && <RemovalAction resource="assets" owner={owner} record={asset} label="Anlage"
      description="Die Anlage wird aus der aktiven Liste entfernt. Originale und Historie bleiben erhalten. Die Entfernung ist kein Anlagenabgang und erzeugt keine Buchung."
      onRemoved={onRemoved} finalFocus={() => document.getElementById("bookkeeping-title")} />}
  </div>
}
type Props = { owner: BookkeepingOwner; year: number; sourceDocumentId?: string }
export function AssetsTab(props: Props) {
  return <AssetsContent key={`${assetOwnerKey(props.owner)}:${props.year}:${props.sourceDocumentId ?? ""}`} {...props} />
}
function AssetsContent({ owner, year: initialYear, sourceDocumentId }: Props) {
  const [year, setYear] = useState(initialYear)
  const [search, setSearch] = useState("")
  const [status, setStatus] = useState("all")
  const archived = false
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: 25 })
  const [revision, setRevision] = useState(0)
  const [selection, setSelection] = useState<{ id?: string; opener: HTMLElement } | null>(null)
  const refreshOnClose = useRef(false)
  const params = new URLSearchParams({ year: String(year), search, page: String(pagination.pageIndex + 1), limit: String(pagination.pageSize) })
  params.set("archived", String(archived))
  if (status !== "all") params.set("status", status)
  const resource = useBookkeepingResource<AssetRegister>(owner, `/v1/assets/register?${params}`, revision)
  const data = resource.data
  const valid = data && data.year === year && Array.isArray(data.items) && Array.isArray(data.years) && Array.isArray(data.issues) && Number.isSafeInteger(data.total) && data.total >= data.items.length && data.page === pagination.pageIndex + 1 && data.page_size === pagination.pageSize && new Set(data.items.map((item) => item.id)).size === data.items.length
  const archiveMatches = valid && data.items.every((row) => !!row.archived === archived)
  const openAsset = useCallback<OpenAsset>((id, opener) => setSelection({ id, opener }), [])
  const removed = useCallback(() => setRevision((value) => value + 1), [])
  const columns = useMemo(() => helper.columns([
    helper.accessor("name", { header: "Anlage", cell: ({ row }) => <div className="flex min-w-0 max-w-64 flex-col items-start gap-1.5 whitespace-normal">
      <Button data-asset-open variant="link" className="h-auto max-w-full justify-start whitespace-normal p-0 text-left" onClick={(event) => openAsset(row.original.id, event.currentTarget)}>{row.original.name}</Button>
      <span className="text-xs text-muted-foreground">{row.original.inventory_number} · {row.original.category_name ?? "Kategorie nicht hinterlegt"}</span>
      {row.original.archived && <Badge variant="outline">Archiviert</Badge>}
    </div> }),
    helper.accessor("acquired_at", { header: "Anschaffung", cell: ({ row }) => <div className="flex max-w-64 flex-col gap-1.5"><span>{formatDate(row.original.acquired_at)}</span><SourceLinks owner={owner} sources={[]} documents={row.original.documents} /></div> }),
    helper.accessor("cost", { header: "Anschaffungswert", meta: { className: "text-right tabular-nums" }, cell: ({ row }) => formatMoney(row.original.cost) }),
    helper.accessor("planned_depreciation", { header: `AfA ${year}`, cell: ({ row }) => <div className="flex flex-col gap-1"><span className="tabular-nums">Plan: {row.original.planned_depreciation == null ? "Nicht bestätigt" : formatMoney(row.original.planned_depreciation)}</span><span className="tabular-nums">Gebucht: {formatMoney(row.original.posted_depreciation)}</span>{row.original.pending_depreciation_years.length > 0 && <span className="max-w-48 whitespace-normal text-xs text-muted-foreground">Offene AfA: {row.original.pending_depreciation_years.join(", ")}</span>}</div> }),
    helper.accessor("book_value_start", { header: `Buchwert 01.01.${year}`, meta: { className: "text-right tabular-nums" }, cell: ({ row }) => row.original.book_value_start == null ? "Nicht bestätigt" : formatMoney(row.original.book_value_start) }),
    helper.accessor("book_value", { header: `Buchwert 31.12.${year}`, meta: { className: "text-right tabular-nums" }, cell: ({ row }) => <div className="flex flex-col items-end gap-1">{row.original.book_value == null ? "Nicht bestätigt" : formatMoney(row.original.book_value)}<span className="text-xs text-muted-foreground">{row.original.reconciliation_status === "reconciled" ? "Journal abgestimmt" : "Abstimmung erforderlich"}</span></div> }),
    helper.accessor("asset_status", { header: "Status", cell: ({ row }) => <div className="flex flex-col items-start gap-1.5"><Badge variant="secondary">{assetStatusLabels[row.original.asset_status] ?? "Nicht bestätigt"}</Badge>{row.original.reconciliation_status !== "reconciled" && <Badge variant="outline">Prüfen</Badge>}</div> }),
    helper.display({ id: "actions", header: () => <span className="sr-only">Aktionen</span>, cell: ({ row }) => <AssetActions asset={row.original} owner={owner} onOpen={openAsset} onRemoved={removed} /> }),
  ]), [owner, openAsset, removed, year])
  const table = useTable({ features, columns, data: archiveMatches ? data.items : [], getRowId: (item) => item.id,
    manualPagination: true, autoResetPageIndex: false, rowCount: valid ? data.total : 0,
    state: { pagination }, onPaginationChange: setPagination,
  })
  const years = [...new Set([initialYear, year, ...(valid ? data.years : [])])].sort((a, b) => b - a)
  function resetPage() { setPagination((value) => ({ ...value, pageIndex: 0 })) }
  function saved() { refreshOnClose.current = true }
  function close() {
    setSelection(null)
    // Keep the exact row/menu opener mounted through the Drawer's close.
    if (refreshOnClose.current) { refreshOnClose.current = false; setRevision((value) => value + 1) }
  }
  return <div className="flex min-w-0 flex-col gap-4">
    <RemovalRecovery resource="assets" owner={owner} onRemoved={() => setRevision((value) => value + 1)} finalFocus={() => document.getElementById("bookkeeping-title")} />
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">

      <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1"><InputGroupInput aria-label="Anlagen durchsuchen" placeholder="Anlage oder Inventarnummer suchen …" value={search} onChange={(event) => { setSearch(event.target.value); resetPage() }} /><InputGroupAddon><SearchIcon /></InputGroupAddon></InputGroup>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <BookkeepingSelect label="Anlagenstatus" value={status} options={[{ value: "all", label: "Alle Status" }, ...Object.entries(assetStatusLabels).map(([value, label]) => ({ value, label }))]} onChange={(value) => { setStatus(value); resetPage() }} />
        <BookkeepingSelect label="Anlagenjahr" value={String(year)} options={years.map((value) => ({ value: String(value), label: String(value) }))} onChange={(value) => { setYear(Number(value)); resetPage() }} />
        {(search || status !== "all" || year !== initialYear) && <Button variant="ghost" size="icon" aria-label="Anlagenfilter zurücksetzen" onClick={() => { setSearch(""); setStatus("all"); setYear(initialYear); resetPage() }}><XIcon /></Button>}
        <Button variant="outline" size="icon" aria-label="Anlagenverzeichnis aktualisieren" disabled={resource.loading || !!selection} onClick={() => setRevision((value) => value + 1)}><RefreshCwIcon /></Button>
      </div>
      {!archived && <Button className="h-auto min-h-8 w-fit max-w-full whitespace-normal sm:ml-auto" onClick={(event) => setSelection({ opener: event.currentTarget })}><PlusIcon data-icon="inline-start" />{sourceDocumentId ? "Anlage aus diesem Beleg erfassen" : "Anlage erfassen"}</Button>}
    </div>
    <p className="text-sm text-muted-foreground">Bestand bis 31.12.{year}. Plan-AfA und tatsächlich gebuchte AfA bleiben getrennt. Buchwerte beruhen auf dem Journal; ungeklärte Werte sind nicht bestätigt.</p>
    {archived && <Alert><AlertTitle>Archivierte Anlagen</AlertTitle><AlertDescription>Nur lesbar. Eine Entfernung ist kein Anlagenabgang und keine Restbuchwertausbuchung. Verknüpfte festgeschriebene Anschaffungen und AfA bleiben geschützt.</AlertDescription></Alert>}
    {valid && data.issues.length > 0 && <Alert><AlertTitle>Anlagenabstimmung prüfen</AlertTitle><AlertDescription><ul className="flex list-disc flex-col gap-1 pl-4">{[...new Set(data.issues.map((issue) => issue.code))].map((code) => <li key={code}>{assetIssue(code)}</li>)}</ul></AlertDescription></Alert>}
    <ResourceState loading={resource.loading} error={resource.error ?? (!resource.loading && !archiveMatches ? "Das Anlagenverzeichnis konnte nicht bestätigt werden." : null)} empty={valid ? !data.items.length : false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Keine Anlagen in dieser Auswahl" emptyDescription={archived ? "In dieser Auswahl sind keine archivierten Anlagen vorhanden. Jahr, Status oder Suche ändern." : "Ändere Jahr, Status oder Suche. Eine neue Anlage benötigt eine geeignete, bereits festgeschriebene Anschaffung mit Beleg."}>
      <div className="min-w-0 overflow-hidden rounded-xl border bg-background"><Table aria-label={`Anlagenverzeichnis ${year}`} className="min-w-[1120px]">
        <TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id}>{group.headers.map((header) => <TableHead key={header.id} scope="col" className={header.column.columnDef.meta?.className}><table.FlexRender header={header} /></TableHead>)}</TableRow>)}</TableHeader>
        <TableBody>{table.getRowModel().rows.map((row) => <TableRow key={row.id} data-asset-id={row.id} className="cursor-pointer" onClick={(event) => {
          const target = event.target
          if (!(target instanceof Element)) return
          const control = target.closest('button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"])')
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !event.currentTarget.contains(target) || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
          const button = event.currentTarget.querySelector<HTMLButtonElement>("[data-asset-open]")
          if (button) openAsset(row.original.id, button)
        }}>{row.getAllCells().map((cell) => <TableCell key={cell.id} className={cell.column.columnDef.meta?.className}><table.FlexRender cell={cell} /></TableCell>)}</TableRow>)}</TableBody>
      </Table></div>
    </ResourceState>
    {valid && <BookkeepingPagination page={data.page} total={data.total} pageSize={data.page_size} onPage={(page) => table.setPageIndex(page - 1)} label="Anlagen" disabled={resource.loading} />}
    {selection?.id ? <AssetDrawer owner={owner} assetId={selection.id} opener={selection.opener} onClosed={close} onSaved={saved} /> : selection && <AssetCreateDrawer owner={owner} documentId={sourceDocumentId} opener={selection.opener} onClosed={close} onSaved={saved} />}
  </div>
}
