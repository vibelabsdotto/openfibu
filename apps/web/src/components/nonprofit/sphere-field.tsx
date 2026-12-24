import { BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Field, FieldLabel } from "@/components/ui/field"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { useCompanyForm } from "@/lib/company-form"
import { SPHERES, type Sphere } from "@/lib/nonprofit"
import { useWrite, WriteError } from "./parts"

const options = [{ value: "", label: "Ohne Bereich" }, ...SPHERES]
/** Sphere of a new booking. Only charitable bodies have spheres. */
export function SphereSelect({ owner, value, disabled, onChange }: { owner: BookkeepingOwner; value: Sphere | ""; disabled?: boolean; onChange: (sphere: Sphere | "") => void }) {
  if (!useCompanyForm(owner.userId)?.charitable) return null
  return <Field><FieldLabel>Bereich</FieldLabel><BookkeepingSelect label="Bereich" value={value} disabled={disabled} options={options} onChange={(next) => onChange(next as Sphere | "")} /></Field>
}
/** Sphere of an existing booking, saved at once. */
export function BookingSphere({ owner, bookingId }: { owner: BookkeepingOwner; bookingId: string }) {
  const charitable = !!useCompanyForm(owner.userId)?.charitable
  const resource = useBookkeepingResource<{ sphere: Sphere | null }>(owner, charitable ? `/v1/spheres/bookings/${encodeURIComponent(bookingId)}` : null)
  const { busy, error, write } = useWrite(owner)
  if (!charitable || !resource.data) return null
  return <>
    <WriteError error={error} />
    <Field><FieldLabel>Bereich</FieldLabel><BookkeepingSelect label="Bereich" value={resource.data.sphere ?? ""} disabled={busy} options={options}
      onChange={(next) => void write("PUT", "/v1/spheres/bookings", { items: [{ booking_id: bookingId, sphere: next || null }] }, { title: "Bereich gespeichert" })} /></Field>
  </>
}
