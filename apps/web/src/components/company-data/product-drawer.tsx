"use client"

import { useEffect, useState } from "react"
import { flushSync } from "react-dom"
import { useRemovalPending } from "@/components/removal/removal-workflow"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { productForm, productIssues, productPayload, sameCompanyData, type Product, type ProductForm } from "@/lib/company-data"
import { EditorInput } from "./editor-fields"
import { useEditorSession } from "./editor-session"
import { ArchiveNotice, CompanyRemoval, EditorDrawer, EditorFeedback, EditorFooter, EditorLoading, type EditorActions } from "./editor-shell"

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
  if (!session.loaded) return <EditorLoading error={session.loadError} retry={session.reload} close={actions.onClose} />
  return <ProductFields key={String(session.loaded.record?.archived ?? false)} session={session} {...actions} />
}
function ProductFields({ session, onGuard, onClose, onSaved, onRemoved, finalFocus }: { session: ReturnType<typeof useEditorSession> } & EditorActions) {
  const product = session.loaded?.record as Product | undefined
  const archived = !!product?.archived
  const removalPending = useRemovalPending("articles", session.loaded?.owner)
  const [initial] = useState(() => productForm(product))
  const [form, setForm] = useState<ProductForm>(() => archived ? initial : session.loaded?.attempt?.form as ProductForm | undefined ?? initial)
  const [submitted, setSubmitted] = useState(false)
  const dirty = !sameCompanyData(form, initial)
  const locked = archived || removalPending || session.busy || !!session.pending
  const issues = productIssues(form)
  useEffect(() => { onGuard({ dirty, locked: session.busy, uncertain: !!session.pending }) }, [dirty, session.busy, session.pending, onGuard])
  function update<K extends keyof ProductForm>(field: K, value: ProductForm[K]) { setForm((current) => ({ ...current, [field]: value })) }
  return <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={async (event) => {
    event.preventDefault()
    const element = event.currentTarget
    if (locked) return
    // Render the field errors synchronously so focus can move to the first one.
    flushSync(() => setSubmitted(true))
    if (Object.keys(issues).length) {
      element.querySelector<HTMLElement>("[aria-invalid=true]")?.focus()
      return
    }
    if (await session.save(productPayload(form), form)) onSaved()
  }}>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      <ArchiveNotice record={product} />
      <EditorFeedback error={session.error} attempt={session.pending} busy={session.busy} onConfirm={async (id) => { if (await session.confirm(id)) onSaved() }} />
      <fieldset disabled={locked} className="contents">
        <FieldGroup>
          <EditorInput label="Name" value={form.name} onChange={(value) => update("name", value)} required disabled={locked} issue={submitted ? issues.name : undefined} autoComplete="off" />
          <EditorInput label="Beschreibung" value={form.description} onChange={(value) => update("description", value)} multiline disabled={locked} />
          <FieldSeparator />
          <div className="grid gap-5 sm:grid-cols-3">
            <EditorInput label="Nettopreis" addon="€" value={form.price} onChange={(value) => update("price", value)} required inputMode="decimal" disabled={locked} issue={submitted ? issues.price : undefined} description="Ohne Tausenderpunkt, bis 4 Nachkommastellen." />
            <EditorInput label="Einheit" value={form.unit} onChange={(value) => update("unit", value)} required disabled={locked} issue={submitted ? issues.unit : undefined} description="Zum Beispiel Stk oder Std." />
            <EditorInput label="Umsatzsteuer" addon="%" value={form.tax_rate} onChange={(value) => update("tax_rate", value)} required inputMode="decimal" disabled={locked} issue={submitted ? issues.tax_rate : undefined} description="Zum Beispiel 19, 7 oder 0." />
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
    <EditorFooter busy={session.busy} disabled={locked} onClose={onClose} readOnly={archived} label={product ? "Änderungen speichern" : "Produkt anlegen"}
      removal={<CompanyRemoval kind="articles" record={product} owner={session.loaded?.owner} disabled={locked || dirty} onRemoved={onRemoved} finalFocus={finalFocus} />} />
  </form>
}
