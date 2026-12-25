"use client"

import { useEffect, useState } from "react"
import { flushSync } from "react-dom"
import { useRemovalPending } from "@/components/removal/removal-workflow"
import { Building2Icon, ChevronDownIcon, MoreHorizontalIcon, PlusIcon, Trash2Icon, UserIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet, FieldTitle } from "@/components/ui/field"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  addressKindLabels, companyDetailLabels, contactForm, contactIssues, contactPayload, contactTypeLabels, editableContactTypes,
  sameCompanyData, type CompanyDetailField, type Contact, type ContactAddress, type ContactForm,
} from "@/lib/company-data"
import { EditorCountry, EditorInput } from "./editor-fields"
import { useEditorSession, useNewerRecord, type EditorSession } from "./editor-session"
import { CompanyRemoval, EditorDrawer, EditorFeedback, EditorFooter, EditorLoading, type EditorActions } from "./editor-shell"

// IBAN/BIC of a customer has no reader; stored values stay in the payload but are not shown.
const firmFields: CompanyDetailField[] = ["legal_name", "managing_director", "registered_office", "commercial_register"]
const taxFields: CompanyDetailField[] = ["tax_number", "tax_id"]

export function ContactDrawer({ contactId, userId, opener, onClosed, onSaved, onRemoved, finalFocus }: {
  contactId?: string; userId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void
  onRemoved: (id: string) => void; finalFocus: () => HTMLElement | null | false
}) {
  return <EditorDrawer title={contactId ? "Kontakt bearbeiten" : "Neuer Kontakt"}
    opener={opener} onClosed={onClosed} onSaved={onSaved} onRemoved={onRemoved} finalFocus={finalFocus}>
    {(actions) => <ContactEditor key={`${userId}:${contactId ?? "new"}`} contactId={contactId} userId={userId} {...actions} />}
  </EditorDrawer>
}
function ContactEditor({ contactId, userId, ...actions }: { contactId?: string; userId: string } & EditorActions) {
  const session = useEditorSession("contacts", userId, contactId)
  if (!session.loaded) return <EditorLoading error={session.loadError} retry={session.reload} close={actions.onClose} />
  return <ContactFields key={session.loaded.revision} session={session} {...actions} />
}
function ContactFields({ session, onGuard, onClose, onSaved, onRemoved, finalFocus }: { session: EditorSession } & EditorActions) {
  const contact = session.loaded?.record as Contact | undefined
  const removalPending = useRemovalPending("contacts", session.loaded?.owner)
  const [initial] = useState(() => contactForm(contact))
  const [form, setForm] = useState<ContactForm>(initial)
  const [submitted, setSubmitted] = useState(false)
  const dirty = !sameCompanyData(form, initial)
  const locked = removalPending || session.busy || session.uncertain || session.stale
  const issues = contactIssues(form)
  const company = form.entity_type === "company"
  const [moreOpen, setMoreOpen] = useState(() => firmFields.some((field) => form.company_details[field]))
  useNewerRecord(session, !dirty && !locked)
  useEffect(() => { onGuard({ dirty, locked: session.busy, uncertain: session.uncertain }) }, [dirty, session.busy, session.uncertain, onGuard])
  function update<K extends keyof ContactForm>(field: K, value: ContactForm[K]) { setForm((current) => ({ ...current, [field]: value })) }
  function updateAddress(id: string, field: keyof ContactAddress, value: string) {
    setForm((current) => ({ ...current, addresses: current.addresses.map((address) => address.id === id ? { ...address, [field]: value } : address) }))
  }
  function companyField(field: CompanyDetailField, value: string) { setForm((current) => ({ ...current, company_details: { ...current.company_details, [field]: value } })) }
  function personField(field: "first_name" | "last_name", value: string) { setForm((current) => ({ ...current, person_details: { ...current.person_details, [field]: value } })) }
  const detailInputs = (fields: CompanyDetailField[]) => fields.map((field) => <EditorInput key={field} label={companyDetailLabels[field]} value={form.company_details[field]} onChange={(value) => companyField(field, value)} disabled={locked} />)
  const KindIcon = company ? Building2Icon : UserIcon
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
    if (await session.save(contactPayload(form, false, contact))) onSaved()
  }}>
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      <EditorFeedback session={session} />
      <FieldGroup>
        <FieldSet disabled={locked}>
          <FieldGroup>
            {contact
              ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><KindIcon className="size-4" aria-hidden />{company ? "Firma" : "Person"}</p>
              : <Field data-disabled={locked}>
                <FieldTitle id="contact-entity-type">Art</FieldTitle>
                <ToggleGroup aria-labelledby="contact-entity-type" variant="outline" value={[form.entity_type]} disabled={locked}
                  onValueChange={(value) => { const next = value[0]; if (next === "company" || next === "person") update("entity_type", next) }}>
                  <ToggleGroupItem value="company" className="text-muted-foreground aria-pressed:text-foreground"><Building2Icon data-icon="inline-start" />Firma</ToggleGroupItem>
                  <ToggleGroupItem value="person" className="text-muted-foreground aria-pressed:text-foreground"><UserIcon data-icon="inline-start" />Person</ToggleGroupItem>
                </ToggleGroup>
              </Field>}
            {company
              ? <div className="grid gap-5 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <EditorInput label="Name" required value={form.display_name} onChange={(value) => update("display_name", value)} disabled={locked} issue={submitted ? issues.display_name : undefined} autoComplete="off" />
                <EditorInput label="Kürzel" value={form.abbreviation} onChange={(value) => update("abbreviation", value)} disabled={locked} description="Optional, hilft bei der Suche." />
              </div>
              : <div className="grid gap-5 sm:grid-cols-3">
                <EditorInput label="Vorname" value={form.person_details.first_name} disabled={locked} onChange={(value) => personField("first_name", value)} autoComplete="off" />
                <EditorInput label="Nachname" required value={form.person_details.last_name} disabled={locked} issue={submitted ? issues.last_name : undefined} onChange={(value) => personField("last_name", value)} autoComplete="off" />
                <EditorInput label="Kürzel" value={form.abbreviation} onChange={(value) => update("abbreviation", value)} disabled={locked} description="Optional, hilft bei der Suche." />
              </div>}
          </FieldGroup>
        </FieldSet>
        <FieldSet disabled={locked}>
          <FieldLegend variant="label">Kontaktart</FieldLegend>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {editableContactTypes.map((type) => <Field key={type} orientation="horizontal" className="w-auto" data-disabled={locked}>
              <Checkbox id={`contact-type-${type}`} checked={form.types.includes(type)} disabled={locked} onCheckedChange={(checked) => update("types", checked ? [...new Set([...form.types, type])] : form.types.filter((item) => item !== type))} />
              <FieldLabel htmlFor={`contact-type-${type}`}>{contactTypeLabels[type]}</FieldLabel>
            </Field>)}
          </div>
          <FieldDescription>Nur Kunden stehen in Rechnungen zur Auswahl.</FieldDescription>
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
              <CardAction>
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" disabled={locked} aria-label={`Aktionen für ${addressKindLabels[address.kind]} ${index + 1}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    <DropdownMenuGroup>
                      <DropdownMenuLabel>Verwenden als</DropdownMenuLabel>
                      <DropdownMenuRadioGroup value={address.kind} onValueChange={(value) => updateAddress(address.id, "kind", String(value))}>
                        {Object.entries(addressKindLabels).map(([value, label]) => <DropdownMenuRadioItem key={value} value={value}>{label}</DropdownMenuRadioItem>)}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuGroup>
                    <DropdownMenuSeparator />
                    <DropdownMenuGroup>
                      <DropdownMenuItem variant="destructive" onClick={() => update("addresses", form.addresses.filter((item) => item.id !== address.id))}><Trash2Icon />Adresse entfernen</DropdownMenuItem>
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              </CardAction>
            </CardHeader>
            <CardContent>
              <FieldGroup className="grid gap-5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                <div className="min-w-0 sm:col-span-2"><EditorInput label="Straße und Hausnummer" value={address.street} disabled={locked} onChange={(value) => updateAddress(address.id, "street", value)} /></div>
                <EditorInput label="Postleitzahl" value={address.zip} disabled={locked} onChange={(value) => updateAddress(address.id, "zip", value)} />
                <EditorInput label="Ort" value={address.city} disabled={locked} onChange={(value) => updateAddress(address.id, "city", value)} />
                <div className="min-w-0 sm:col-span-2"><EditorCountry value={address.country} disabled={locked} issue={submitted ? issues[`address.${index}.country`] : undefined} onChange={(value) => updateAddress(address.id, "country", value)} /></div>
              </FieldGroup>
            </CardContent>
          </Card>)}
          <Button type="button" variant="outline" className="self-start" disabled={locked} onClick={() => update("addresses", [...form.addresses, { id: crypto.randomUUID(), kind: form.addresses.length ? "shipping" : "billing", street: "", zip: "", city: "", country: "DE" }])}><PlusIcon data-icon="inline-start" />{form.addresses.length ? "Weitere Adresse hinzufügen" : "Adresse hinzufügen"}</Button>
        </FieldSet>
        {company && <>
          <FieldSeparator />
          <FieldSet disabled={locked}>
            <FieldLegend>Steuernummer und USt-IdNr.</FieldLegend>
            <FieldGroup className="grid gap-5 sm:grid-cols-2">{detailInputs(taxFields)}</FieldGroup>
          </FieldSet>
          <Collapsible open={moreOpen} onOpenChange={setMoreOpen} className="flex flex-col gap-6">
            <CollapsibleTrigger render={<Button type="button" variant="ghost" className="-ml-2 self-start" />}>
              <ChevronDownIcon data-icon="inline-start" className="transition-transform motion-reduce:transition-none [[data-panel-open]>&]:rotate-180" />
              Firmenangaben
            </CollapsibleTrigger>
            <CollapsibleContent keepMounted className="[[hidden]]:hidden">
              <FieldSet disabled={locked}>
                <FieldGroup className="grid gap-5 sm:grid-cols-2">{detailInputs(firmFields)}</FieldGroup>
              </FieldSet>
            </CollapsibleContent>
          </Collapsible>
        </>}
        <FieldSeparator />
        <EditorInput label="Notizen" value={form.notes} onChange={(value) => update("notes", value)} multiline disabled={locked} />
      </FieldGroup>
    </div>
    <EditorFooter busy={session.busy} disabled={session.busy || removalPending || session.stale} onClose={onClose}
      label={session.uncertain ? "Erneut senden" : contact ? "Änderungen speichern" : "Kontakt anlegen"}
      removal={<CompanyRemoval kind="contacts" record={contact} owner={session.loaded?.owner} disabled={locked || dirty} onRemoved={onRemoved} finalFocus={finalFocus} />} />
  </form>
}
