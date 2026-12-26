import {apiFetch} from "./changes"
import { currentInvoiceOwner, type InvoiceOwner } from "@/lib/invoice-api"
import type { ResourceQuery } from "@/lib/resources"
import { confirmedRead } from "@/lib/session-check"
import {
  isCompanyDataId, validateCompanyData,
  type CompanyDataKind, type CompanyDataPayload, type CompanyDataRecord, type Contact, type Product,
} from "@/lib/company-data"

export type CompanyDataOwner = InvoiceOwner
const codeMessages: Record<string, string> = {
  own_company_exists: "Es gibt schon ein Firmenprofil. Bearbeite das vorhandene unter Einstellungen > Unternehmen.",
  stale_record: "Jemand hat diesen Eintrag geändert, während du ihn bearbeitet hast. Deine Eingaben wurden nicht gespeichert.",
  idempotency_conflict: "Dieser Eintrag wurde schon mit anderen Angaben angelegt. Schließe das Formular und sieh in der Liste nach.",
  logo_not_available: "Das gespeicherte Logo ist nicht lesbar. Bitte neu hochladen.",
  logo_not_found: "Logo nicht gefunden. Bitte neu hochladen.",
  logo_own_company_required: "Ein Logo gibt es nur im Firmenprofil.",
  logo_file_required: "Bitte eine Logodatei auswählen.",
  logo_invalid_image: "Die Datei ist kein lesbares PNG oder JPEG.",
  logo_too_large: "Das Logo ist auch verkleinert größer als 2 MB. Bitte eine kleinere Datei wählen.",
  logo_jpeg_too_large: "JPEG-Logos gehen bis 2048 Pixel Kantenlänge. Bitte verkleinern oder als PNG hochladen.",
  logo_dimensions_too_large: "Das Bild ist zu groß. Bitte höchstens 12 Megapixel und 12000 Pixel Kantenlänge hochladen.",
  logo_resize_busy: "Gerade wird ein anderes Logo verkleinert. Bitte in ein paar Sekunden noch einmal hochladen.",
  logo_resize_failed: "Das Logo konnte nicht verkleinert werden. Bitte ein kleineres Bild hochladen.",
  idempotency_key_used: "Dieser Eintrag wurde inzwischen entfernt. Schließe das Formular und lege ihn bei Bedarf neu an.",
}
/** An HTTP answer. 4xx means the server rejected the write and nothing was saved. */
export class CompanyDataApiError extends Error {
  constructor(public status: number, public code: string) {
    super(codeMessages[code] ?? (status === 401 ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
      : status === 403 ? "Dir fehlt die Berechtigung für diesen Vorgang."
      : status === 404 ? "Dieser Eintrag ist nicht mehr verfügbar."
      : status === 413 ? "Die Datei ist zu groß."
      : status >= 500 ? "Der Server hat nicht geantwortet. Bitte erneut senden."
      : "Die Angaben wurden nicht angenommen. Bitte prüfen und erneut speichern."))
  }
  get rejected() { return this.status >= 400 && this.status < 500 && this.status !== 408 }
}
export function companyDataError(error: unknown) {
  return error instanceof Error && error.name === "Error" ? error.message : "Die Verbindung wurde unterbrochen."
}
async function ownerCheck(owner: CompanyDataOwner, signal: AbortSignal) {
  signal.throwIfAborted()
  await currentInvoiceOwner(owner.userId, owner)
  signal.throwIfAborted()
}
async function request(path: string, signal: AbortSignal, method = "GET", body?: unknown) {
  const response = await apiFetch(path, {
    method, credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
    ...(body instanceof FormData ? { body } : body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new CompanyDataApiError(response.status, typeof error.error === "string" ? error.error : "request_failed")
  }
  return response.json() as Promise<unknown>
}

export async function readCompanyData(kind: "contacts", id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<Contact>
export async function readCompanyData(kind: "articles", id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<Product>
export async function readCompanyData(kind: CompanyDataKind, id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<CompanyDataRecord>
export async function readCompanyData(kind: CompanyDataKind, id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<CompanyDataRecord> {
  if (!isCompanyDataId(id)) throw new Error("Die Datensatz-ID ist ungültig.")
  // Read only: dispatch first and confirm the owner right after it, in parallel.
  const read = request(`/v1/${kind}/${encodeURIComponent(id)}`, signal)
  return validateCompanyData(kind, await confirmedRead(read, ownerCheck(owner, signal)), id)
}

/** One contact or product as a form opens it. */
export const companyRecordQuery = (kind: CompanyDataKind, owner: CompanyDataOwner, id: string): ResourceQuery<CompanyDataRecord> => ({
  queryKey: ["company", owner, `/v1/${kind}/${encodeURIComponent(id)}`],
  load: (signal) => readCompanyData(kind, id, owner, signal),
})
export const companyLogoQuery = (owner: CompanyDataOwner, id: string, reference: string): ResourceQuery<Blob> => ({
  queryKey: ["company", owner, reference, `/v1/contacts/${encodeURIComponent(id)}/logo`],
  load: (signal) => readCompanyLogo(id, owner, signal),
})

/** The API guards both writes. A create carries the form's retry key: sending
 * it again returns the entry created first. An update carries the version the
 * form was opened with: a foreign change in between answers 409 stale_record,
 * a repeat of this same update returns the saved state. So after an unclear
 * outcome the identical request may simply be sent again. */
export async function writeCompanyData(kind: CompanyDataKind, owner: CompanyDataOwner, record: CompanyDataRecord | undefined,
  body: CompanyDataPayload, key: string, signal: AbortSignal, onDispatch: () => void) {
  await ownerCheck(owner, signal)
  const guard = !record ? { idempotency_key: key }
    : "entity_type" in record ? { expected_updated_at: record.updated_at } : { expected_version: record.version }
  onDispatch()
  const response = await request(`/v1/${kind}${record ? `/${encodeURIComponent(record.id)}` : ""}`, signal, record ? "PUT" : "POST", { ...body, ...guard })
  await ownerCheck(owner, signal)
  return validateCompanyData(kind, response, record?.id)
}

/** Repeating a logo upload stores the same image again; nothing is duplicated. */
export async function uploadCompanyLogo(owner: CompanyDataOwner, contact: Contact, file: File, signal: AbortSignal, onDispatch: () => void) {
  await ownerCheck(owner, signal)
  const form = new FormData()
  form.append("file", file, file.name)
  onDispatch()
  const response = await request(`/v1/contacts/${encodeURIComponent(contact.id)}/logo`, signal, "POST", form)
  await ownerCheck(owner, signal)
  const saved = validateCompanyData("contacts", response, contact.id)
  if (!saved.company_details?.logo_path) throw new Error("Das Logo wurde nicht bestätigt.")
  return saved
}

const MB = 1024 * 1024
/** Large PNGs are scaled down by the server. JPEGs cannot be, so their limits apply here. */
export async function prepareCompanyLogo(file: File) {
  if (file.type === "image/png") {
    if (!file.size || file.size > 10 * MB) throw new Error("Bitte eine PNG-Datei mit höchstens 10 MB auswählen.")
    return
  }
  if (file.type !== "image/jpeg" || !file.size) throw new Error("Bitte eine PNG- oder JPEG-Datei auswählen.")
  if (file.size > 2 * MB) throw new Error("JPEG-Logos gehen bis 2 MB. Bitte verkleinern oder als PNG hochladen.")
  const image = await createImageBitmap(file)
  try {
    if (image.width > 2048 || image.height > 2048 || image.width * image.height > 4_000_000)
      throw new Error(codeMessages.logo_jpeg_too_large)
  } finally { image.close() }
}
export async function readCompanyLogo(id: string, owner: CompanyDataOwner, signal: AbortSignal) {
  if (!isCompanyDataId(id)) throw new Error("Die Kontakt-ID ist ungültig.")
  await ownerCheck(owner, signal)
  const response = await apiFetch(`/v1/contacts/${encodeURIComponent(id)}/logo`, {
    credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
  })
  if (!response.ok) throw new CompanyDataApiError(response.status, response.status === 404 || response.status === 422 ? "logo_not_available" : "request_failed")
  const mime = response.headers.get("content-type")?.split(";")[0]
  // Wrong format or size: the stored file is unusable, same as a 404/422.
  if (!["image/png", "image/jpeg"].includes(mime ?? "")) throw new CompanyDataApiError(response.status, "logo_not_available")
  const blob = await response.blob()
  if (!blob.size || blob.size > 2 * MB) throw new CompanyDataApiError(response.status, "logo_not_available")
  await ownerCheck(owner, signal)
  return new Blob([blob], { type: mime })
}
