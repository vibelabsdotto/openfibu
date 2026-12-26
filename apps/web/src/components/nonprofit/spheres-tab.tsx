import { useState } from "react"
import { LightbulbIcon } from "lucide-react"
import { BookkeepingPagination, BookkeepingSelect, ResourceState } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { formatAmount, formatDate } from "@/lib/format"
import Link from "@/lib/navigation"
import { useCompanyForm } from "@/lib/company-form"
import { SPHERES, type Sphere, type SphereBookings, type SphereOption } from "@/lib/nonprofit"
import { useWrite, WriteError } from "./parts"

const PAGE = 50
export function SpheresTab({ owner, year }: { owner: BookkeepingOwner; year: number }) {
  const spheres = useCompanyForm(owner.userId)?.spheres ?? SPHERES
  const [filter, setFilter] = useState("unassigned")
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const resource = useBookkeepingResource<SphereBookings>(owner, `/v1/spheres/bookings?year=${year}&sphere=${filter}&page=${page}&limit=${PAGE}`, revision)
  const { busy, error, write } = useWrite(owner)
  const data = resource.data
  const rows = data?.data ?? []
  const chosen = selected.filter((id) => rows.some((row) => row.id === id))
  const suggested = rows.filter((row) => row.suggestion)
  async function assign(items: { booking_id: string; sphere: Sphere | null }[]) {
    const result = await write<{ changed: number }>("PUT", "/v1/spheres/bookings", { items })
    if (!result) return
    setSelected([])
    // The last page can become empty when its rows leave the filter.
    if (filter !== "all" && items.length === rows.length) setPage(1)
    setRevision((value) => value + 1)
  }
  const count = (key: keyof SphereBookings["counts"]) => data ? ` (${data.counts[key]})` : ""
  return <div className="flex min-w-0 flex-col gap-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <BookkeepingSelect label="Anzeigen" value={filter} onChange={(value) => { setFilter(value); setPage(1); setSelected([]) }} options={[
        { value: "unassigned", label: `Ohne Bereich${count("unassigned")}` },
        { value: "all", label: `Alle${count("all")}` },
        ...spheres.map((item) => ({ value: item.value, label: `${item.label}${count(item.value)}` })),
      ]} />
      {suggested.length > 0 && <Button variant="outline" disabled={busy} onClick={() => void assign(suggested.map((row) => ({ booking_id: row.id, sphere: row.suggestion!.sphere })))}>
        <LightbulbIcon data-icon="inline-start" />{suggested.length === 1 ? "Vorschlag" : `${suggested.length} Vorschläge`} übernehmen</Button>}
    </div>
    <WriteError error={error} />
    {chosen.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm" role="group" aria-label="Auswahl zuordnen">
      <span className="tabular-nums">{chosen.length} ausgewählt:</span>
      {spheres.map((item) => <Button key={item.value} size="sm" variant="outline" disabled={busy} onClick={() => void assign(chosen.map((id) => ({ booking_id: id, sphere: item.value })))}>{item.label}</Button>)}
    </div>}
    <ResourceState loading={resource.loading} error={resource.error} empty={!!data && rows.length === 0} onRetry={() => setRevision((value) => value + 1)}
      emptyTitle={filter === "unassigned" && data?.counts.all ? "Alles zugeordnet" : "Keine Buchungen"}
      emptyDescription={filter === "unassigned" && data?.counts.all ? `Alle ${data.counts.all} Buchungen aus ${year} haben einen Bereich.` : `Für ${year} gibt es hier noch nichts.`}>
      <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
        <Table aria-label="Buchungen und Bereiche">
          <TableHeader><TableRow>
            <TableHead className="w-10 pl-4"><Checkbox aria-label="Alle auswählen" checked={rows.length > 0 && chosen.length === rows.length} indeterminate={chosen.length > 0 && chosen.length < rows.length} onCheckedChange={(value) => setSelected(value ? rows.map((row) => row.id) : [])} /></TableHead>
            <TableHead>Buchung</TableHead>
            <TableHead className="text-right">Betrag</TableHead>
            <TableHead className="hidden pr-4 md:table-cell">Bereich</TableHead>
          </TableRow></TableHeader>
          <TableBody>{rows.map((row) => {
            const field = <SpherePicker spheres={spheres} value={row.sphere} suggestion={row.suggestion} disabled={busy} onChange={(sphere) => void assign([{ booking_id: row.id, sphere }])} />
            return <TableRow key={row.id}>
              <TableCell className="pl-4 align-top"><Checkbox aria-label={`${row.text || row.account_name} auswählen`} checked={chosen.includes(row.id)} onCheckedChange={(value) => setSelected(value ? [...chosen, row.id] : chosen.filter((id) => id !== row.id))} /></TableCell>
              <TableCell className="w-full max-w-0 whitespace-normal align-top">
                <Link href={`/bookkeeping?booking=${row.id}`} className="font-medium break-words underline-offset-4 hover:underline">{row.text || row.contact || row.account_name}</Link>
                <span className="mt-0.5 block text-xs break-words text-muted-foreground">{formatDate(row.date)} · {row.account} {row.account_name}{row.contact ? ` · ${row.contact}` : ""}</span>
                {row.draft && <Badge variant="outline" className="mt-1">Entwurf</Badge>}
                <div className="mt-2 md:hidden">{field}</div>
              </TableCell>
              <TableCell className="text-right align-top tabular-nums">{formatAmount(row.direction === "income" ? row.amount : -row.amount)}</TableCell>
              <TableCell className="hidden w-72 pr-4 align-top md:table-cell">{field}</TableCell>
            </TableRow>
          })}</TableBody>
        </Table>
      </div>
      {data && <BookkeepingPagination page={page} total={data.total} pageSize={PAGE} onPage={(next) => { setPage(next); setSelected([]) }} label="Buchungen" disabled={busy} />}
    </ResourceState>
  </div>
}
function SpherePicker({ spheres, value, suggestion, disabled, onChange }: { spheres: readonly SphereOption[]; value: Sphere | null; suggestion: { sphere: Sphere; reason: string } | null; disabled: boolean; onChange: (sphere: Sphere | null) => void }) {
  return <div className="flex min-w-0 flex-col items-start gap-1">
    <BookkeepingSelect label="Bereich" value={value ?? ""} disabled={disabled} onChange={(next) => onChange(next ? next as Sphere : null)} options={[{ value: "", label: "Ohne Bereich" }, ...spheres]} />
    {suggestion && <Button variant="link" size="sm" className="h-auto max-w-full px-0 text-left whitespace-normal" title={suggestion.reason} disabled={disabled} onClick={() => onChange(suggestion.sphere)}>
      <LightbulbIcon data-icon="inline-start" />{spheres.find((item) => item.value === suggestion.sphere)?.label}</Button>}
  </div>
}
