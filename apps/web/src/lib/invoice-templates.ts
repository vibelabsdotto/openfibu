import { apiFetch } from "./changes"
import { currentInvoiceOwner, type InvoiceOwner } from "@/lib/invoice-api"
import { removalBlockReason } from "@/lib/removal-api"
import type { FieldIssue, Invoice } from "@/lib/invoices"

export type TemplateServicePeriod =
  | { kind: "month"; offset: number }
  | { kind: "explicit" }
export type TemplatePaymentTerms =
  | { kind: "relative"; anchor: "issue_date"; days: number; text?: string }
  | { kind: "custom"; text: string }
export type TemplateItem = {
  id: string
  position: number
  name?: string | null
  description: string
  quantity: string | number | null
  unit: string
  net_price: number | null
  net_price_eur?: string
  tax_rate: string | number | null
  tax_exemption_reason?: string | null
  service_period?: TemplateServicePeriod
}
export type InvoiceTemplate = {
  id: string
  name: string
  contact_id: string | null
  buyer_snapshot: Record<string, string>
  notes: string
  items: TemplateItem[]
  payment_terms: TemplatePaymentTerms | null
  required_field_issues?: FieldIssue[]
  version: number
  idempotency_key: string
  created_at: string
  updated_at: string
  archived?: boolean
}
export type TemplateList = {
  data: InvoiceTemplate[]
  total: number
  page: number
  limit: number
}
export type TemplateItemPayload = {
  description: string
  name?: string
  quantity: string
  unit: string
  net_price_eur: string
  tax_rate: string
  tax_exemption_reason?: string
  service_period: TemplateServicePeriod
}
export type TemplatePaymentPayload =
  | { kind: "relative"; anchor: "issue_date"; days: number; text?: string }
  | { kind: "custom"; text: string }

/**
 * Templates use the shared payment editor (PaymentFields) through this mapping.
 * Stored data keeps its meaning: "relative" stays days plus an optional note
 * (kept on save, also when it was set elsewhere), "custom" stays the agreed
 * text. Templates never get a fixed date or a due date; no stored row changes
 * until someone saves it.
 */
export type TemplateTermsForm = {
  terms_kind: "relative" | "custom"
  terms_days: string
  terms_due: string
  terms_text: string
}
export function templateTermsForm(terms: TemplatePaymentTerms | null | undefined): TemplateTermsForm {
  if (terms?.kind === "custom") return { terms_kind: "custom", terms_days: "", terms_due: "", terms_text: terms.text ?? "" }
  return {
    terms_kind: "relative",
    terms_days: terms?.kind === "relative" ? String(terms.days) : "",
    terms_due: "",
    terms_text: terms?.kind === "relative" ? (terms.text ?? "") : "",
  }
}
/** Same checks as before: whole days 0-3650, or a non-empty agreement text. */
export function templateTermsPayload(form: TemplateTermsForm): { payment: TemplatePaymentPayload | null; errors: Record<string, string> } {
  const text = form.terms_text.trim()
  if (form.terms_kind === "custom")
    return text
      ? { payment: { kind: "custom", text }, errors: {} }
      : { payment: null, errors: { "payment_terms.text": "Beschreibe die Zahlungsvereinbarung." } }
  const days = Number(form.terms_days)
  if (form.terms_days.trim() === "" || !/^\d+$/.test(form.terms_days.trim()) || !Number.isInteger(days) || days < 0 || days > 3650)
    return { payment: null, errors: { "payment_terms.days": "Gib ganze Tage zwischen 0 und 3650 an." } }
  return { payment: { kind: "relative", anchor: "issue_date", days, ...(text ? { text } : {}) }, errors: {} }
}

function messageFor(status: number, code: string, detail: string | null): string {
  if (status === 401)
    return "Deine Sitzung ist abgelaufen. Bitte melde dich erneut an."
  if (status === 403) return "Dir fehlt die Berechtigung für diesen Vorgang."
  if (status === 404)
    return "Diese Vorlage ist nicht mehr verfügbar. Bitte die Übersicht neu laden."
  if (status === 409) {
    if (
      code === "template_version_conflict" ||
      code === "draft_version_conflict"
    )
      return "Der Stand hat sich geändert. Bitte die aktuelle Version laden, statt alte Angaben zu überschreiben."
    if (code === "idempotency_conflict")
      return "Diese Anfrage wurde schon mit anderen Angaben gesendet. Lade den aktuellen Stand und versuche es erneut."
    if (
      code === "workflow_delete_blocked" ||
      code === "command_result_deleted" ||
      code === "workflow_delete_not_applied"
    )
      return (
        removalBlockReason({
          id: "",
          delete_block_reason: detail,
          can_delete: false,
        }) ??
        "Die Löschung wurde nicht freigegeben. Bitte den aktuellen Stand prüfen."
      )
    return "Der Stand hat sich geändert. Bitte die aktuelle Version laden, statt alte Angaben zu überschreiben."
  }
  if (status === 422) return "Bitte prüfe die markierten Pflichtangaben."
  return `Die Anfrage wurde abgelehnt (Fehler ${status}).`
}

export class TemplateApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public fields: FieldIssue[],
    public detail: string | null,
  ) {
    super(messageFor(status, code, detail))
  }
}

async function templateRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST" | "PUT" | "DELETE"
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
    ...(options.body !== undefined
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(options.body),
        }
      : {}),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    const fields = Array.isArray(
      (error as { fields?: unknown }).fields,
    )
      ? (
          (error as { fields: FieldIssue[] }).fields.filter(
            (field) =>
              field &&
              typeof field.path === "string" &&
              typeof field.message === "string",
          )
        )
      : []
    const rawDetail = (error as { delete_block_reason?: unknown })
      .delete_block_reason
    throw new TemplateApiError(
      response.status,
      typeof (error as { error?: unknown }).error === "string"
        ? (error as { error: string }).error
        : "request_failed",
      fields,
      typeof rawDetail === "string" ? rawDetail : null,
    )
  }
  return response.json() as Promise<T>
}

export function templateError(error: unknown) {
  return error instanceof Error && error.name === "Error"
    ? error.message
    : "Die Verbindung wurde unterbrochen. Bitte den gespeicherten Stand prüfen."
}

function assertTemplateList(value: unknown): asserts value is TemplateList {
  if (
    !value ||
    typeof value !== "object" ||
    !Array.isArray((value as TemplateList).data) ||
    typeof (value as TemplateList).total !== "number"
  )
    throw new Error("Die Vorlagenliste konnte nicht bestätigt werden.")
}

export async function fetchTemplates(
  signal: AbortSignal,
  search?: string,
): Promise<InvoiceTemplate[]> {
  const query = search?.trim()
    ? `&search=${encodeURIComponent(search.trim())}`
    : ""
  const collected: InvoiceTemplate[] = []
  for (let page = 1; page <= 20; page++) {
    const list = await templateRequest<TemplateList>(
      `/v1/invoice-templates?limit=100&page=${page}${query}`,
      { signal },
    )
    assertTemplateList(list)
    collected.push(...list.data)
    if (list.data.length < 100) break
  }
  if (
    collected.some((row) => !row || typeof row.id !== "string") ||
    new Set(collected.map((row) => row.id)).size !== collected.length
  )
    throw new Error("Die Vorlagenliste konnte nicht bestätigt werden.")
  return collected
}

export async function fetchTemplate(
  id: string,
  signal?: AbortSignal,
): Promise<InvoiceTemplate> {
  return templateRequest<InvoiceTemplate>(
    `/v1/invoice-templates/${encodeURIComponent(id)}`,
    { signal },
  )
}

export async function createTemplate(
  body: {
    idempotency_key: string
    name: string
    contact_id: string
    notes: string
    items: TemplateItemPayload[]
    payment_terms: TemplatePaymentPayload
  },
  owner: InvoiceOwner,
): Promise<InvoiceTemplate> {
  await currentInvoiceOwner(owner.userId, owner)
  const saved = await templateRequest<InvoiceTemplate>(
    "/v1/invoice-templates",
    { method: "POST", body },
  )
  await currentInvoiceOwner(owner.userId, owner)
  return saved
}

export async function updateTemplate(
  id: string,
  body: {
    expected_version: number
    name?: string
    contact_id?: string
    notes?: string
    items?: TemplateItemPayload[]
    payment_terms?: TemplatePaymentPayload
  },
  owner: InvoiceOwner,
): Promise<InvoiceTemplate> {
  await currentInvoiceOwner(owner.userId, owner)
  const saved = await templateRequest<InvoiceTemplate>(
    `/v1/invoice-templates/${encodeURIComponent(id)}`,
    { method: "PUT", body },
  )
  await currentInvoiceOwner(owner.userId, owner)
  return saved
}

export async function deleteTemplate(
  id: string,
  owner: InvoiceOwner,
): Promise<void> {
  await currentInvoiceOwner(owner.userId, owner)
  await templateRequest<{ ok: boolean }>(
    `/v1/invoice-templates/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  )
  // Eine Löschung gilt erst als bestätigt, wenn dieselbe ID nicht mehr lesbar ist.
  try {
    await templateRequest<InvoiceTemplate>(
      `/v1/invoice-templates/${encodeURIComponent(id)}`,
    )
  } catch (error) {
    if (error instanceof TemplateApiError && error.status === 404) {
      await currentInvoiceOwner(owner.userId, owner)
      return
    }
    throw error
  }
  throw new Error(
    "Die Vorlage ist nach dem Löschen noch vorhanden. Lade die Übersicht neu, bevor du es erneut versuchst.",
  )
}

export async function createTemplateDraft(
  templateId: string,
  body: {
    idempotency_key: string
    expected_version: number
    month: string
    seller_contact_id: string
    issue_date: string
    delivery_date?: string
    payment_terms?: TemplatePaymentPayload
    service_periods?: { service_period_start: string; service_period_end: string }[]
  },
  owner: InvoiceOwner,
): Promise<Invoice> {
  await currentInvoiceOwner(owner.userId, owner)
  const draft = await templateRequest<Invoice>(
    `/v1/invoice-templates/${encodeURIComponent(templateId)}/drafts`,
    { method: "POST", body },
  )
  await currentInvoiceOwner(owner.userId, owner)
  return draft
}

