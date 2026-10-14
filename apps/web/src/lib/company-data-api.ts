import { currentInvoiceOwner, type InvoiceOwner } from "@/lib/invoice-api"
import { confirmedRead } from "@/lib/session-check"
import {
  companyDataSnapshot, isCompanyDataId, matchesContact, matchesProduct, sameCompanyData, validateCompanyData,
  type CompanyDataKind, type CompanyDataPayload, type CompanyDataRecord, type Contact, type ContactForm,
  type ContactPayload, type Product, type ProductForm, type ProductPayload,
} from "@/lib/company-data"

export type CompanyDataOwner = InvoiceOwner
export type CompanyDataAttempt = {
  kind: CompanyDataKind
  owner: CompanyDataOwner
  id?: string
  operation: "save" | "logo"
  body: CompanyDataPayload
  form: ContactForm | ProductForm
  expectedLogo?: string
  logo?: { sha256: string; bytes: number; reference?: string }
}
export class CompanyDataApiError extends Error {
  constructor(public status: number, public code: string, public writeRejected = false) {
    super(status === 401 ? "Deine Sitzung ist abgelaufen. Bitte erneut anmelden."
      : status === 403 ? "Dir fehlt die Berechtigung für diesen Vorgang."
      : status === 404 ? "Dieser Datensatz ist nicht mehr verfügbar."
      : status === 413 ? "Die Datei ist zu groß."
      : `Die Anfrage wurde abgelehnt (${status}, ${code}).`)
  }
}
export function companyDataError(error: unknown) {
  return error instanceof Error && error.name === "Error" ? error.message : "Die Verbindung wurde unterbrochen. Bitte den gespeicherten Stand prüfen."
}
async function ownerCheck(owner: CompanyDataOwner, signal: AbortSignal) {
  signal.throwIfAborted()
  await currentInvoiceOwner(owner.userId, owner)
  signal.throwIfAborted()
}
async function request(path: string, signal: AbortSignal, method = "GET", body?: unknown) {
  const response = await fetch(path, {
    method, credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
    ...(body instanceof FormData ? { body } : body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    // A rejected write is different from a failed GET after a successful write.
    throw new CompanyDataApiError(response.status, typeof error.error === "string" ? error.error : "request_failed",
      method !== "GET" && response.status >= 400 && response.status < 500 && response.status !== 408)
  }
  return response.json() as Promise<unknown>
}
export function companyDataAttemptKey(owner: CompanyDataOwner, kind: CompanyDataKind, id?: string) {
  return `va-company-write:${owner.userId}:${owner.tenantId}:${kind}:${id ?? "new"}`
}
export function readCompanyDataAttempt(key: string, owner: CompanyDataOwner, kind: CompanyDataKind): CompanyDataAttempt | null {
  const raw = sessionStorage.getItem(key)
  if (!raw) return null
  const attempt = JSON.parse(raw) as CompanyDataAttempt
  if (!attempt || attempt.kind !== kind || (attempt.owner?.userId !== owner.userId || attempt.owner?.tenantId !== owner.tenantId || (attempt.owner?.sessionId !== undefined && attempt.owner.sessionId !== owner.sessionId)) || !attempt.body || !attempt.form ||
    !["save", "logo"].includes(attempt.operation) || (attempt.id !== undefined && !isCompanyDataId(attempt.id)) ||
    (attempt.operation === "logo" && (!attempt.id || !attempt.logo || !/^[a-f0-9]{64}$/.test(attempt.logo.sha256) || !Number.isSafeInteger(attempt.logo.bytes))))
    throw new Error("Der offene Speicherauftrag ist nicht lesbar. Bitte im ursprünglichen Konto klären, nicht erneut anlegen.")
  return attempt
}
export function recordCompanyDataAttempt(key: string, attempt: CompanyDataAttempt) {
  sessionStorage.setItem(key, JSON.stringify(attempt))
}
export function clearCompanyDataAttempt(key: string) { sessionStorage.removeItem(key) }

export async function readCompanyData(kind: "contacts", id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<Contact>
export async function readCompanyData(kind: "articles", id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<Product>
export async function readCompanyData(kind: CompanyDataKind, id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<CompanyDataRecord>
export async function readCompanyData(kind: CompanyDataKind, id: string, owner: CompanyDataOwner, signal: AbortSignal): Promise<CompanyDataRecord> {
  if (!isCompanyDataId(id)) throw new Error("Die Datensatz-ID ist ungültig.")
  // Read only: dispatch first and confirm the owner right after it, in parallel.
  const read = request(`/v1/${kind}/${encodeURIComponent(id)}`, signal)
  return validateCompanyData(kind, await confirmedRead(read, ownerCheck(owner, signal)), id)
}
export async function confirmCompanyData(attempt: CompanyDataAttempt, signal: AbortSignal, candidateId = attempt.id) {
  if (!candidateId) throw new Error("Die Anlageantwort enthielt keine bestätigte ID. Zuerst die Liste prüfen und den vorhandenen Datensatz auswählen; nicht erneut anlegen.")
  if (attempt.id && candidateId !== attempt.id) throw new Error("Bitte denselben Datensatz zurücklesen.")
  const saved = await readCompanyData(attempt.kind, candidateId, attempt.owner, signal)
  if (attempt.operation === "logo") {
    if (!attempt.logo || !("entity_type" in saved) || saved.entity_type !== "company" || !saved.types.includes("own")) throw new Error("Der Logoauftrag konnte nicht bestätigt werden.")
    const reference = saved.company_details?.logo_path
    if (!reference || (attempt.logo.reference && reference !== attempt.logo.reference)) throw new Error("Die gespeicherte Logoreferenz bestätigt diesen Upload nicht.")
    const blob = await readCompanyLogo(saved.id, attempt.owner, signal)
    if (blob.size !== attempt.logo.bytes || await companyLogoHash(await blob.arrayBuffer()) !== attempt.logo.sha256) throw new Error("Das gespeicherte Logo stimmt nicht mit der ausgewählten Datei überein.")
    const fresh = await readCompanyData("contacts", saved.id, attempt.owner, signal)
    if (fresh.company_details?.logo_path !== reference) throw new Error("Das Logo wurde während der Prüfung geändert. Bitte erneut zurücklesen.")
  } else if (attempt.kind === "contacts") {
    const contact = saved as Contact
    if (!matchesContact(contact, attempt.body as ContactPayload) ||
      (contact.entity_type === "company" && (contact.company_details?.logo_path ?? "") !== (attempt.expectedLogo ?? "")))
      throw new Error("Die gespeicherten Kontaktangaben stimmen nicht vollständig mit diesem Auftrag überein. Nicht erneut speichern; den aktuellen Stand prüfen.")
  } else if (!matchesProduct(saved as Product, attempt.body as ProductPayload)) {
    throw new Error("Die gespeicherten Produktangaben stimmen nicht vollständig mit diesem Auftrag überein. Nicht erneut speichern; den aktuellen Stand prüfen.")
  }
  await ownerCheck(attempt.owner, signal)
  return saved
}
/** No versions or idempotency are offered by these endpoints. Check before writing,
 * record the attempt before dispatch, and never send an uncertain write twice. */
export async function writeCompanyData(
  attempt: CompanyDataAttempt,
  baseline: CompanyDataRecord | undefined,
  signal: AbortSignal,
  onDispatch: () => void,
  onTarget: (id: string) => void,
  file?: File,
) {
  await ownerCheck(attempt.owner, signal)
  if (baseline) {
    const current = await readCompanyData(attempt.kind, baseline.id, attempt.owner, signal)
    if (current.archived || baseline.archived) throw new Error("Archivierte Daten sind schreibgeschützt. Es wurden keine Änderungen gesendet.")
    if (!sameCompanyData(companyDataSnapshot(current), companyDataSnapshot(baseline)))
      throw new Error("Der gespeicherte Stand wurde inzwischen geändert. Bitte schließen und erneut öffnen; deine Eingaben wurden nicht gesendet.")
  }
  let body: unknown = attempt.body
  if (attempt.operation === "logo") {
    if (!file || !attempt.id || !attempt.logo || attempt.kind !== "contacts" || !baseline || !("entity_type" in baseline) || baseline.entity_type !== "company" || !baseline.types.includes("own"))
      throw new Error("Logos können nur für ein bereits gespeichertes eigenes Unternehmen hochgeladen werden.")
    body = new FormData()
    ;(body as FormData).append("file", file, file.name)
  }
  await ownerCheck(attempt.owner, signal)
  onDispatch()
  const response = await request(`/v1/${attempt.kind}${attempt.id ? `/${encodeURIComponent(attempt.id)}` : ""}${attempt.operation === "logo" ? "/logo" : ""}`, signal,
    attempt.operation === "logo" || !attempt.id ? "POST" : "PUT", body)
  const id = (response as { id?: unknown } | null)?.id
  // Remember a syntactically valid target before any subsequent validation can fail.
  if (!attempt.id && isCompanyDataId(id)) { attempt.id = id; onTarget(id) }
  await ownerCheck(attempt.owner, signal)
  const written = validateCompanyData(attempt.kind, response, attempt.id)
  if (attempt.operation === "logo" && attempt.logo && "entity_type" in written) {
    const reference = written.company_details?.logo_path
    if (!reference) throw new Error("Die Uploadantwort enthält keine bestätigte Logoreferenz.")
    attempt.logo.reference = reference
    onTarget(written.id)
  }
  return confirmCompanyData(attempt, signal)
}

export const COMPANY_LOGO_MAX_BYTES = 2 * 1024 * 1024
export async function companyLogoHash(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
}
export async function prepareCompanyLogo(file: File) {
  if (!["image/png", "image/jpeg"].includes(file.type) || !file.size || file.size > COMPANY_LOGO_MAX_BYTES)
    throw new Error("Bitte eine PNG- oder JPEG-Datei mit höchstens 2 MB auswählen.")
  const image = await createImageBitmap(file)
  try {
    if (!image.width || !image.height || image.width > 2048 || image.height > 2048 || image.width * image.height > 4_000_000)
      throw new Error("Das Logo darf höchstens 2048 × 2048 Pixel und insgesamt 4 Millionen Pixel haben.")
  } finally { image.close() }
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size) throw new Error("Die Datei konnte nicht vollständig gelesen werden.")
  return { sha256: await companyLogoHash(bytes), bytes: file.size }
}
export async function readCompanyLogo(id: string, owner: CompanyDataOwner, signal: AbortSignal) {
  if (!isCompanyDataId(id)) throw new Error("Die Kontakt-ID ist ungültig.")
  await ownerCheck(owner, signal)
  const response = await fetch(`/v1/contacts/${encodeURIComponent(id)}/logo`, {
    credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
  })
  if (!response.ok) throw new CompanyDataApiError(response.status, "logo_not_available")
  const mime = response.headers.get("content-type")?.split(";")[0]
  if (!response.body || !["image/png", "image/jpeg"].includes(mime ?? "")) throw new Error("Das gespeicherte Logo hat kein erlaubtes Bildformat.")
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > COMPANY_LOGO_MAX_BYTES) { await reader.cancel(); throw new Error("Das gespeicherte Logo ist zu groß.") }
      chunks.push(new Uint8Array(value))
    }
  } finally { reader.releaseLock() }
  if (!size) throw new Error("Das gespeicherte Logo ist leer.")
  await ownerCheck(owner, signal)
  return new Blob(chunks, { type: mime })
}
