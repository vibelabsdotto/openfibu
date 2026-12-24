import {apiFetch} from "./changes"
import { useMemo } from "react"
import { authClient } from "@/lib/auth-client"
import { readAuthSession } from "@/lib/auth-session"
import {
  documentSettingsForm,
  isInvoiceDocumentId,
  isIsoDate,
  matchesDraft,
  type DraftForm,
  type DraftPayload,
  type FieldIssue,
  type Invoice,
  type InvoiceContact,
} from "@/lib/invoices"

export class InvoiceApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public fields: FieldIssue[],
  ) {
    super(
      status === 401
        ? "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an."
        : status === 403
          ? "Dir fehlt die Berechtigung für diesen Vorgang."
          : status === 409
            ? "Der Stand hat sich geändert. Bitte die aktuelle Version laden, statt alte Angaben zu überschreiben."
            : status === 422
              ? "Bitte prüfe die markierten Pflichtangaben."
              : status === 404
                ? "Diese Rechnung ist nicht mehr verfügbar."
                : `Die Anfrage wurde abgelehnt (Fehler ${status}).`,
    )
  }
}
export async function invoiceRequest<T>(
  path: string,
  options: {
    method?: "POST" | "PUT"
    body?: unknown
    signal?: AbortSignal
  } = {},
): Promise<T> {
  const response = await apiFetch(path, {
    method: options.method ?? "GET",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: options.signal ?? AbortSignal.timeout(15000),
    ...(options.body
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options.body),
        }
      : {}),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new InvoiceApiError(
      response.status,
      typeof error.error === "string" ? error.error : "request_failed",
      Array.isArray(error.fields)
        ? error.fields.filter(
            (field: FieldIssue) =>
              field &&
              typeof field.path === "string" &&
              typeof field.message === "string",
          )
        : [],
    )
  }
  return response.json() as Promise<T>
}
export function invoiceError(error: unknown) {
  return error instanceof Error && error.name === "Error"
    ? error.message
    : "Die Verbindung wurde unterbrochen. Bitte den gespeicherten Stand prüfen."
}
/**
 * A 4xx answer (except 408) is a clear rejection: the server wrote nothing.
 * Network errors, timeouts, 5xx and unconfirmed bodies leave the outcome open;
 * a retry must then reuse the same idempotency key and body.
 */
export function clearlyRejected(cause: unknown): boolean {
  const status = (cause as { status?: unknown } | null)?.status
  return cause instanceof Error && typeof status === "number" &&
    status >= 400 && status < 500 && status !== 408
}
export async function loadContacts(
  signal: AbortSignal,
): Promise<InvoiceContact[]> {
  const result = new Map<string, InvoiceContact>()
  for (let page = 1; ; page++) {
    const rows = await invoiceRequest<InvoiceContact[]>(
      `/v1/contacts?limit=100&page=${page}`,
      { signal },
    )
    if (!Array.isArray(rows))
      throw new Error("Die Kontaktliste konnte nicht bestätigt werden.")
    for (const row of rows)
      result.set(row.id, {
        ...row,
        types: row.types ?? [],
      })
    if (rows.length < 100) return [...result.values()]
  }
}
/**
 * Issued invoices of one customer, newest first (server order: issue date,
 * then number). Read-only; used for format and item suggestions.
 */
export async function loadIssuedInvoices(
  contactId: string,
  signal: AbortSignal,
): Promise<Invoice[]> {
  const rows = await invoiceRequest<Invoice[]>("/v1/invoices?type=invoice", { signal })
  if (!Array.isArray(rows))
    throw new Error("Die Rechnungsliste konnte nicht bestätigt werden.")
  return rows.filter((row) =>
    row.contact_id === contactId && row.document_type === "invoice" &&
    row.status !== "draft" && !row.archived)
}

export type InvoiceOwner = { userId: string; tenantId: string; sessionId?: string }

/** Stable identity for page state and removal commands; same-session refetches keep it mounted. */
export function useInvoiceOwner(expectedUserId: string) {
  const session = authClient.useSession()
  const user = session.data?.user as { id?: string; tenantId?: string; disabled?: boolean } | undefined
  const userId = user?.id
  const tenantId = user?.tenantId
  const sessionId = session.data?.session?.id
  // A 401 empties the session. Any other failed check keeps the confirmed one.
  const allowed = !user?.disabled && userId === expectedUserId
  const owner = useMemo(() => allowed && userId && tenantId && sessionId
    ? { userId, tenantId, sessionId } : null, [allowed, userId, tenantId, sessionId])
  return { owner, loading: session.isPending }
}
export async function currentInvoiceOwner(
  expectedUserId: string,
  expectedOwner?: InvoiceOwner,
): Promise<InvoiceOwner> {
  const { data, error } = await readAuthSession()
  const user = data?.user as
    { id?: string; tenantId?: string; disabled?: boolean } | undefined
  if (error || !user?.id || !user.tenantId || user.disabled)
    throw new Error(
      "Die Anmeldung konnte nicht geprüft werden. Bitte erneut anmelden.",
    )
  if (
    user.id !== expectedUserId ||
    (expectedOwner &&
      (user.id !== expectedOwner.userId ||
        user.tenantId !== expectedOwner.tenantId ||
        (expectedOwner.sessionId !== undefined && data?.session?.id !== expectedOwner.sessionId)))
  )
    throw new Error(
      "Konto oder Unternehmen gewechselt. Bitte die Seite im ursprünglichen Konto neu öffnen.",
    )
  return { userId: user.id, tenantId: user.tenantId, ...(data?.session?.id ? { sessionId: data.session.id } : {}) }
}
export type DraftAttempt = {
  owner: InvoiceOwner
  id?: string
  method: "POST" | "PUT"
  body: DraftPayload & {
    idempotency_key?: string
    document_type?: "invoice"
    expected_version?: number
  }
  form: DraftForm
}
export function intentKey(userId: string, invoiceId?: string) {
  return `va-draft-write:${userId}:${invoiceId ?? "new"}`
}
export function readAttempt(key: string): DraftAttempt | null {
  const raw = sessionStorage.getItem(key)
  if (!raw) return null
  const value = JSON.parse(raw) as DraftAttempt
  if (
    !value.owner?.userId ||
    !value.owner.tenantId ||
    !value.form ||
    !value.body ||
    !["POST", "PUT"].includes(value.method)
  )
    throw new Error(
      "Der offene Speicherauftrag ist nicht lesbar. Bitte im ursprünglichen Konto klären; keinen neuen Entwurf anlegen.",
    )
  return {
    ...value,
    // Only upgrade editor defaults. Keep the recorded write body and key exact.
    form: {
      ...value.form,
      service_period_start: value.form.service_period_start ?? "",
      service_period_end: value.form.service_period_end ?? "",
      document_settings: documentSettingsForm(value.form.document_settings),
      recipient: value.form.recipient == null ? null : structuredClone({ ...value.form.recipient, address_extra: value.form.recipient.address_extra ?? "" }),
      document_ids: value.form.document_ids === undefined ? [] : structuredClone(value.form.document_ids),
    },
  }
}
export async function readConfirmedDraft(
  attempt: DraftAttempt,
  userId: string,
) {
  await currentInvoiceOwner(userId, attempt.owner)
  if (!attempt.id)
    throw new Error(
      "Noch keine Ziel-ID bekannt. Prüfe denselben Anlageauftrag mit unverändertem Schlüssel.",
    )
  const saved = await invoiceRequest<Invoice>(
    `/v1/invoices/${encodeURIComponent(attempt.id)}`,
  )
  const {
    idempotency_key,
    expected_version,
    document_type: _type,
    ...body
  } = attempt.body
  void _type
  if (
    saved.id !== attempt.id ||
    saved.document_type !== "invoice" ||
    !matchesDraft(saved, body) ||
    !confirmedAttachmentSnapshots(saved) ||
    (attempt.method === "PUT"
      ? saved.draft_version !== Number(expected_version) + 1
      : saved.idempotency_key !== idempotency_key)
  )
    throw new Error(
      "Der gelesene Entwurf bestätigt diesen Speicherauftrag nicht. Bitte den aktuellen Stand prüfen; nicht erneut anlegen.",
    )
  await currentInvoiceOwner(userId, attempt.owner)
  return saved
}

function confirmedAttachmentSnapshots(invoice: Invoice): boolean {
  const ids = invoice.document_ids ?? []
  const attachments = invoice.attachments ?? []
  if (!Array.isArray(ids) || !Array.isArray(attachments) || ids.length !== attachments.length) return false
  const seen = new Set<string>()
  return attachments.every((attachment) => {
    if (!attachment || !ids.includes(attachment.document_id) || seen.has(attachment.document_id) ||
      attachment.integrity !== "verified" || typeof attachment.filename !== "string" || !attachment.filename ||
      !Number.isSafeInteger(attachment.bytes) || attachment.bytes < 1 ||
      typeof attachment.content_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(attachment.content_sha256)) return false
    seen.add(attachment.document_id)
    return true
  })
}

export const MAX_INVOICE_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const INVOICE_ATTACHMENT_ACCEPT = ".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
export type InvoiceAttachment = {
  id: string
  kind: "document" | "bank_source" | "invoice_attachment"
  filename: string
  number: string | null
  date: string | null
  bytes: number
  original_format: string | null
  content_sha256: string | null
}

function attachmentMetadata(value: unknown, expectedId?: string): InvoiceAttachment {
  const doc = value as InvoiceAttachment | null
  if (!doc || !isInvoiceDocumentId(doc.id) || (expectedId !== undefined && doc.id !== expectedId) ||
    !["document", "bank_source", "invoice_attachment"].includes(doc.kind) || typeof doc.filename !== "string" ||
    (doc.kind === "invoice_attachment"
      ? doc.number !== null || doc.date !== null
      : typeof doc.number !== "string" || typeof doc.date !== "string" || !isIsoDate(doc.date)) ||
    !Number.isSafeInteger(doc.bytes) || doc.bytes < 0 ||
    !(doc.original_format === null || typeof doc.original_format === "string") ||
    !(doc.content_sha256 === null || (typeof doc.content_sha256 === "string" && /^[a-f0-9]{64}$/.test(doc.content_sha256))))
    throw new Error("Die Dokumentdaten konnten nicht bestätigt werden.")
  return {
    id: doc.id, kind: doc.kind, filename: doc.filename, number: doc.number,
    date: doc.date, bytes: doc.bytes,
    original_format: doc.original_format, content_sha256: doc.content_sha256,
  }
}

/** Metadata is only a UI gate. The server rechecks original bytes when linking. */
export function invoiceAttachmentIssue(doc: InvoiceAttachment): string | null {
  if (doc.kind !== "document" && doc.kind !== "invoice_attachment") return "Bankoriginale sind keine Rechnungsanhänge."
  if (doc.filename.length > 255 || /[\x00-\x1f\x7f/\\"]/.test(doc.filename))
    return "Der Dateiname ist nicht als Rechnungsanhang erlaubt."
  if (!/\.(pdf|png|jpe?g)$/i.test(doc.filename) || !["pdf", "pdf-xml-candidate", "pdf-with-invoice-xml", "png", "jpeg"].includes(doc.original_format ?? ""))
    return "Nur PDF, PNG und JPEG sind als Anhänge erlaubt."
  if (doc.bytes < 1 || doc.bytes > MAX_INVOICE_ATTACHMENT_BYTES)
    return "Anhänge dürfen nicht leer und höchstens 5 MB groß sein."
  if (!doc.content_sha256 || !/^[a-f0-9]{64}$/.test(doc.content_sha256))
    return "Die Prüfsumme der Originaldatei fehlt oder ist ungültig."
  return null
}

async function attachmentOwner(userId: string, owner: InvoiceOwner, signal: AbortSignal) {
  signal.throwIfAborted()
  await currentInvoiceOwner(userId, owner)
  signal.throwIfAborted()
}

export async function readInvoiceAttachment(id: string, userId: string, owner: InvoiceOwner, signal: AbortSignal) {
  if (!isInvoiceDocumentId(id)) throw new Error("Die Dokument-ID ist ungültig.")
  await attachmentOwner(userId, owner, signal)
  const doc = attachmentMetadata(await invoiceRequest<unknown>(`/v1/documents/${encodeURIComponent(id)}`, { signal }), id)
  await attachmentOwner(userId, owner, signal)
  return doc
}

export async function listInvoiceAttachments(userId: string, owner: InvoiceOwner, signal: AbortSignal) {
  await attachmentOwner(userId, owner, signal)
  const results = await Promise.all([
    invoiceRequest<unknown>("/v1/documents", { signal }),
    invoiceRequest<unknown>("/v1/invoices/attachments", { signal }),
  ])
  if (!results.every(Array.isArray)) throw new Error("Die Dokumentliste konnte nicht bestätigt werden.")
  const documents = results.flatMap((result) => (result as unknown[]).map((doc) => attachmentMetadata(doc)))
  if (new Set(documents.map((doc) => doc.id)).size !== documents.length)
    throw new Error("Die Dokumentliste enthält widersprüchliche IDs.")
  await attachmentOwner(userId, owner, signal)
  return documents.filter((doc) => !invoiceAttachmentIssue(doc))
}

export class InvoiceAttachmentUploadError extends Error {
  constructor(message: string, public documentId?: string) { super(message) }
}

async function attachmentHash(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** One explicit selection, one POST. An uncertain POST must never be retried. */
export async function uploadInvoiceAttachment(file: File, userId: string, owner: InvoiceOwner, signal: AbortSignal) {
  if (file.name.length > 255 || /[\x00-\x1f\x7f/\\"]/.test(file.name))
    throw new Error("Bitte eine Datei ohne Steuerzeichen, Schrägstriche oder Anführungszeichen im Namen auswählen.")
  if (!/\.(pdf|png|jpe?g)$/i.test(file.name) || (file.type && !["application/pdf", "image/png", "image/jpeg"].includes(file.type)))
    throw new Error("Bitte eine PDF-, PNG- oder JPEG-Datei auswählen.")
  if (!file.size || file.size > MAX_INVOICE_ATTACHMENT_BYTES)
    throw new Error("Bitte eine nicht leere Datei mit höchstens 5 MB auswählen.")
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size) throw new Error("Die ausgewählte Datei konnte nicht vollständig gelesen werden.")
  const hash = await attachmentHash(bytes)
  await attachmentOwner(userId, owner, signal)
  const body = new FormData()
  body.append("file", file, file.name)
  let id: string | undefined
  try {
    const response = await fetch("/v1/invoices/attachments", {
      method: "POST", body, credentials: "same-origin", mode: "same-origin",
      cache: "no-store", redirect: "error", signal,
    })
    if (!response.ok) {
      // Even an error can follow a committed write, so never retry this POST.
      throw new Error(`Uploadantwort ${response.status}`)
    }
    const created = attachmentMetadata(await response.json())
    id = created.id
    await attachmentOwner(userId, owner, signal)
    const saved = await readInvoiceAttachment(id, userId, owner, signal)
    if (saved.kind !== "invoice_attachment" || created.kind !== saved.kind || saved.number !== null || saved.date !== null ||
      saved.filename !== file.name || saved.bytes !== bytes.byteLength ||
      saved.content_sha256 !== hash || created.filename !== saved.filename || created.bytes !== saved.bytes ||
      created.content_sha256 !== saved.content_sha256)
      throw new Error("Die gelesene Datei bestätigt diesen Upload nicht.")
    // Linking still requires a supported original with matching hash and size.
    const issue = invoiceAttachmentIssue(saved)
    if (issue) throw new Error(issue)
    return saved
  } catch (error) {
    throw new InvoiceAttachmentUploadError(
      id
        ? `Datei hochgeladen, aber nicht zur Rechnung hinzugefügt. ${error instanceof Error ? error.message : "Prüfung nicht bestätigt."} Nicht erneut hochladen; das vorhandene Dokument prüfen.`
        : "Der Upload konnte nicht bestätigt werden. Die Datei kann bereits gespeichert sein. Nicht erneut hochladen; zuerst die vorhandenen Dokumente prüfen.",
      id,
    )
  }
}

export async function downloadInvoiceAttachment(id: string, userId: string, owner: InvoiceOwner, signal: AbortSignal) {
  const doc = await readInvoiceAttachment(id, userId, owner, signal)
  const issue = invoiceAttachmentIssue(doc)
  if (issue) throw new Error(issue)
  const response = await fetch(`/v1/documents/${encodeURIComponent(id)}/file`, {
    credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal,
  })
  if (!response.ok) throw new InvoiceApiError(response.status, "attachment_download_failed", [])
  if (!response.body || Number(response.headers.get("content-length")) > MAX_INVOICE_ATTACHMENT_BYTES) {
    await response.body?.cancel()
    throw new Error("Die Originaldatei konnte nicht bestätigt werden.")
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_INVOICE_ATTACHMENT_BYTES || size > doc.bytes) {
        await reader.cancel()
        throw new Error("Die Größe der Originaldatei stimmt nicht überein.")
      }
      chunks.push(new Uint8Array(value))
    }
  } finally { reader.releaseLock() }
  const blob = new Blob(chunks, { type: "application/octet-stream" })
  if (size !== doc.bytes || await attachmentHash(await blob.arrayBuffer()) !== doc.content_sha256)
    throw new Error("Die Originaldatei stimmt nicht mit dem geprüften Dokument überein.")
  await attachmentOwner(userId, owner, signal)
  return { blob, filename: doc.filename }
}
