"use client"

import { useCallback, useId, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"
import {
  AssetUiError, accountLabel, assetMethodLabels, assetOwnerKey, validAssetPreview, verifyAssetCreate,
  type Asset, type AssetAcquisition, type AssetCategory, type AssetCreateInput,
  type AssetDetail, type AssetMethod, type AssetPreview, type PendingAssetWrite,
} from "@/lib/bookkeeping-assets"
import { formatDate, formatMoney, minorInput } from "@/lib/invoices"
import { AssetAcquisitionPicker } from "./asset-acquisition-picker"
import { AssetSchedule } from "./asset-schedule"
import { AssetWriteNotice, useAssetWrite } from "./asset-write"
import { BookkeepingDrawer, BookkeepingDrawerActions, BookkeepingSelect } from "./bookkeeping-shared"
import { SourceLinks } from "./bookkeeping-sources"
import { useBookkeepingResource } from "./use-bookkeeping-resource"

type Props = { owner: BookkeepingOwner; opener: HTMLElement; documentId?: string; onClosed: () => void; onSaved: () => void }
export function AssetCreateDrawer(props: Props) {
  return <AssetCreateContent key={`${assetOwnerKey(props.owner)}:${props.documentId ?? "all"}`} {...props} />
}
function AssetCreateContent({ owner, opener, documentId, onClosed, onSaved }: Props) {
  const fieldId = useId()
  const [revision, setRevision] = useState(0)
  const categories = useBookkeepingResource<{ categories: AssetCategory[] }>(owner, "/v1/asset-categories", revision)
  const [acquisition, setAcquisition] = useState<AssetAcquisition | null>(null)
  const [extras, setExtras] = useState<AssetAcquisition[]>([])
  const [adding, setAdding] = useState(false)
  const cost = [...(acquisition ? [acquisition] : []), ...extras].reduce((sum, item) => sum + item.amount, 0)
  const [name, setName] = useState("")
  const [notes, setNotes] = useState("")
  const [category, setCategory] = useState("")
  const [method, setMethod] = useState<AssetMethod | "">("")
  const [life, setLife] = useState("")
  const [rate, setRate] = useState("")
  const [movable, setMovable] = useState(false)
  const [independent, setIndependent] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const [preview, setPreview] = useState<{ data: AssetPreview; request: AssetCreateInput } | null>(null)
  const [created, setCreated] = useState<AssetDetail | null>(null)
  const write = useAssetWrite(owner, "create")
  const locked = write.busy || !!write.pending || !!write.storageError || !!created
  const categoryItems = Array.isArray(categories.data?.categories) ? categories.data.categories : []
  const selectedCategory = categoryItems.find((item) => item.id === category)
  const needsLife = method !== "gwg"
  const lifeValid = !needsLife || (/^\d+(?:\.\d+)?$/.test(life) && Number(life) > 0 && Number(life) <= 100)
  const rateValid = method !== "declining" || (/^\d+(?:\.\d{1,4})?$/.test(rate) && Number(rate) > 0)
  const valid = acquisition && name.trim().length > 0 && name.trim().length <= 255 && (!category || selectedCategory) && method && lifeValid && rateValid && movable && (method !== "gwg" || independent)
  function changed() { setPreview(null); setReviewed(false); write.setError(null) }
  function chooseAcquisition(item: AssetAcquisition) {
    setAcquisition(item); setExtras([]); setAdding(false); setName(""); setNotes(""); setCategory(""); setMethod(""); setLife(""); setRate(""); setMovable(false); setIndependent(false); changed()
  }
  const fits = useCallback((item: AssetAcquisition) =>
    !!acquisition && item.id !== acquisition.id && !extras.some((extra) => extra.id === item.id) &&
    item.fixed_asset_account.id === acquisition.fixed_asset_account.id, [acquisition, extras])
  function input(): AssetCreateInput | null {
    if (!valid || !acquisition || !method) return null
    const usefulLife = needsLife ? life : selectedCategory?.useful_life_years
    return {
      name, notes, ...(category ? { category_id: category } : {}), method,
      ...(usefulLife == null ? {} : { useful_life_years: String(usefulLife) }),
      ...(method === "declining" ? { declining_rate_pct: rate } : {}),
      booking_id: acquisition.id, acquired_at: acquisition.booking_date,
      // Reuse exact SCALE=4 serialization, not the rounded display amount_eur.
      cost_eur: minorInput(cost), ...(extras.length ? { extra_booking_ids: extras.map((item) => item.id) } : {}), fixed_asset_coa_id: acquisition.fixed_asset_account.id,
      depreciation_coa_id: acquisition.depreciation_account.id,
      movable_asset: movable, independently_usable: independent,
    }
  }
  function success(asset: AssetDetail) {
    write.confirmed(); setCreated(asset); setPreview(null); setReviewed(false)
    toast.add({ title: "Anlage angelegt", type: "success", timeout: 5000 })
    onSaved()
  }
  function verify() {
    const pending = write.pending
    if (pending?.kind !== "create") return
    void write.perform(async (signal) => {
      const asset = await verifyAssetCreate(owner, pending, signal)
      signal.throwIfAborted(); success(asset)
    })
  }
  function create() {
    const current = input()
    if (!current || !preview || !reviewed || !acquisition || locked || JSON.stringify(current) !== JSON.stringify(preview.request)) return
    const intent: Extract<PendingAssetWrite, { kind: "create" }> = {
      kind: "create", request: { ...preview.request, expected_fingerprint: preview.data.fingerprint },
      cost, schedule: preview.data.schedule,
    }
    void write.perform(async (signal) => {
      const response = await write.send<Asset>(intent, "/v1/assets", "POST", intent.request, signal).catch((cause) => {
        if (!signal.aborted) { setPreview(null); setReviewed(false) }
        throw cause
      })
      // Preserve the returned exact target before attempting network readback.
      const target = { ...intent, assetId: response.id }
      write.checkpoint(target)
      const asset = await verifyAssetCreate(owner, target, signal)
      signal.throwIfAborted(); success(asset)
    })
  }
  return <BookkeepingDrawer title="Anlage erfassen" description="Vorhandene Anschaffung verknüpfen und Abschreibungsplan prüfen. Es entsteht keine zweite Anschaffungsbuchung." opener={opener} onClosed={onClosed} busy={write.busy} dirty={!!acquisition && !created} footer={
    <Button disabled={locked || !preview || !reviewed} className="h-auto min-h-8 whitespace-normal" onClick={create}>
      {write.busy && <Spinner data-icon="inline-start" />}Anlage anlegen
    </Button>
  }>
    <div className="flex min-w-0 flex-col gap-6">
      <AssetWriteNotice {...write} onVerify={verify} />
      {created ? <>
        <div className="flex flex-col gap-2"><Badge variant="secondary" className="w-fit">Angelegt</Badge><h3 className="text-lg font-medium">{created.name}</h3><p className="text-sm text-muted-foreground tabular-nums">Inventarnummer {created.inventory_number}, Anschaffungswert {formatMoney(created.cost)}</p></div>

        <SourceLinks owner={owner} sources={[{ kind: "asset", id: created.id, label: "Neue Anlage öffnen" }]} documents={created.documents} onSaved={onSaved} />
        <AssetSchedule owner={owner} schedule={created.schedule} />
      </> : write.pending ? <p className="text-sm text-muted-foreground">Ein früherer Auftrag ist noch nicht bestätigt. Prüfe ihn oben, danach kannst du eine andere Anschaffung wählen.</p> : <>
        <section className="flex min-w-0 flex-col gap-4" aria-label="Anschaffung auswählen">
          <h3 className="font-medium">1. Anschaffung wählen</h3>
          {!acquisition ? <AssetAcquisitionPicker owner={owner} documentId={documentId} disabled={locked} onSelect={chooseAcquisition} /> : <>
            <dl className="grid min-w-0 grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Anschaffung</dt><dd>{acquisition.document_number || "Ohne Belegnummer"} vom {formatDate(acquisition.booking_date)}</dd></div>
              <div><dt className="text-muted-foreground">Anschaffungswert</dt><dd className="tabular-nums">{formatMoney(cost)}</dd></div>
              <div><dt className="text-muted-foreground">Anlagenkonto</dt><dd className="break-words">{accountLabel(acquisition.fixed_asset_account)}</dd></div>
              <div><dt className="text-muted-foreground">AfA-Konto</dt><dd className="break-words">{accountLabel(acquisition.depreciation_account)}</dd></div>
            </dl>
            <SourceLinks owner={owner} sources={[{ kind: "booking", id: acquisition.id, label: "Anschaffungsbuchung öffnen" }]} documents={acquisition.documents} />
            {extras.length > 0 && <ul className="flex min-w-0 flex-col gap-2 text-sm" aria-label="Nebenkosten">
              {extras.map((item) => <li key={item.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words">Dazu {item.document_number || "ohne Belegnummer"} vom {formatDate(item.booking_date)}: <span className="tabular-nums">{formatMoney(item.amount)}</span></span>
                <Button variant="ghost" size="sm" disabled={locked} onClick={() => { setExtras((list) => list.filter((extra) => extra.id !== item.id)); changed() }}>Entfernen</Button>
              </li>)}
            </ul>}
            {adding && <div className="flex min-w-0 flex-col gap-2">
              <p className="text-sm text-muted-foreground">Versand, Zoll und Montage gehören zu den Anschaffungskosten (§ 255 Abs. 1 HGB). Wählbar ist, was auf demselben Anlagenkonto gebucht ist.</p>
              <AssetAcquisitionPicker owner={owner} disabled={locked} fits={fits} onSelect={(item) => { setExtras((list) => [...list, item]); setAdding(false); changed() }} />
            </div>}
            <BookkeepingDrawerActions><Button variant="outline" disabled={locked} className="h-auto min-h-8 whitespace-normal" onClick={() => setAdding((value) => !value)}>{adding ? "Auswahl schließen" : "Nebenkosten hinzufügen"}</Button><Button variant="outline" disabled={locked} className="h-auto min-h-8 whitespace-normal" onClick={() => { setAcquisition(null); setExtras([]); setAdding(false); changed() }}>Andere Anschaffung wählen</Button></BookkeepingDrawerActions>
          </>}
        </section>
        {acquisition && <>
          <Separator />
          <FieldSet disabled={locked}>
            <FieldLegend>2. Anlage beschreiben</FieldLegend>
            <FieldGroup>
              <Field data-invalid={name.length > 0 && !name.trim()}>
                <FieldLabel htmlFor={`${fieldId}-name`}>Name der Anlage</FieldLabel>
                <Input id={`${fieldId}-name`} value={name} maxLength={255} required aria-invalid={name.length > 0 && !name.trim()} onChange={(event) => { setName(event.target.value); changed() }} />
              </Field>
              <Field>
                <FieldLabel>Kategorie (optional)</FieldLabel>
                <BookkeepingSelect label="Anlagenkategorie" value={category} options={[{ value: "", label: "Ohne Kategorie" }, ...categoryItems.map((item) => ({ value: item.id, label: item.name }))]} disabled={locked || categories.loading} onChange={(value) => { setCategory(value); if (value) setLife(String(categoryItems.find((item) => item.id === value)?.useful_life_years ?? "")); changed() }} />
                <FieldDescription>{needsLife ? "Die Kategorie schlägt eine Nutzungsdauer vor. Ohne Kategorie trägst du sie selbst ein." : "Für GWG brauchst du keine Nutzungsdauer."}</FieldDescription>
                {selectedCategory?.notes && <FieldDescription>{selectedCategory.notes}</FieldDescription>}
                {(categories.error || (!categories.loading && !Array.isArray(categories.data?.categories))) && <Alert variant="destructive"><AlertTitle>Kategorien nicht geladen</AlertTitle><AlertDescription>{categories.error ?? "Keine bestätigte Kategorieauswahl."}<Button variant="outline" disabled={locked} onClick={() => setRevision((value) => value + 1)}>Kategorien neu laden</Button></AlertDescription></Alert>}
              </Field>
              <Field><FieldLabel>Abschreibungsmethode</FieldLabel><BookkeepingSelect label="Abschreibungsmethode" value={method} options={[{ value: "", label: "Methode auswählen" }, ...acquisition.allowed_methods.map((value) => ({ value, label: assetMethodLabels[value] }))]} disabled={locked} onChange={(value) => { setMethod(value as AssetMethod | ""); setRate(""); setIndependent(false); changed() }} /></Field>
              {needsLife && <Field data-invalid={!!life && !lifeValid}>
                <FieldLabel htmlFor={`${fieldId}-life`}>Nutzungsdauer in Jahren</FieldLabel>
                <Input id={`${fieldId}-life`} inputMode="decimal" value={life} aria-invalid={!!life && !lifeValid} onChange={(event) => { setLife(event.target.value.replace(",", ".")); changed() }} />

              </Field>}
              {method === "declining" && <Field data-invalid={!!rate && !rateValid}>
                <FieldLabel htmlFor={`${fieldId}-rate`}>Degressiver Satz in Prozent</FieldLabel>
                <Input id={`${fieldId}-rate`} inputMode="decimal" value={rate} aria-invalid={!!rate && !rateValid} onChange={(event) => { setRate(event.target.value.replace(",", ".")); changed() }} />
                <FieldDescription>Gib den zulässigen Satz an. Höchstgrenze, Nutzungsdauer und Anschaffungszeitraum werden beim Prüfen kontrolliert.</FieldDescription>
              </Field>}
              <Field><FieldLabel htmlFor={`${fieldId}-notes`}>Notiz</FieldLabel><Textarea id={`${fieldId}-notes`} value={notes} onChange={(event) => { setNotes(event.target.value); changed() }} /></Field>
              <FieldSet><FieldLegend variant="label">Voraussetzungen</FieldLegend><FieldGroup>
                <Field orientation="horizontal"><Checkbox id={`${fieldId}-movable`} checked={movable} onCheckedChange={(value) => { setMovable(value); changed() }} /><FieldLabel htmlFor={`${fieldId}-movable`}>Es handelt sich um ein bewegliches Wirtschaftsgut des Anlagevermögens.</FieldLabel></Field>
                {method === "gwg" && <Field orientation="horizontal"><Checkbox id={`${fieldId}-independent`} checked={independent} onCheckedChange={(value) => { setIndependent(value); changed() }} /><FieldLabel htmlFor={`${fieldId}-independent`}>Das Wirtschaftsgut ist selbstständig nutzbar und erfüllt die GWG-Voraussetzungen.</FieldLabel></Field>}
              </FieldGroup></FieldSet>
            </FieldGroup>
          </FieldSet>
          <Separator />
          <section className="flex min-w-0 flex-col gap-4" aria-label="Abschreibungsvorschau prüfen">
            <h3 className="font-medium">3. Abschreibungsplan prüfen</h3>
            <BookkeepingDrawerActions><Button variant="outline" className="h-auto min-h-8 whitespace-normal" disabled={!valid || locked} onClick={() => {
              const request = input(); if (!request) return
              setPreview(null); setReviewed(false)
              void write.perform(async (signal) => {
                const data = await bookkeepingRequest<AssetPreview>(owner, "/v1/assets/preview", signal, "POST", request)
                if (!validAssetPreview(data)) throw new AssetUiError("Die Servervorschau konnte nicht bestätigt werden.")
                signal.throwIfAborted(); setPreview({ data, request })
              })
            }}>{write.busy && <Spinner data-icon="inline-start" />}Plan berechnen</Button></BookkeepingDrawerActions>
            {!valid && <p className="text-sm text-muted-foreground">{needsLife ? "Fülle Name, Methode und Nutzungsdauer aus und bestätige die Voraussetzungen." : "Fülle Name und Methode aus und bestätige die Voraussetzungen."}</p>}
            {preview && <>
              <AssetSchedule owner={owner} schedule={preview.data.schedule} preview />
              <Field orientation="horizontal" data-disabled={locked}><Checkbox id={`${fieldId}-reviewed`} checked={reviewed} disabled={locked} onCheckedChange={setReviewed} /><FieldLabel htmlFor={`${fieldId}-reviewed`}>{needsLife ? "Kategorie, Nutzungsdauer, Methode und Plan sind geprüft." : "Methode, GWG-Voraussetzungen und Plan sind geprüft."}</FieldLabel></Field>

            </>}
          </section>
        </>}
      </>}
    </div>
  </BookkeepingDrawer>
}
