"use client"

import { useEffect, useState } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field"
import { PillTabs, PillTabsContent, PillTabsList, PillTabsTrigger } from "@/components/ui/pill-tabs"
import { Separator } from "@/components/ui/separator"
import {
  addressKindLabels, companyDetailLabels, contactForm, contactIssues, contactPayload, contactTypeLabels, sameCompanyData,
  type CompanyDetailField, type Contact, type ContactAddress, type ContactForm, type ContactType,
} from "@/lib/company-data"
import { EditorInput, EditorSelect } from "./editor-fields"
import { EditorLogo } from "./editor-logo"
import { useEditorSession } from "./editor-session"
import { EditorDrawer, EditorFeedback, EditorFooter, EditorLoading, type EditorActions } from "./editor-shell"

export function ContactDrawer({ contactId, own, userId, opener, onClosed, onSaved }: {
  contactId?: string; own: boolean; userId: string; opener: HTMLElement; onClosed: () => void; onSaved: () => void
}) {
  return <EditorDrawer title={own ? (contactId ? "Mein Unternehmen bearbeiten" : "Eigenes Unternehmen erstellen") : (contactId ? "Kontakt bearbeiten" : "Kontakt erstellen")}
    description={own ? "Unternehmensangaben für neue Rechnungen pflegen. Bestehende Rechnungsoriginale bleiben unverändert." : "Kontaktdaten, Adressen und Zuordnungen bearbeiten. Die Liste bleibt im Hintergrund."}
    opener={opener} onClosed={onClosed} onSaved={onSaved}>
    {(actions) => <ContactEditor key={`${userId}:${contactId ?? "new"}:${own}`} contactId={contactId} own={own} userId={userId} {...actions} />}
  </EditorDrawer>
}
function ContactEditor({ contactId, own, userId, ...actions }: { contactId?: string; own: boolean; userId: string } & EditorActions) {
  const session = useEditorSession("contacts", userId, contactId)
  if (!session.loaded) return <EditorLoading error={session.loadError} retry={session.reload} close={actions.onClose} />
  // The own route must not silently turn a stale, unrelated row into a seller.
  if (own && session.loaded.record && !(session.loaded.record as Contact).types.includes("own"))
    return <EditorLoading error="Dieser Kontakt ist nicht mehr als eigenes Unternehmen zugeordnet. Bitte die Liste neu laden." retry={session.reload} close={actions.onClose} />
  return <ContactFields own={own} session={session} {...actions} />
}
function ContactFields({ own, session, onGuard, onClose, onSaved }: { own: boolean; session: ReturnType<typeof useEditorSession> } & EditorActions) {
  const contact = session.loaded?.record as Contact | undefined
  const [initial] = useState(() => contactForm(contact, own))
  const [form, setForm] = useState<ContactForm>(() => session.loaded?.attempt?.form as ContactForm | undefined ?? initial)
  const [tab, setTab] = useState("data")
  const [submitted, setSubmitted] = useState(false)
  const [logoFile, setLogoFile] = useState<File | null>(null)
  const dirty = !sameCompanyData(form, initial)
  const locked = session.busy || !!session.pending
  const issues = contactIssues(form)
  const fixedOwn = own || !!contact?.types.includes("own")
  useEffect(() => { onGuard({ dirty: dirty || !!logoFile, locked: session.busy, uncertain: !!session.pending }) }, [dirty, logoFile, session.busy, session.pending, onGuard])
  function update<K extends keyof ContactForm>(field: K, value: ContactForm[K]) { setForm((current) => ({ ...current, [field]: value })) }
  function updateAddress(id: string, field: keyof ContactAddress, value: string) {
    setForm((current) => ({ ...current, addresses: current.addresses.map((address) => address.id === id ? { ...address, [field]: value } : address) }))
  }
  function companyField(field: CompanyDetailField, value: string) { setForm((current) => ({ ...current, company_details: { ...current.company_details, [field]: value } })) }
  function personField(field: keyof ContactForm["person_details"], value: string) { setForm((current) => ({ ...current, person_details: { ...current.person_details, [field]: value } })) }
  return <form className="flex min-h-0 flex-1 flex-col overflow-hidden" noValidate onSubmit={async (event) => {
    event.preventDefault()
    if (locked || logoFile) return
    setSubmitted(true)
    if (Object.keys(issues).length) {
      setTab(issues.display_name || issues.email ? "data" : issues.birth_date ? "details" : "addresses")
      return
    }
    if (await session.save(contactPayload(form, own, contact), form)) onSaved()
  }}>
    <PillTabs value={tab} onValueChange={(value) => { if (typeof value === "string") setTab(value) }} className="flex-1 gap-0 overflow-hidden">
      <div className="flex shrink-0 justify-center p-4"><PillTabsList aria-label="Kontaktangaben" className="w-full max-w-96">
        <PillTabsTrigger value="data">Kontakt</PillTabsTrigger>
        <PillTabsTrigger value="addresses">Adressen</PillTabsTrigger>
        <PillTabsTrigger value="details">Details</PillTabsTrigger>
      </PillTabsList></div>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 pt-0 sm:px-6 sm:pb-6">
        <EditorFeedback error={session.error} attempt={session.pending} busy={session.busy} onConfirm={async (id) => { if (await session.confirm(id)) onSaved() }} />
        <PillTabsContent value="data" keepMounted className="flex flex-col gap-6">
          <FieldSet disabled={locked}>
            <FieldLegend>Kontaktdaten</FieldLegend>
            <FieldGroup>
              <EditorSelect label="Kontaktart" value={form.entity_type} items={[{ value: "company", label: "Unternehmen" }, { value: "person", label: "Person" }]}
                disabled={locked || own || !!contact} onChange={(value) => { if (value === "company" || value === "person") update("entity_type", value) }}
                description={contact ? "Die Kontaktart bleibt erhalten, damit vorhandene Unternehmens- oder Personendetails nicht gelöscht werden." : undefined} />
              <EditorInput label={form.entity_type === "company" ? "Anzeigename / Unternehmen" : "Anzeigename / Person"} required value={form.display_name} onChange={(value) => update("display_name", value)} disabled={locked} issue={submitted ? issues.display_name : undefined} autoComplete="off" />
              <EditorInput label="Kürzel" value={form.abbreviation} onChange={(value) => update("abbreviation", value)} disabled={locked} />
            </FieldGroup>
          </FieldSet>
          <FieldSet disabled={locked}>
            <FieldLegend>Zuordnungen</FieldLegend>
            <FieldDescription>Mehrere Zuordnungen sind möglich.</FieldDescription>
            {fixedOwn && <Badge variant="secondary" className="w-fit">Eigenes Unternehmen</Badge>}
            <FieldGroup className="grid gap-4 sm:grid-cols-2">
              {(["customer", "supplier", "insurance", "other"] as ContactType[]).map((type) => <Field key={type} orientation="horizontal" data-disabled={locked}>
                <Checkbox id={`contact-type-${type}`} checked={form.types.includes(type)} disabled={locked} onCheckedChange={(checked) => update("types", checked ? [...new Set([...form.types, type])] : form.types.filter((item) => item !== type))} />
                <FieldLabel htmlFor={`contact-type-${type}`}>{contactTypeLabels[type]}</FieldLabel>
              </Field>)}
            </FieldGroup>
          </FieldSet>
          <FieldSet disabled={locked}>
            <FieldLegend>Kommunikation</FieldLegend>
            <FieldGroup className="grid gap-5 sm:grid-cols-2">
              <EditorInput label="E-Mail-Adresse" type="email" value={form.email} onChange={(value) => update("email", value)} disabled={locked} issue={submitted ? issues.email : undefined} />
              <EditorInput label="Telefon" type="tel" value={form.phone} onChange={(value) => update("phone", value)} disabled={locked} />
            </FieldGroup>
            <EditorInput label="Website" value={form.website} onChange={(value) => update("website", value)} disabled={locked} />
            <EditorInput label="Notizen" value={form.notes} onChange={(value) => update("notes", value)} multiline disabled={locked} />
          </FieldSet>
        </PillTabsContent>
        <PillTabsContent value="addresses" keepMounted className="flex flex-col gap-6">
          <FieldDescription>Alle gespeicherten Adressen bleiben erhalten. Änderungen gelten nur für neue Dokumente.</FieldDescription>
          {form.addresses.map((address, index) => <FieldSet key={address.id} disabled={locked}>
            <FieldLegend>Adresse {index + 1}</FieldLegend>
            <FieldGroup>
              <EditorSelect label="Adresstyp" value={address.kind} items={Object.entries(addressKindLabels).map(([value, label]) => ({ value, label }))} disabled={locked} onChange={(value) => updateAddress(address.id, "kind", value)} />
              <EditorInput label="Straße und Hausnummer" value={address.street} disabled={locked} onChange={(value) => updateAddress(address.id, "street", value)} />
              <FieldGroup className="grid gap-5 sm:grid-cols-2">
                <EditorInput label="Postleitzahl" value={address.zip} disabled={locked} onChange={(value) => updateAddress(address.id, "zip", value)} />
                <EditorInput label="Ort" value={address.city} disabled={locked} onChange={(value) => updateAddress(address.id, "city", value)} />
              </FieldGroup>
              <EditorInput label="Land" value={address.country} disabled={locked} required issue={submitted ? issues[`address.${index}.country`] : undefined} onChange={(value) => updateAddress(address.id, "country", value)} description="Ländercode, zum Beispiel DE für Deutschland." />
            </FieldGroup>
            <Button type="button" variant="outline" className="self-start" disabled={locked} onClick={() => update("addresses", form.addresses.filter((item) => item.id !== address.id))}><Trash2Icon data-icon="inline-start" />Adresse {index + 1} entfernen</Button>
            <Separator />
          </FieldSet>)}
          <Button type="button" variant="outline" className="self-start" disabled={locked} onClick={() => update("addresses", [...form.addresses, { id: crypto.randomUUID(), kind: form.addresses.length ? "other" : "billing", street: "", zip: "", city: "", country: "DE" }])}><PlusIcon data-icon="inline-start" />Adresse hinzufügen</Button>
        </PillTabsContent>
        <PillTabsContent value="details" keepMounted className="flex flex-col gap-6">
          {form.entity_type === "company" ? <>
            <FieldSet disabled={locked}>
              <FieldLegend>Unternehmensangaben</FieldLegend>
              <FieldGroup className="grid gap-5 sm:grid-cols-2">
                {(Object.keys(companyDetailLabels) as CompanyDetailField[]).map((field) => <EditorInput key={field} label={companyDetailLabels[field]} value={form.company_details[field]} onChange={(value) => companyField(field, value)} disabled={locked}
                  description={field === "registered_office" ? "Satzungssitz ausdrücklich angeben. Er wird nicht aus der Postanschrift abgeleitet." : undefined} />)}
              </FieldGroup>
            </FieldSet>
            {(fixedOwn || contact?.company_details?.logo_path) && session.loaded && <EditorLogo contact={contact} owner={session.loaded.owner} disabled={locked} dirty={dirty} file={logoFile} onFileChange={setLogoFile} onUpload={async () => {
              if (!logoFile || dirty || locked) return
              if (await session.save(contactPayload(form, own, contact), form, logoFile)) onSaved()
            }} />}
          </> : <>
            <FieldSet disabled={locked}>
              <FieldLegend>Personendetails</FieldLegend>
              <FieldGroup className="grid gap-5 sm:grid-cols-2">
                <EditorInput label="Vorname" value={form.person_details.first_name} disabled={locked} onChange={(value) => personField("first_name", value)} />
                <EditorInput label="Nachname" value={form.person_details.last_name} disabled={locked} onChange={(value) => personField("last_name", value)} />
                <EditorInput label="Geburtsdatum" type="date" value={form.person_details.birth_date} disabled={locked} issue={submitted ? issues.birth_date : undefined} onChange={(value) => personField("birth_date", value)} />
                <EditorInput label="Position" value={form.person_details.position} disabled={locked} onChange={(value) => personField("position", value)} />
              </FieldGroup>
            </FieldSet>
            <FieldSet disabled={locked}>
              <FieldLegend>Rollen</FieldLegend>
              <FieldDescription>Freie Rollen werden unabhängig von den Kontaktzuordnungen gespeichert.</FieldDescription>
              <FieldGroup>
                {form.roles.map((role, index) => <FieldGroup key={index} className="flex-row items-end">
                  <EditorInput label={`Rolle ${index + 1}`} value={role} disabled={locked} onChange={(value) => update("roles", form.roles.map((item, roleIndex) => roleIndex === index ? value : item))} />
                  <Button type="button" variant="ghost" size="icon" disabled={locked} aria-label={`Rolle ${index + 1} entfernen`} onClick={() => update("roles", form.roles.filter((_, roleIndex) => roleIndex !== index))}><Trash2Icon /></Button>
                </FieldGroup>)}
                <Button type="button" variant="outline" disabled={locked} className="self-start" onClick={() => update("roles", [...form.roles, ""])}><PlusIcon data-icon="inline-start" />Rolle hinzufügen</Button>
              </FieldGroup>
            </FieldSet>
          </>}
        </PillTabsContent>
      </div>
    </PillTabs>
    <EditorFooter busy={session.busy} disabled={locked || !!logoFile} onClose={onClose} />
  </form>
}
