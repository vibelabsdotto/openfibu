"use client"

import { useEffect, useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { productForm, productIssues, productPayload, sameCompanyData, type Product, type ProductForm } from "@/lib/company-data"
import { EditorInput } from "./editor-fields"
import { useEditorSession } from "./editor-session"
import { EditorDrawer, EditorFeedback, EditorFooter, EditorLoading, type EditorActions } from "./editor-shell"

export function ProductDrawer({ productId, userId, opener, onClosed, onSaved }: {
  productId?: string; userId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void
}) {
  return <EditorDrawer title={productId ? "Produkt bearbeiten" : "Produkt erstellen"}
    description="Wiederverwendbare Produktangaben für Rechnungspositionen. Bestehende Rechnungen bleiben unverändert."
    opener={opener} onClosed={onClosed} onSaved={onSaved}>
    {(actions) => <ProductEditor key={`${userId}:${productId ?? "new"}`} productId={productId} userId={userId} {...actions} />}
  </EditorDrawer>
}
function ProductEditor({ productId, userId, ...actions }: { productId?: string; userId: string } & EditorActions) {
  const session = useEditorSession("articles", userId, productId)
  if (!session.loaded) return <EditorLoading error={session.loadError} retry={session.reload} close={actions.onClose} />
  return <ProductFields session={session} {...actions} />
}
function ProductFields({ session, onGuard, onClose, onSaved }: { session: ReturnType<typeof useEditorSession> } & EditorActions) {
  const [initial] = useState(() => productForm(session.loaded?.record as Product | undefined))
  const [form, setForm] = useState<ProductForm>(() => session.loaded?.attempt?.form as ProductForm | undefined ?? initial)
  const [submitted, setSubmitted] = useState(false)
  const dirty = !sameCompanyData(form, initial)
  const locked = session.busy || !!session.pending
  const issues = productIssues(form)
  useEffect(() => { onGuard({ dirty, locked: session.busy, uncertain: !!session.pending }) }, [dirty, session.busy, session.pending, onGuard])
  function update<K extends keyof ProductForm>(field: K, value: ProductForm[K]) { setForm((current) => ({ ...current, [field]: value })) }
  return <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={async (event) => {
    event.preventDefault()
    if (locked) return
    setSubmitted(true)
    if (Object.keys(issues).length) return
    if (await session.save(productPayload(form), form)) onSaved()
  }}>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      <EditorFeedback error={session.error} attempt={session.pending} busy={session.busy} onConfirm={async (id) => { if (await session.confirm(id)) onSaved() }} />
      <FieldSet disabled={locked}>
        <FieldLegend>Produkt</FieldLegend>
        <FieldGroup>
          <EditorInput label="Produktname" value={form.name} onChange={(value) => update("name", value)} required disabled={locked} issue={submitted ? issues.name : undefined} autoComplete="off" />
          <EditorInput label="Beschreibung" value={form.description} onChange={(value) => update("description", value)} multiline disabled={locked} />
          <EditorInput label="Einheit" value={form.unit} onChange={(value) => update("unit", value)} required disabled={locked} issue={submitted ? issues.unit : undefined} description="Zum Beispiel Stk, Std oder Monat." />
        </FieldGroup>
      </FieldSet>
      <FieldSet disabled={locked}>
        <FieldLegend>Preis und Umsatzsteuer</FieldLegend>
        <FieldGroup className="grid gap-5 sm:grid-cols-2">
          <EditorInput label="Nettopreis in EUR" value={form.price} onChange={(value) => update("price", value)} required inputMode="decimal" disabled={locked} issue={submitted ? issues.price : undefined} description="Bis zu vier Nachkommastellen, ohne Tausendertrennzeichen. Der Preis wird nicht auf Cent gerundet." />
          <EditorInput label="Umsatzsteuer in %" value={form.tax_rate} onChange={(value) => update("tax_rate", value)} required inputMode="decimal" disabled={locked} issue={submitted ? issues.tax_rate : undefined} description="Zum Beispiel 19, 7 oder 0." />
        </FieldGroup>
      </FieldSet>
      <FieldSet disabled={locked}>
        <FieldLegend>Verfügbarkeit</FieldLegend>
        <FieldGroup>
          <Field orientation="horizontal" data-disabled={locked}>
            <Checkbox id="product-active" checked={form.active} disabled={locked} onCheckedChange={(checked) => update("active", checked)} />
            <FieldLabel htmlFor="product-active">Produkt aktiv</FieldLabel>
          </Field>
          <FieldDescription>Inaktive Produkte bleiben gespeichert. Bereits erstellte Rechnungspositionen werden nicht verändert.</FieldDescription>
        </FieldGroup>
      </FieldSet>
    </div>
    <EditorFooter busy={session.busy} disabled={locked} onClose={onClose} />
  </form>
}
