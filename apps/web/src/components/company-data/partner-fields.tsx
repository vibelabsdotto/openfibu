import { FieldGroup } from "@/components/ui/field"
import { EditorInput, EditorSelect, EditorSwitch } from "./editor-fields"
import { partnerFields, type PartnerForm } from "@/lib/company-setup"
import type { LegalForm } from "@/lib/legal-forms"

/** One partner, member or owner; used by the first setup and the settings. */
export function PartnerFields({ form, value, onChange, issues, disabled, dates = false, roles = form.partner_roles }: {
  form: LegalForm; value: PartnerForm; onChange: (patch: Partial<PartnerForm>) => void
  issues: Partial<Record<keyof PartnerForm, string>>; disabled?: boolean; dates?: boolean; roles?: LegalForm["partner_roles"]
}) {
  const fields = partnerFields(form, value.role)
  return <FieldGroup className="gap-4">
    {roles.length > 1 && <EditorSelect label="Rolle" value={value.role} disabled={disabled} items={roles.map((role) => ({ value: role.role, label: role.label }))}
      onChange={(role) => onChange({ role: role as PartnerForm["role"] })} />}
    <EditorInput label="Name" placeholder="Vor- und Nachname oder Firma" value={value.name} disabled={disabled} issue={issues.name} onChange={(name) => onChange({ name })} />
    <div className="grid grid-cols-2 items-start gap-3">
      {fields.map(({ field, label, addon, description }) => field === "managing" ? null
        : <EditorInput key={field} label={label} addon={addon} description={description} inputMode={field === "unit_label" ? undefined : "decimal"} value={value[field]} disabled={disabled}
          issue={issues[field]} onChange={(next) => onChange({ [field]: next })} />)}
    </div>
    {fields.some((item) => item.field === "managing") && <EditorSwitch label="Führt die Geschäfte" checked={value.managing} disabled={disabled} onChange={(managing) => onChange({ managing })} />}
    {dates && <>
      <EditorSwitch label="Ist ein Mensch" description="Ausschalten, wenn eine Firma beteiligt ist." checked={value.natural_person} disabled={disabled} onChange={(natural_person) => onChange({ natural_person })} />
      <div className="grid grid-cols-2 items-start gap-3">
        <EditorInput label="Dabei seit" type="date" value={value.joined_on} disabled={disabled} onChange={(joined_on) => onChange({ joined_on })} />
        <EditorInput label="Ausgeschieden am" type="date" value={value.left_on} disabled={disabled} issue={issues.left_on} onChange={(left_on) => onChange({ left_on })} />
      </div>
    </>}
  </FieldGroup>
}
