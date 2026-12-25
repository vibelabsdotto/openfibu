"use client"

import { useEffect, useState } from "react"
import { flushSync } from "react-dom"
import { useRemovalPending } from "@/components/removal/removal-workflow"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { productForm, productIssues, productPayload, productTaxRates, sameCompanyData, type Product, type ProductForm } from "@/lib/company-data"
import { useCompanyVat } from "@/lib/use-company-vat"
import { EditorInput, EditorSelect } from "./editor-fields"
import { useEditorSession, useNewerRecord, type EditorSession } from "./editor-session"
import { CompanyRemoval, EditorDrawer, EditorFeedback, EditorFooter, EditorLoading, type EditorActions } from "./editor-shell"

export function ProductDrawer({ productId, userId, opener, onClosed, onSaved, onRemoved, finalFocus }: {
  productId?: string; userId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void
  onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false
}) {
  return <EditorDrawer narrow title={productId ? "Produkt bearbeiten" : "Neues Produkt"}
    opener={opener} onClosed={onClosed} onSaved={onSaved} onRemoved={onRemoved} finalFocus={finalFocus}>
    {(actions) => <ProductEditor key={`${userId}:${productId ?? "new"}`} productId={productId} userId={userId} {...actions} />}
  </EditorDrawer>
}
function ProductEditor({ productId, userId, ...actions }: { productId?: string; userId: string } & EditorActions) {
  const session = useEditorSession("articles", userId, productId)
  const { loading, smallBusiness } = useCompanyVat()
  if (!session.loaded || (!productId && loading)) return <EditorLoading error={session.loadError} retry={session.reload} close={actions.onClose} />
  return <ProductFields key={session.loaded.revision} session={session} smallBusiness={smallBusiness} {...actions} />
}
function ProductFields({ session, smallBusiness, onGuard, onClose, onSaved, onRemoved, finalFocus }: { session: EditorSession; smallBusiness: boolean } & EditorActions) {
  const product = session.loaded?.record as Product | undefined
  const removalPending = useRemovalPending("articles", session.loaded?.owner)
  const [initial] = useState(() => productForm(product, smallBusiness))
  const [form, setForm] = useState<ProductForm>(initial)
  const [submitted, setSubmitted] = useState(false)
  const dirty = !sameCompanyData(form, initial)
  const locked = removalPending || session.busy || session.uncertain || session.stale
  const issues = productIssues(form)
  useNewerRecord(session, !dirty && !locked)
  useEffect(() => { onGuard({ dirty, locked: session.busy, uncertain: session.uncertain }) }, [dirty, session.busy, session.uncertain, onGuard])
  // A stored rate outside 19/7/0 stays selectable so it is shown, not rewritten.
  const rates = [...new Set([...productTaxRates.map(String), initial.tax_rate])]
    .map((value) => ({ value, label: `${Number(value).toLocaleString("de-DE")} %` }))
  function update<K extends keyof ProductForm>(field: K, value: ProductForm[K]) { setForm((current) => ({ ...current, [field]: value })) }
  return <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={async (event) => {
    event.preventDefault()
    const element = event.currentTarget
    if (locked && !session.uncertain) return
    // Render the field errors synchronously so focus can move to the first one.
    flushSync(() => setSubmitted(true))
    if (Object.keys(issues).length) {
      element.querySelector<HTMLElement>("[aria-invalid=true]")?.focus()
      return
    }
    if (await session.save(productPayload(form))) onSaved()
  }}>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      <EditorFeedback session={session} />
      <fieldset disabled={locked} className="contents">
        <FieldGroup>
          <EditorInput label="Name" value={form.name} onChange={(value) => update("name", value)} required disabled={locked} issue={submitted ? issues.name : undefined} autoComplete="off" />
          <EditorInput label="Beschreibung" value={form.description} onChange={(value) => update("description", value)} multiline disabled={locked} />
          <FieldSeparator />
          <div className="grid gap-5 sm:grid-cols-3">
            <EditorInput label="Nettopreis" addon="€" value={form.price} onChange={(value) => update("price", value)} required inputMode="decimal" placeholder="0,00" disabled={locked} issue={submitted ? issues.price : undefined} />
            <EditorInput label="Einheit" value={form.unit} onChange={(value) => update("unit", value)} required disabled={locked} issue={submitted ? issues.unit : undefined} description="Zum Beispiel Stk oder Std." />
            <EditorSelect label="Umsatzsteuer" value={form.tax_rate} items={rates} onChange={(value) => update("tax_rate", value)} disabled={locked}
              description={smallBusiness ? "Als Kleinunternehmer berechnest du 0 %." : Number(form.tax_rate) === 0 ? "Rechnungen mit 0 % brauchen eine passende Steuerregel." : undefined} />
          </div>
          <FieldSeparator />
          <Field orientation="horizontal" data-disabled={locked}>
            <FieldContent>
              <FieldLabel htmlFor="product-active">Aktiv</FieldLabel>
              <FieldDescription>Nur aktive Produkte stehen beim Erstellen von Rechnungen zur Auswahl.</FieldDescription>
            </FieldContent>
            <Switch id="product-active" checked={form.active} disabled={locked} onCheckedChange={(checked) => update("active", checked)} />
          </Field>
        </FieldGroup>
      </fieldset>
    </div>
    <EditorFooter busy={session.busy} disabled={session.busy || removalPending || session.stale} onClose={onClose}
      label={session.uncertain ? "Erneut senden" : product ? "Änderungen speichern" : "Produkt anlegen"}
      removal={<CompanyRemoval kind="articles" record={product} owner={session.loaded?.owner} disabled={locked || dirty} onRemoved={onRemoved} finalFocus={finalFocus} />} />
  </form>
}
