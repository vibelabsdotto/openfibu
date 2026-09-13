"use client"

import { useId, useState } from "react"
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
import { BookkeepingDrawer, BookkeepingSelect } from "./bookkeeping-shared"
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
    setAcquisition(item); setName(""); setNotes(""); setCategory(""); setMethod(""); setLife(""); setRate(""); setMovable(false); setIndependent(false); changed()
  }
  function input(): AssetCreateInput | null {
    if (!valid || !acquisition || !method) return null
    const usefulLife = needsLife ? life : selectedCategory?.useful_life_years
    return {
      name, notes, ...(category ? { category_id: category } : {}), method,
      ...(usefulLife == null ? {} : { useful_life_years: String(usefulLife) }),
      ...(method === "declining" ? { declining_rate_pct: rate } : {}),
      booking_id: acquisition.id, acquired_at: acquisition.booking_date,
      // Reuse exact SCALE=4 serialization, not the rounded display amount_eur.
      cost_eur: minorInput(acquisition.amount), fixed_asset_coa_id: acquisition.fixed_asset_account.id,
      depreciation_coa_id: acquisition.depreciation_account.id,
      movable_asset: movable, independently_usable: independent,
    }
  }
  function success(asset: AssetDetail) {
    write.confirmed(); setCreated(asset); setPreview(null); setReviewed(false)
    toast.add({ title: "Anlage angelegt und zurückgelesen", type: "success", timeout: 5000 })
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
      cost: acquisition.amount, schedule: preview.data.schedule,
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
        <div className="flex flex-col gap-2"><Badge variant="secondary" className="w-fit">Gespeichert und geprüft</Badge><h3 className="text-lg font-medium">{created.name}</h3><p className="text-sm text-muted-foreground">{created.inventory_number} · {formatMoney(created.cost)}</p></div>
        <p className="text-sm">Die Anschaffung ist verknüpft. Jahres-AfA wird erst durch eine weitere ausdrückliche Bestätigung gebucht und festgeschrieben.</p>
        <SourceLinks owner={owner} sources={[{ kind: "asset", id: created.id, label: "Gespeicherte Anlage öffnen" }]} documents={created.documents} onSaved={onSaved} />
        <AssetSchedule owner={owner} schedule={created.schedule} />
      </> : write.pending ? <p className="text-sm text-muted-foreground">Der vorherige Erfassungsauftrag wird anhand der exakten Anschaffungsbuchung und des geprüften Plans geklärt. Die Auswahl einer anderen Anschaffung bleibt bis dahin gesperrt.</p> : <>
        <section className="flex min-w-0 flex-col gap-4" aria-label="Anschaffung auswählen">
          <h3 className="font-medium">1. Gebuchte Anschaffung auswählen</h3>
          {!acquisition ? <AssetAcquisitionPicker owner={owner} documentId={documentId} disabled={locked} onSelect={chooseAcquisition} /> : <>
            <dl className="grid min-w-0 grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Anschaffung</dt><dd>{formatDate(acquisition.booking_date)} · {acquisition.document_number || "Ohne Belegnummer"}</dd></div>
              <div><dt className="text-muted-foreground">Anschaffungswert</dt><dd className="tabular-nums">{formatMoney(acquisition.amount)}</dd></div>
              <div><dt className="text-muted-foreground">Anlagenkonto</dt><dd className="break-words">{accountLabel(acquisition.fixed_asset_account)}</dd></div>
              <div><dt className="text-muted-foreground">AfA-Konto</dt><dd className="break-words">{accountLabel(acquisition.depreciation_account)}</dd></div>
            </dl>
            <SourceLinks owner={owner} sources={[{ kind: "booking", id: acquisition.id, label: "Anschaffungsbuchung öffnen" }]} documents={acquisition.documents} />
            <Button variant="outline" disabled={locked} className="w-fit" onClick={() => { setAcquisition(null); changed() }}>Andere Anschaffung wählen</Button>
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
                <FieldLabel>Kategorie, optional</FieldLabel>
                <BookkeepingSelect label="Anlagenkategorie" value={category} options={[{ value: "", label: needsLife ? "Ohne Kategorie, Dauer selbst festlegen" : "Ohne Kategorie" }, ...categoryItems.map((item) => ({ value: item.id, label: item.name }))]} disabled={locked || categories.loading} onChange={(value) => { setCategory(value); if (value) setLife(String(categoryItems.find((item) => item.id === value)?.useful_life_years ?? "")); changed() }} />
                <FieldDescription>{needsLife ? "Die Kategoriedauer ist ein Vorschlag. Ohne Kategorie die fachlich passende Nutzungsdauer selbst angeben. Beides vor der Bestätigung prüfen." : "Bei GWG ist keine Nutzungsdauer erforderlich. Die Kategorie bleibt optional."}</FieldDescription>
                {selectedCategory?.notes && <FieldDescription>{selectedCategory.notes}</FieldDescription>}
                {(categories.error || (!categories.loading && !Array.isArray(categories.data?.categories))) && <Alert variant="destructive"><AlertTitle>Kategorien nicht geladen</AlertTitle><AlertDescription>{categories.error ?? "Keine bestätigte Kategorieauswahl."}<Button variant="outline" disabled={locked} onClick={() => setRevision((value) => value + 1)}>Kategorien neu laden</Button></AlertDescription></Alert>}
              </Field>
              <Field><BookkeepingSelect label="Abschreibungsmethode" value={method} options={[{ value: "", label: "Methode auswählen" }, ...acquisition.allowed_methods.map((value) => ({ value, label: assetMethodLabels[value] }))]} disabled={locked} onChange={(value) => { setMethod(value as AssetMethod | ""); setRate(""); setIndependent(false); changed() }} /></Field>
              {needsLife && <Field data-invalid={!!life && !lifeValid}>
                <FieldLabel htmlFor={`${fieldId}-life`}>Nutzungsdauer in Jahren</FieldLabel>
                <Input id={`${fieldId}-life`} inputMode="decimal" value={life} aria-invalid={!!life && !lifeValid} onChange={(event) => { setLife(event.target.value.replace(",", ".")); changed() }} />
                <FieldDescription>Die API prüft Dauer und zulässige Methode. Ohne gültige Grundlage entsteht kein Plan.</FieldDescription>
              </Field>}
              {method === "declining" && <Field data-invalid={!!rate && !rateValid}>
                <FieldLabel htmlFor={`${fieldId}-rate`}>Degressiver Satz in Prozent</FieldLabel>
                <Input id={`${fieldId}-rate`} inputMode="decimal" value={rate} aria-invalid={!!rate && !rateValid} onChange={(event) => { setRate(event.target.value.replace(",", ".")); changed() }} />
                <FieldDescription>Den fachlich zulässigen Satz ausdrücklich angeben. Der Server prüft Höchstgrenze, Nutzungsdauer und Anschaffungszeitraum.</FieldDescription>
              </Field>}
              <Field><FieldLabel htmlFor={`${fieldId}-notes`}>Notiz</FieldLabel><Textarea id={`${fieldId}-notes`} value={notes} onChange={(event) => { setNotes(event.target.value); changed() }} /></Field>
              <FieldSet><FieldLegend variant="label">Fachliche Voraussetzungen</FieldLegend><FieldGroup>
                <Field orientation="horizontal"><Checkbox id={`${fieldId}-movable`} checked={movable} onCheckedChange={(value) => { setMovable(value); changed() }} /><FieldLabel htmlFor={`${fieldId}-movable`}>Es handelt sich um ein bewegliches Wirtschaftsgut des Anlagevermögens.</FieldLabel></Field>
                {method === "gwg" && <Field orientation="horizontal"><Checkbox id={`${fieldId}-independent`} checked={independent} onCheckedChange={(value) => { setIndependent(value); changed() }} /><FieldLabel htmlFor={`${fieldId}-independent`}>Das Wirtschaftsgut ist selbstständig nutzbar und erfüllt die GWG-Voraussetzungen.</FieldLabel></Field>}
              </FieldGroup></FieldSet>
            </FieldGroup>
          </FieldSet>
          <Separator />
          <section className="flex min-w-0 flex-col gap-4" aria-label="Abschreibungsvorschau prüfen">
            <h3 className="font-medium">3. Verlauf prüfen</h3>
            <Button variant="outline" className="w-fit" disabled={!valid || locked} onClick={() => {
              const request = input(); if (!request) return
              setPreview(null); setReviewed(false)
              void write.perform(async (signal) => {
                const data = await bookkeepingRequest<AssetPreview>(owner, "/v1/assets/preview", signal, "POST", request)
                if (!validAssetPreview(data)) throw new AssetUiError("Die Servervorschau konnte nicht bestätigt werden.")
                signal.throwIfAborted(); setPreview({ data, request })
              })
            }}>{write.busy && <Spinner data-icon="inline-start" />}Vorschau prüfen</Button>
            {!valid && <p className="text-sm text-muted-foreground">{needsLife ? "Name, Methode, Nutzungsdauer und fachliche Bestätigungen vervollständigen." : "Name, Methode und fachliche Bestätigungen vervollständigen."}</p>}
            {preview && <>
              <AssetSchedule owner={owner} schedule={preview.data.schedule} preview />
              <Field orientation="horizontal" data-disabled={locked}><Checkbox id={`${fieldId}-reviewed`} checked={reviewed} disabled={locked} onCheckedChange={setReviewed} /><FieldLabel htmlFor={`${fieldId}-reviewed`}>{needsLife ? "Ich habe Kategorie, Nutzungsdauer, Methode und Abschreibungsplan für diese Anschaffung geprüft." : "Ich habe Methode, GWG-Voraussetzungen und Abschreibungsplan für diese Anschaffung geprüft."}</FieldLabel></Field>
              <p className="text-sm text-muted-foreground">Die Inventarnummer wird erst beim Anlegen vergeben. Der geprüfte Plan wird gespeichert, noch keine Jahres-AfA gebucht.</p>
            </>}
          </section>
        </>}
      </>}
    </div>
  </BookkeepingDrawer>
}
