"use client"

import { useEffect, useState } from "react"
import { flushSync } from "react-dom"
import { useRemovalPending } from "@/components/removal/removal-workflow"
import { Building2Icon, ChevronDownIcon, PlusIcon, Trash2Icon, UserIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet, FieldTitle } from "@/components/ui/field"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  addressKindLabels, companyDetailLabels, contactForm, contactIssues, contactPayload, contactTypeLabels, sameCompanyData,
  type CompanyDetailField, type Contact, type ContactAddress, type ContactForm, type ContactType,
} from "@/lib/company-data"
import { EditorInput, EditorSelect } from "./editor-fields"
import { EditorLogo } from "./editor-logo"
import { useEditorSession } from "./editor-session"
import { ArchiveNotice, CompanyRemoval, EditorDrawer, EditorFeedback, EditorFooter, EditorLoading, type EditorActions } from "./editor-shell"

const firmFields: CompanyDetailField[] = ["legal_name", "managing_director", "registered_office", "commercial_register"]
const taxFields: CompanyDetailField[] = ["tax_id", "tax_number"]
const bankFields: CompanyDetailField[] = ["iban", "bic"]

export function ContactDrawer({ contactId, own, userId, opener, onClosed, onSaved, onRemoved, finalFocus }: {
  contactId?: string; own: boolean; userId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void
  onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false
}) {
  return <EditorDrawer title={own ? (contactId ? "Unternehmen bearbeiten" : "Eigenes Unternehmen anlegen") : (contactId ? "Kontakt bearbeiten" : "Neuer Kontakt")}
    opener={opener} onClosed={onClosed} onSaved={onSaved} onRemoved={onRemoved} finalFocus={finalFocus}>
    {(actions) => <ContactEditor key={`${userId}:${contactId ?? "new"}:${own}`} contactId={contactId} own={own} userId={userId} {...actions} />}
  </EditorDrawer>
}
function ContactEditor({ contactId, own, userId, ...actions }: { contactId?: string; own: boolean; userId: string } & EditorActions) {
  const session = useEditorSession("contacts", userId, contactId)
  if (!session.loaded) return <EditorLoading error={session.loadError} retry={session.reload} close={actions.onClose} />
  // The own route must not silently turn a stale, unrelated row into a seller.
  if (own && session.loaded.record && !(session.loaded.record as Contact).types.includes("own"))
    return <EditorLoading error="Dieser Kontakt ist nicht mehr als eigenes Unternehmen zugeordnet. Bitte lade die Liste neu." retry={session.reload} close={actions.onClose} />
  return <ContactFields key={String(session.loaded.record?.archived ?? false)} own={own} session={session} {...actions} />
}
function ContactFields({ own, session, onGuard, onClose, onSaved, onRemoved, finalFocus }: { own: boolean; session: ReturnType<typeof useEditorSession> } & EditorActions) {
  const contact = session.loaded?.record as Contact | undefined
  const archived = !!contact?.archived
  const removalPending = useRemovalPending("contacts", session.loaded?.owner)
  const [initial] = useState(() => contactForm(contact, own))
  const [form, setForm] = useState<ContactForm>(() => archived ? initial : session.loaded?.attempt?.form as ContactForm | undefined ?? initial)
  const [submitted, setSubmitted] = useState(false)
  const [logoFile, setLogoFile] = useState<File | null>(null)
  const dirty = !sameCompanyData(form, initial)
  const locked = archived || removalPending || session.busy || !!session.pending
  const issues = contactIssues(form)
  const fixedOwn = own || !!contact?.types.includes("own")
  const company = form.entity_type === "company"
  // Customers rarely need register and bank data; keep it reachable but folded unless something is filled in.
  const [moreOpen, setMoreOpen] = useState(() => fixedOwn || [...firmFields, ...bankFields].some((field) => form.company_details[field]))
  useEffect(() => { onGuard({ dirty: dirty || !!logoFile, locked: session.busy, uncertain: !!session.pending }) }, [dirty, logoFile, session.busy, session.pending, onGuard])
  function update<K extends keyof ContactForm>(field: K, value: ContactForm[K]) { setForm((current) => ({ ...current, [field]: value })) }
  function updateAddress(id: string, field: keyof ContactAddress, value: string) {
    setForm((current) => ({ ...current, addresses: current.addresses.map((address) => address.id === id ? { ...address, [field]: value } : address) }))
  }
  function companyField(field: CompanyDetailField, value: string) { setForm((current) => ({ ...current, company_details: { ...current.company_details, [field]: value } })) }
  function personField(field: keyof ContactForm["person_details"], value: string) { setForm((current) => ({ ...current, person_details: { ...current.person_details, [field]: value } })) }
  const detailInputs = (fields: CompanyDetailField[]) => fields.map((field) => <EditorInput key={field} label={companyDetailLabels[field]} value={form.company_details[field]} onChange={(value) => companyField(field, value)} disabled={locked} />)
  const firmAndBank = <>
    <FieldSet disabled={locked}>
      <FieldLegend>Firmenangaben</FieldLegend>
      <FieldGroup className="grid gap-5 sm:grid-cols-2">{detailInputs(firmFields)}</FieldGroup>
    </FieldSet>
    <FieldSet disabled={locked}>
      <FieldLegend>Bankverbindung</FieldLegend>
      <FieldGroup className="grid gap-5 sm:grid-cols-2">{detailInputs(bankFields)}</FieldGroup>
    </FieldSet>
  </>
  return <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={async (event) => {
    event.preventDefault()
    const element = event.currentTarget
    if (locked || logoFile) return
    // Render the field errors synchronously so focus can move to the first one.
    flushSync(() => setSubmitted(true))
    if (Object.keys(issues).length) {
      element.querySelector<HTMLElement>("[aria-invalid=true]")?.focus()
      return
    }
    if (await session.save(contactPayload(form, own, contact), form)) onSaved()
  }}>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      <ArchiveNotice record={contact} />
      <EditorFeedback error={session.error} attempt={session.pending} busy={session.busy} onConfirm={async (id) => { if (await session.confirm(id)) onSaved() }} />
      <FieldGroup>
        <FieldSet disabled={locked}>
          <FieldGroup>
            <Field data-disabled={locked || own || !!contact}>
              <FieldTitle id="contact-entity-type">Art</FieldTitle>
              <ToggleGroup aria-labelledby="contact-entity-type" variant="outline" value={[form.entity_type]} disabled={locked || own || !!contact}
                onValueChange={(value) => { const next = value[0]; if (next === "company" || next === "person") update("entity_type", next) }}>
                <ToggleGroupItem value="company" className="text-muted-foreground aria-pressed:text-foreground"><Building2Icon data-icon="inline-start" />Unternehmen</ToggleGroupItem>
                <ToggleGroupItem value="person" className="text-muted-foreground aria-pressed:text-foreground"><UserIcon data-icon="inline-start" />Person</ToggleGroupItem>
              </ToggleGroup>
              {!!contact && !archived && <FieldDescription>Die Art lässt sich nach dem Anlegen nicht mehr ändern.</FieldDescription>}
            </Field>
            <div className="grid gap-5 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <EditorInput label="Name" required value={form.display_name} onChange={(value) => update("display_name", value)} disabled={locked} issue={submitted ? issues.display_name : undefined} autoComplete="off" />
              <EditorInput label="Kürzel" value={form.abbreviation} onChange={(value) => update("abbreviation", value)} disabled={locked} description="Optional, hilft bei der Suche." />
            </div>
          </FieldGroup>
        </FieldSet>
        <FieldSet disabled={locked}>
          <FieldLegend variant="label">Zuordnung</FieldLegend>
          {fixedOwn && <Badge variant="secondary">Eigenes Unternehmen</Badge>}
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {(["customer", "supplier", "insurance", "other"] as ContactType[]).map((type) => <Field key={type} orientation="horizontal" className="w-auto" data-disabled={locked}>
              <Checkbox id={`contact-type-${type}`} checked={form.types.includes(type)} disabled={locked} onCheckedChange={(checked) => update("types", checked ? [...new Set([...form.types, type])] : form.types.filter((item) => item !== type))} />
              <FieldLabel htmlFor={`contact-type-${type}`}>{contactTypeLabels[type]}</FieldLabel>
            </Field>)}
          </div>
        </FieldSet>
        <FieldSeparator />
        <FieldSet disabled={locked}>
          <FieldLegend>Kommunikation</FieldLegend>
          <FieldGroup className="grid gap-5 sm:grid-cols-2">
            <EditorInput label="E-Mail-Adresse" type="email" value={form.email} onChange={(value) => update("email", value)} disabled={locked} issue={submitted ? issues.email : undefined} />
            <EditorInput label="Telefon" type="tel" value={form.phone} onChange={(value) => update("phone", value)} disabled={locked} />
            <EditorInput label="Website" value={form.website} onChange={(value) => update("website", value)} disabled={locked} />
          </FieldGroup>
        </FieldSet>
        <FieldSeparator />
        <FieldSet disabled={locked}>
          <FieldLegend>Adressen</FieldLegend>
          {!form.addresses.length && <FieldDescription>Noch keine Adresse hinterlegt.</FieldDescription>}
          {form.addresses.map((address, index) => <Card key={address.id} size="sm">
            <CardHeader>
              <CardTitle>{addressKindLabels[address.kind]}</CardTitle>
              {!archived && <CardAction><Button type="button" variant="ghost" size="icon-sm" disabled={locked} aria-label={`Adresse ${index + 1} entfernen`} onClick={() => update("addresses", form.addresses.filter((item) => item.id !== address.id))}><Trash2Icon /></Button></CardAction>}
            </CardHeader>
            <CardContent>
              <FieldGroup className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                <EditorSelect label="Adresstyp" value={address.kind} items={Object.entries(addressKindLabels).map(([value, label]) => ({ value, label }))} disabled={locked} onChange={(value) => updateAddress(address.id, "kind", value)} />
                <EditorInput label="Straße und Hausnummer" value={address.street} disabled={locked} onChange={(value) => updateAddress(address.id, "street", value)} />
                <EditorInput label="Postleitzahl" value={address.zip} disabled={locked} onChange={(value) => updateAddress(address.id, "zip", value)} />
                <EditorInput label="Ort" value={address.city} disabled={locked} onChange={(value) => updateAddress(address.id, "city", value)} />
                <EditorInput label="Land" value={address.country} disabled={locked} required issue={submitted ? issues[`address.${index}.country`] : undefined} onChange={(value) => updateAddress(address.id, "country", value)} description="Ländercode, zum Beispiel DE." />
              </FieldGroup>
            </CardContent>
          </Card>)}
          {!archived && <Button type="button" variant="outline" className="self-start" disabled={locked} onClick={() => update("addresses", [...form.addresses, { id: crypto.randomUUID(), kind: form.addresses.length ? "other" : "billing", street: "", zip: "", city: "", country: "DE" }])}><PlusIcon data-icon="inline-start" />{form.addresses.length ? "Weitere Adresse hinzufügen" : "Adresse hinzufügen"}</Button>}
        </FieldSet>
        <FieldSeparator />
        {company ? <>
          <FieldSet disabled={locked}>
            <FieldLegend>Steuerangaben</FieldLegend>
            <FieldGroup className="grid gap-5 sm:grid-cols-2">{detailInputs(taxFields)}</FieldGroup>
          </FieldSet>
          {fixedOwn ? firmAndBank : <Collapsible open={moreOpen} onOpenChange={setMoreOpen} className="flex flex-col gap-6">
            <CollapsibleTrigger render={<Button type="button" variant="ghost" className="-ml-2 self-start" />}>
              <ChevronDownIcon data-icon="inline-start" className="transition-transform motion-reduce:transition-none [[data-panel-open]>&]:rotate-180" />
              Firmenangaben und Bankverbindung
            </CollapsibleTrigger>
            <CollapsibleContent keepMounted className="flex flex-col gap-6 [[hidden]]:hidden">{firmAndBank}</CollapsibleContent>
          </Collapsible>}
          {(fixedOwn || contact?.company_details?.logo_path) && session.loaded && <EditorLogo contact={contact} owner={session.loaded.owner} readOnly={archived} disabled={locked} dirty={dirty} file={logoFile} onFileChange={setLogoFile} onUpload={async () => {
            if (!logoFile || dirty || locked) return
            if (await session.save(contactPayload(form, own, contact), form, logoFile)) onSaved()
          }} />}
        </> : <>
          <FieldSet disabled={locked}>
            <FieldLegend>Person</FieldLegend>
            <FieldGroup className="grid gap-5 sm:grid-cols-2">
              <EditorInput label="Vorname" value={form.person_details.first_name} disabled={locked} onChange={(value) => personField("first_name", value)} />
              <EditorInput label="Nachname" value={form.person_details.last_name} disabled={locked} onChange={(value) => personField("last_name", value)} />
              <EditorInput label="Geburtsdatum" type="date" value={form.person_details.birth_date} disabled={locked} issue={submitted ? issues.birth_date : undefined} onChange={(value) => personField("birth_date", value)} />
              <EditorInput label="Position" value={form.person_details.position} disabled={locked} onChange={(value) => personField("position", value)} />
            </FieldGroup>
          </FieldSet>
          <FieldSet disabled={locked}>
            <FieldLegend variant="label">Rollen</FieldLegend>
            <FieldGroup className="gap-3">
              {form.roles.map((role, index) => <div key={index} className="flex items-end gap-2">
                <EditorInput label={`Rolle ${index + 1}`} value={role} disabled={locked} onChange={(value) => update("roles", form.roles.map((item, roleIndex) => roleIndex === index ? value : item))} />
                {!archived && <Button type="button" variant="ghost" size="icon" disabled={locked} aria-label={`Rolle ${index + 1} entfernen`} onClick={() => update("roles", form.roles.filter((_, roleIndex) => roleIndex !== index))}><Trash2Icon /></Button>}
              </div>)}
              {!archived && <Button type="button" variant="outline" disabled={locked} className="self-start" onClick={() => update("roles", [...form.roles, ""])}><PlusIcon data-icon="inline-start" />Rolle hinzufügen</Button>}
            </FieldGroup>
          </FieldSet>
        </>}
        <FieldSeparator />
        <EditorInput label="Notizen" value={form.notes} onChange={(value) => update("notes", value)} multiline disabled={locked} />
      </FieldGroup>
    </div>
    <EditorFooter busy={session.busy} disabled={locked || !!logoFile} onClose={onClose} readOnly={archived} label={contact ? "Änderungen speichern" : own ? "Unternehmen anlegen" : "Kontakt anlegen"}
      removal={<CompanyRemoval kind="contacts" record={contact} owner={session.loaded?.owner} disabled={locked || dirty || !!logoFile} onRemoved={onRemoved} finalFocus={finalFocus} />} />
  </form>
}
