"use client"
import { useRemovalPending } from "@/components/removal/removal-workflow"

import { useId, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { type BookkeepingOwner, type BookkeepingSource } from "@/lib/bookkeeping-api"
import {
  AssetUiError, accountLabel, assetMethodLabels, assetOwnerKey, assetPath, readAsset,
  verifyAssetDepreciation, verifyAssetMetadata, type AssetCategory, type AssetDetail,
  type AssetScheduleRow, type PendingAssetWrite,
} from "@/lib/bookkeeping-assets"
import { formatDate, formatMoney } from "@/lib/invoices"
import { AssetSchedule } from "./asset-schedule"
import { AssetWriteNotice, useAssetWrite } from "./asset-write"
import { BookkeepingDrawer, BookkeepingDrawerActions, ResourceState } from "./bookkeeping-shared"
import { SourceLinks } from "./bookkeeping-sources"
import { useBookkeepingResource } from "./use-bookkeeping-resource"
import { RecordRemoval } from "./record-removal"

type Props = { owner: BookkeepingOwner; assetId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void }
export function AssetDrawer(props: Props) {
  return <AssetDrawerContent key={`${assetOwnerKey(props.owner)}:${props.assetId}`} {...props} />
}
function AssetDrawerContent({ owner, assetId, opener, onClosed, onSaved }: Props) {
  const [revision, setRevision] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [removed, setRemoved] = useState(false)
  const resource = useBookkeepingResource<AssetDetail>(owner, `/v1/assets/${encodeURIComponent(assetId)}`, revision)
  const write = useAssetWrite(owner, `asset:${assetId}`)
  function saved(title: string) {
    write.confirmed(); setDirty(false); setRevision((value) => value + 1)
    toast.add({ title, type: "success", timeout: 5000 }); onSaved()
  }
  function verify() {
    const pending = write.pending
    if (!pending || pending.kind === "create" || pending.assetId !== assetId) return
    void write.perform(async (signal) => {
      const verified = pending.kind === "metadata" ? await verifyAssetMetadata(owner, pending, signal)
        : await verifyAssetDepreciation(owner, pending, signal)
      signal.throwIfAborted(); saved(pending.kind === "metadata" ? "Name und Notiz gespeichert und geprüft"
        : verified.schedule.find((row) => row.year === pending.row.year)?.pending ? "AfA-Entwurf und Journalzuordnung bestätigt" : "Festgeschriebene AfA und Journalzuordnung bestätigt")
    })
  }
  const asset = resource.data
  const valid = asset?.id === assetId && Array.isArray(asset.schedule) && Array.isArray(asset.documents) && Array.isArray(asset.children)
  return <BookkeepingDrawer title={valid ? asset.name : "Anlage"} description={valid ? asset.inventory_number : "Anschaffung, Abschreibungsplan und gebuchte AfA nachvollziehen."} opener={opener} onClosed={onClosed} busy={write.busy} dirty={dirty} finalFocus={removed ? () => document.getElementById("bookkeeping-title") : undefined}>
    <div className="flex min-w-0 flex-col gap-5">
      <AssetWriteNotice {...write} onVerify={verify} />
      <ResourceState loading={resource.loading} error={resource.error ?? (!resource.loading && !valid ? "Die Anlage konnte nicht bestätigt werden." : null)} empty={false} onRetry={() => setRevision((value) => value + 1)} emptyTitle="Anlage nicht gefunden" emptyDescription="Die Anlage ist in dieser Sitzung nicht verfügbar.">
        {valid && <AssetDetailContent key={`${asset.id}:${revision}`} owner={owner} asset={{ ...asset, archived: removed || asset.archived }} write={write} onDirty={setDirty} onSaved={saved} onSourceSaved={onSaved} onReload={() => setRevision((value) => value + 1)} onRemoved={() => { setRemoved(true); setDirty(false); onSaved(); setRevision((value) => value + 1) }} />}
      </ResourceState>
    </div>
  </BookkeepingDrawer>
}
function AssetDetailContent({ owner, asset, write, onDirty, onSaved, onSourceSaved, onReload, onRemoved }: {
  owner: BookkeepingOwner; asset: AssetDetail; write: ReturnType<typeof useAssetWrite>;
  onDirty: (dirty: boolean) => void; onSaved: (title: string) => void; onSourceSaved: () => void; onReload: () => void; onRemoved: () => void;
}) {
  const fieldId = useId()
  const category = useBookkeepingResource<AssetCategory>(owner, asset.category_id ? `/v1/asset-categories/${encodeURIComponent(asset.category_id)}` : null)
  const [name, setName] = useState(asset.name)
  const [notes, setNotes] = useState(asset.notes)
  const [confirm, setConfirm] = useState<{ row: AssetScheduleRow; opener: HTMLElement } | null>(null)
  const confirmOpener = useRef<HTMLElement | null>(null)
  const removalPending = useRemovalPending("assets", owner)
  const locked = !!asset.archived || removalPending || write.busy || !!write.pending || !!write.storageError
  const dirty = name !== asset.name || notes !== asset.notes
  const disposal = asset.disposal
  const firstUnposted = asset.schedule.filter((row) => row.amount > 0 && !row.posted).sort((a, b) => a.year - b.year)[0]
  const nextDepreciation = firstUnposted && !firstUnposted.pending && !firstUnposted.booking_id && !firstUnposted.journal_draft_version && !firstUnposted.journal_group_id ? firstUnposted : undefined
  const sources: BookkeepingSource[] = [
    ...(asset.booking_id ? [{ kind: "booking" as const, id: asset.booking_id, label: "Anschaffungsbuchung öffnen" }] : []),
    ...(asset.parent_id ? [{ kind: "asset" as const, id: asset.parent_id, label: "Übergeordnete Anlage öffnen" }] : []),
    ...asset.children.map((child) => ({ kind: "asset" as const, id: child.id, label: `${child.inventory_number} · ${child.name}` })),
  ]
  function edit() {
    if (locked || !dirty || !name.trim() || name.trim().length > 255) return
    const intent: Extract<PendingAssetWrite, { kind: "metadata" }> = { kind: "metadata", assetId: asset.id, name, notes }
    void write.perform(async (signal) => {
      await write.send(intent, assetPath(asset.id), "PUT", { name, notes }, signal)
      await verifyAssetMetadata(owner, intent, signal)
      signal.throwIfAborted(); onSaved("Name und Notiz gespeichert und geprüft")
    })
  }
  function depreciate() {
    if (!confirm || locked || dirty || !asset.fixed_asset_coa_id || !asset.depreciation_coa_id) return
    const intent: Extract<PendingAssetWrite, { kind: "depreciation" }> = {
      kind: "depreciation", assetId: asset.id, row: confirm.row,
      fixedId: asset.fixed_asset_coa_id, expenseId: asset.depreciation_coa_id,
    }
    void write.perform(async (signal) => {
      // Confirm against the current immutable plan before dispatching a write.
      const fresh = await readAsset(owner, asset.id, signal)
      const row = fresh.schedule.find((item) => item.year === intent.row.year)
      if (fresh.archived || !row || row.posted || row.pending || row.booking_id || row.journal_draft_version || row.journal_group_id || fresh.disposal || fresh.plan_version !== asset.plan_version ||
          fresh.schedule_status !== "frozen" || row.amount !== intent.row.amount ||
          row.book_value_start !== intent.row.book_value_start || row.book_value_end !== intent.row.book_value_end ||
          fresh.fixed_asset_coa_id !== intent.fixedId || fresh.depreciation_coa_id !== intent.expenseId)
        throw new AssetUiError("Der Anlagenstand hat sich geändert. Schließe die Bestätigung und lade die Anlage erneut.")
      const response = await write.send<{ posted: boolean; pending?: boolean; journal_draft_version?: string | null; journal_group_id?: string | null; reason?: string; booking_id?: string }>(intent, `${assetPath(asset.id)}/depreciations`, "POST", { year: row.year }, signal)
      if (!response.posted && response.reason === "no_depreciation") {
        write.confirmed(); setConfirm(null)
        throw new AssetUiError("Für dieses Jahr wurde keine neue AfA gebucht. Bitte den Anlagenstand neu laden.")
      }
      const target = { ...intent, bookingId: response.booking_id, journalGroupId: response.journal_group_id ?? undefined, journalDraftVersion: response.journal_draft_version }
      write.checkpoint(target)
      const verified = await verifyAssetDepreciation(owner, target, signal)
      signal.throwIfAborted()
      const stableFocus = confirmOpener.current?.closest('[data-slot="drawer-popup"]')?.querySelector<HTMLElement>('[aria-label="Drawer schließen"]')
      if (stableFocus) confirmOpener.current = stableFocus
      setConfirm(null); onSaved(verified.schedule.find((item) => item.year === row.year)?.pending ? "AfA-Entwurf erzeugt und konkrete Journalzeile geprüft" : "Festgeschriebene AfA und konkrete Journalzeile geprüft")
    })
  }
  return <div className="flex min-w-0 flex-col gap-6">
    <BookkeepingDrawerActions><RecordRemoval resource="assets" owner={owner} record={asset} label="Anlage" disabled={locked || dirty || !!confirm}
      description="Vor dem Entfernen wird die Verwendung dieser Anlage geprüft. Eine festgeschriebene Anschaffung, gebuchte AfA oder ein dokumentierter Abgang können die Entfernung sperren. Entfernen ersetzt keinen Anlagenabgang; Originale und Historie bleiben erhalten."
      onRemoved={onRemoved} />
      <Button variant="outline" disabled={write.busy || dirty} onClick={onReload}>Aktualisieren</Button>
      {!asset.archived && <Button disabled={locked || !dirty || !name.trim()} className="h-auto min-h-8 whitespace-normal" onClick={edit}>{write.busy && <Spinner data-icon="inline-start" />}Änderungen speichern</Button>}
      {!asset.archived && !disposal && asset.schedule_status === "frozen" && nextDepreciation && <Button variant="outline" disabled={locked || dirty || !asset.fixed_asset_account || !asset.depreciation_account} onClick={(event) => { confirmOpener.current = event.currentTarget; setConfirm({ row: nextDepreciation, opener: event.currentTarget }) }}>AfA {nextDepreciation.year} vorbereiten</Button>}
    </BookkeepingDrawerActions>
    <div className="flex flex-wrap gap-2">
      {asset.archived && <Badge variant="outline">Archiviert</Badge>}
      <Badge variant={asset.schedule_status === "frozen" ? "secondary" : "outline"}>{asset.schedule_status === "frozen" ? "Gesicherter Plan" : "Planbasis prüfen"}</Badge>
      {disposal && <Badge variant="outline">{disposal.pending ? "Abgang vorgemerkt am" : disposal.posted ? "Abgegangen am" : "Abgang dokumentiert am"} {formatDate(disposal.disposed_at)}</Badge>}

    </div>
    {asset.schedule_status !== "frozen" && <Alert><AlertTitle>Ungeklärte Planbasis</AlertTitle><AlertDescription>Historisch gespeicherte Beträge bleiben sichtbar. Daraus wird kein bestätigter neuer Plan abgeleitet; weitere AfA ist gesperrt.</AlertDescription></Alert>}
    <dl className="grid min-w-0 grid-cols-1 gap-4 text-sm sm:grid-cols-2">
      <div><dt className="text-muted-foreground">Inventarnummer</dt><dd>{asset.inventory_number}</dd></div>
      <div><dt className="text-muted-foreground">Kategorie</dt><dd>{category.data?.id === asset.category_id ? category.data.name : category.loading ? "Wird geladen …" : asset.category_id ? "Kategorie nicht bestätigt" : "Nicht hinterlegt"}</dd></div>
      <div><dt className="text-muted-foreground">Anschaffung</dt><dd>{formatDate(asset.acquired_at)}</dd></div>
      <div><dt className="text-muted-foreground">Anschaffungswert</dt><dd className="tabular-nums">{formatMoney(asset.cost)}</dd></div>
      <div><dt className="text-muted-foreground">Abschreibungsmethode</dt><dd>{assetMethodLabels[asset.method] ?? "Methode nicht bestätigt"}{asset.method === "declining" && asset.declining_rate_pct != null ? ` · ${asset.declining_rate_pct.toLocaleString("de-DE")} %` : ""}</dd></div>
      <div><dt className="text-muted-foreground">Nutzungsdauer</dt><dd>{asset.useful_life_years == null ? "Nicht bestätigt" : `${asset.useful_life_years.toLocaleString("de-DE")} Jahre`}</dd></div>
      <div><dt className="text-muted-foreground">Anlagenkonto</dt><dd className="break-words">{accountLabel(asset.fixed_asset_account)}</dd></div>
      <div><dt className="text-muted-foreground">AfA-Konto</dt><dd className="break-words">{accountLabel(asset.depreciation_account)}</dd></div>
    </dl>
    <section className="flex min-w-0 flex-col gap-3" aria-label="Anlagenursprung und Originale"><h3 className="font-medium">Ursprung und Originalbelege</h3><SourceLinks owner={owner} sources={sources} documents={asset.documents} onSaved={onSourceSaved} /></section>
    <Separator />
    {asset.archived ? <section className="flex flex-col gap-3"><h3 className="font-medium">Name und Notiz</h3><p className="break-words text-sm">{asset.name}</p><p className="whitespace-pre-wrap break-words text-sm">{asset.notes || "Keine Notiz hinterlegt."}</p></section> : <FieldSet disabled={locked}><FieldLegend>Name und Notiz</FieldLegend><FieldGroup>
      <Field data-invalid={!name.trim()}><FieldLabel htmlFor={`${fieldId}-name`}>Name der Anlage</FieldLabel><Input id={`${fieldId}-name`} maxLength={255} value={name} aria-invalid={!name.trim()} onChange={(event) => { setName(event.target.value); onDirty(event.target.value !== asset.name || notes !== asset.notes) }} /></Field>
      <Field><FieldLabel htmlFor={`${fieldId}-notes`}>Notiz</FieldLabel><Textarea id={`${fieldId}-notes`} value={notes} onChange={(event) => { setNotes(event.target.value); onDirty(name !== asset.name || event.target.value !== asset.notes) }} /></Field>

    </FieldGroup></FieldSet>}
    <Separator />
    <section className="flex min-w-0 flex-col gap-3" aria-label="Abschreibungsverlauf"><h3 className="font-medium">Abschreibungsverlauf</h3>

      {dirty && <p className="text-sm text-muted-foreground">Vor einer AfA-Buchung zuerst Name und Notiz speichern oder die Änderungen zurücknehmen.</p>}
      <AssetSchedule owner={owner} schedule={asset.schedule} reviewed={asset.schedule_status === "frozen"} />
    </section>
    {disposal && <section className="flex min-w-0 flex-col gap-3" aria-label="Vorhandener Anlagenabgang"><Separator /><h3 className="font-medium">Dokumentierter Abgang</h3>
      <p className="text-sm">{formatDate(disposal.disposed_at)} · {disposal.kind === "invoiced-sale" ? "Belegter Verkauf" : "Aussonderung"}</p>
      <p className="whitespace-pre-wrap break-words text-sm">{disposal.reason}</p>
      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2"><div><dt className="text-muted-foreground">AfA im Abgangsjahr</dt><dd>{formatMoney(disposal.depreciation_amount)}</dd></div><div><dt className="text-muted-foreground">{disposal.pending ? "Restbuchwert zur Ausbuchung vorgemerkt" : disposal.posted ? "Ausgebuchter Restbuchwert" : "Dokumentierter Restbuchwert"}</dt><dd>{formatMoney(disposal.residual_book_value)}</dd></div></dl>
      <SourceLinks owner={owner} documents={[]} sources={[
        { kind: "document", id: disposal.document_id, label: "Abgangsnachweis öffnen" },
        ...(disposal.sale_invoice_id ? [{ kind: "invoice" as const, id: disposal.sale_invoice_id, label: "Verkaufsrechnung öffnen" }] : []),
        ...(disposal.sale_revenue_booking_id ? [{ kind: "booking" as const, id: disposal.sale_revenue_booking_id, label: "Verkaufsbuchung öffnen" }] : []),
        ...(disposal.depreciation_booking_id ? [{ kind: "booking" as const, id: disposal.depreciation_booking_id, label: "AfA zum Abgang öffnen" }] : []),
        ...(disposal.residual_booking_id ? [{ kind: "booking" as const, id: disposal.residual_booking_id, label: "Restbuchwertausbuchung öffnen" }] : []),
      ]} onSaved={onSourceSaved} />

    </section>}
    <AlertDialog open={!!confirm} onOpenChange={(open) => { if (!open && !write.busy) setConfirm(null) }}>
      <AlertDialogContent finalFocus={confirmOpener}>
        <AlertDialogHeader><AlertDialogTitle>AfA {confirm?.row.year} als Journalentwurf erzeugen?</AlertDialogTitle><AlertDialogDescription>Für {asset.inventory_number} wird die Jahres-AfA mit Buchungsdatum 31.12.{confirm?.row.year} als geschützter Journalentwurf erzeugt. Sie ist nicht frei bearbeitbar und wird erst beim Sperren der Periode festgeschrieben. Bis dahin zählt sie nicht zur gebuchten AfA.</AlertDialogDescription></AlertDialogHeader>
        {confirm && <dl className="flex min-w-0 flex-col gap-3 text-sm"><div><dt className="text-muted-foreground">Betrag</dt><dd>{formatMoney(confirm.row.amount)}</dd></div><div><dt className="text-muted-foreground">Soll</dt><dd className="break-words">{accountLabel(asset.depreciation_account)}</dd></div><div><dt className="text-muted-foreground">Haben</dt><dd className="break-words">{accountLabel(asset.fixed_asset_account)}</dd></div></dl>}
        {(write.error || write.pending) && <Alert variant="destructive"><AlertTitle>{write.pending ? "Ergebnis ungeklärt" : "Nicht gebucht"}</AlertTitle><AlertDescription>{write.error ?? "Anlage und Journalbuchung werden geprüft."}{write.pending && <p>Keine erneute Ausführung. Nach Schließen dieser Bestätigung den gespeicherten Stand im Anlagendetail prüfen.</p>}</AlertDescription></Alert>}
        <AlertDialogFooter><AlertDialogCancel disabled={write.busy}>Zurück</AlertDialogCancel><AlertDialogAction className="h-auto min-h-8 whitespace-normal" disabled={locked || dirty} onClick={depreciate}>{write.busy && <Spinner data-icon="inline-start" />}AfA-Entwurf jetzt erzeugen</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}
