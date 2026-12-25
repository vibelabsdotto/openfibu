import { BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { useBookkeepingResource } from "@/components/bookkeeping/use-bookkeeping-resource"
import { Field, FieldLabel } from "@/components/ui/field"
import type { BookkeepingOwner } from "@/lib/bookkeeping-api"
import { useCompanyForm } from "@/lib/company-form"
import type { Sphere, SphereOption } from "@/lib/nonprofit"
import { useWrite, WriteError } from "./parts"

const withNone = (spheres: readonly SphereOption[]) => [{ value: "", label: "Ohne Bereich" }, ...spheres]
/** Sphere of a new booking. Only associations and foundations have spheres. */
export function SphereSelect({ owner, value, disabled, onChange }: { owner: BookkeepingOwner; value: Sphere | ""; disabled?: boolean; onChange: (sphere: Sphere | "") => void }) {
  const spheres = useCompanyForm(owner.userId)?.spheres
  if (!spheres) return null
  return <Field><FieldLabel>Bereich</FieldLabel><BookkeepingSelect label="Bereich" value={value} disabled={disabled} options={withNone(spheres)} onChange={(next) => onChange(next as Sphere | "")} /></Field>
}
/** Sphere of an existing booking, saved at once. */
export function BookingSphere({ owner, bookingId }: { owner: BookkeepingOwner; bookingId: string }) {
  const spheres = useCompanyForm(owner.userId)?.spheres
  const resource = useBookkeepingResource<{ sphere: Sphere | null }>(owner, spheres ? `/v1/spheres/bookings/${encodeURIComponent(bookingId)}` : null)
  const { busy, error, write } = useWrite(owner)
  if (!spheres || !resource.data) return null
  return <>
    <WriteError error={error} />
    <Field><FieldLabel>Bereich</FieldLabel><BookkeepingSelect label="Bereich" value={resource.data.sphere ?? ""} disabled={busy} options={withNone(spheres)}
      onChange={(next) => void write("PUT", "/v1/spheres/bookings", { items: [{ booking_id: bookingId, sphere: next || null }] }, { title: "Bereich gespeichert" })} /></Field>
  </>
}
