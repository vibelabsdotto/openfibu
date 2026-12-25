import { apiFetch } from "@/lib/changes"
import {
  currentInvoiceOwner,
  InvoiceApiError,
  invoiceRequest,
  type InvoiceOwner,
} from "@/lib/invoice-api"
import {
  InvoiceFieldError,
  isInvoiceDocumentId as invoiceDocumentId,
  isIsoDate,
  type FieldIssue,
  type Invoice,
} from "@/lib/invoices"

export type TaxSupplementKind = "tax_number" | "vat_id"
export type TaxSupplementFields = {
  kind: TaxSupplementKind
  value: string
  reason: string
  number_assignment_confirmed: boolean
}
export type TaxSupplementOwner = InvoiceOwner & { sessionId: string }
export type TaxSupplementOriginal = {
  id: string
  number: string
  issue_date: string
  pdf_sha256: string
  buyer_email: string | null
}
export type TaxSupplementDraft = TaxSupplementFields & {
  id: string
  invoice_id: string
  original_number: string
  original_issue_date: string
  original_pdf_sha256: string
  voluntary: boolean
  status: "draft" | "finalized"
  version: number
  created_by: string
  created_at: string
  updated_at: string
  finalized_supplement_id: string | null
  issue_date: string | null
  pdf_sha256: string | null
}
export type TaxSupplementDeliveryStatus = "not_sent" | "sending" | "smtp_accepted" | "failed" | "unknown"
export type TaxSupplementSendAttempt = {
  idempotency_key: string
  to: string
  cc: string[]
  bcc: string[]
  started_at: string
  status: Exclude<TaxSupplementDeliveryStatus, "not_sent">
  finished_at: string | null
}
export type TaxSupplementFinal = Omit<TaxSupplementFields, "number_assignment_confirmed"> & {
  id: string
  invoice_id: string
  original_number: string
  original_issue_date: string
  original_pdf_sha256: string
  voluntary: boolean
  issue_date: string
  created_by: string
  created_at: string
  pdf_sha256: string
  delivery_status: TaxSupplementDeliveryStatus
  send_attempts: TaxSupplementSendAttempt[]
}
export type TaxSupplementRecipients = { to?: string; cc?: string[]; bcc?: string[] }
export type TaxSupplementDraftCommand = {
  idempotency_key: string
  operation: "create" | "update" | "finalize"
  draft: TaxSupplementDraft
  supplement_id: string | null
}
export type TaxSupplementCheck = {
  draft_id: string
  version: number
  can_finalize: boolean
  blocking_issues: Array<{ code: string }>
  voluntary: boolean
}
type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T
type CommandBase = { schema: 1; owner: TaxSupplementOwner; invoice: TaxSupplementOriginal }
export type TaxSupplementCommand = Immutable<CommandBase & (
  | { operation: "create"; draft: null; final: null; body: TaxSupplementFields & { idempotency_key: string } }
  | { operation: "update"; draft: TaxSupplementDraft; final: null; body: TaxSupplementFields & { expected_version: number; idempotency_key: string } }
  | { operation: "finalize"; draft: TaxSupplementDraft; final: null; body: { expected_version: number; idempotency_key: string; finalization_confirmed: true } }
  | { operation: "send"; draft: null; final: TaxSupplementFinal; body: TaxSupplementRecipients & { idempotency_key: string } }
)>
export type TaxSupplementPending = Readonly<{ key: string; raw: string; command: TaxSupplementCommand }>
export type TaxSupplementRecovery = { draft: TaxSupplementDraft | null; final: TaxSupplementFinal | null; invoice: Invoice; rejection: InvoiceApiError | null }

const TAX_NUMBER_RE = /^(?:\d{2,3}[/ ]\d{3,4}[/ ]\d{4,5}|\d{5}[/ ]\d{5}|\d{13})$/
const VAT_ID_RE = /^DE\d{9}$/
const SHA256_RE = /^[a-f0-9]{64}$/
const EMAIL_RE = /^(?=.{1,254}$)[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/
const freshSends = new Set<string>()
const settledCommands = new Set<string>()
const badRead = () => new Error("Der gelesene Ergänzungsstand konnte nicht bestätigt werden. Den offenen Auftrag beibehalten und nicht neu anlegen oder versenden.")
const badPending = () => new Error("Der offene Ergänzungsauftrag ist nicht lesbar oder gehört zu einer anderen Sitzung. Im ursprünglichen Konto klären; keinen Ersatzauftrag anlegen.")
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value)
const isInvoiceDocumentId = (value: unknown): value is string => invoiceDocumentId(value) && value.length === 36
const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0
const hash = (value: unknown): value is string => typeof value === "string" && value.length === 64 && SHA256_RE.test(value)
const date = (value: unknown): value is string => typeof value === "string" && isIsoDate(value)
// pg deliberately preserves timestamp strings, including its +00 hour-only offset.
// Accept that wire format without rewriting stored requests or historical receipts.
const timestamp = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(value) && isIsoDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value))
const version = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((key) => !keys.includes(key))) throw badPending()
}
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right))
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((entry, index) => same(entry, right[index]))
  if (!record(left) || !record(right)) return false
  const keys = Object.keys(left).sort(), others = Object.keys(right).sort()
  return same(keys, others) && keys.every((key) => same(left[key], right[key]))
}
function freeze<T>(value: T): Immutable<T> {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value as Immutable<T>
}
function ownerValue(value: unknown): TaxSupplementOwner {
  if (!record(value) || !text(value.userId) || !text(value.tenantId) || !text(value.sessionId)) throw badPending()
  exactKeys(value, ["userId", "tenantId", "sessionId"])
  return { userId: value.userId, tenantId: value.tenantId, sessionId: value.sessionId }
}
function originalValue(value: unknown): TaxSupplementOriginal {
  if (!record(value) || !isInvoiceDocumentId(value.id) || !text(value.number) || !date(value.issue_date) || !hash(value.pdf_sha256) ||
    !(value.buyer_email === null || typeof value.buyer_email === "string")) throw badPending()
  exactKeys(value, ["id", "number", "issue_date", "pdf_sha256", "buyer_email"])
  return { id: value.id, number: value.number, issue_date: value.issue_date, pdf_sha256: value.pdf_sha256, buyer_email: value.buyer_email }
}
function originalFromInvoice(invoice: Invoice): TaxSupplementOriginal {
  if (!record(invoice) || invoice.document_type !== "invoice" || invoice.status === "draft" || invoice.invoice_format !== "pdf" || !record(invoice.buyer_snapshot))
    throw new Error("Die Ergänzung benötigt eine ausgestellte Rechnung mit archiviertem PDF-Original.")
  return originalValue({ id: invoice.id, number: invoice.number, issue_date: invoice.issue_date, pdf_sha256: invoice.pdf_sha256,
    buyer_email: typeof invoice.buyer_snapshot.email === "string" ? invoice.buyer_snapshot.email : null })
}
function matchesOriginal(value: Record<string, unknown>, original: TaxSupplementOriginal) {
  return value.invoice_id === original.id && value.original_number === original.number &&
    value.original_issue_date === original.issue_date && value.original_pdf_sha256 === original.pdf_sha256
}

/** Mirror the API format checks. Never trim or rewrite the recorded fields. */
export function taxSupplementFieldIssues(value: TaxSupplementFields): FieldIssue[] {
  const issues: FieldIssue[] = []
  if (!value || !["tax_number", "vat_id"].includes(value.kind)) issues.push({ path: "kind", message: "Bitte Steuernummer oder deutsche USt-IdNr. wählen." })
  if (!value || typeof value.value !== "string" || !(value.kind === "tax_number" ? TAX_NUMBER_RE : VAT_ID_RE).test(value.value))
    issues.push({ path: "value", message: "Bitte eine Steuernummer im Format 2–3/3/4–5 Ziffern oder mit 13 Ziffern, beziehungsweise DE und neun Ziffern angeben." })
  if (!value || typeof value.reason !== "string" || value.reason.trim().length < 10 || value.reason.length > 2000)
    issues.push({ path: "reason", message: "Bitte einen Grund mit mindestens 10 Zeichen ohne mitgezählte Rand-Leerzeichen und höchstens 2000 Zeichen angeben." })
  if (!value || typeof value.number_assignment_confirmed !== "boolean")
    issues.push({ path: "number_assignment_confirmed", message: "Bitte die Zuordnung der Nummer ausdrücklich angeben." })
  return issues
}
function fieldsValue(value: unknown): TaxSupplementFields {
  if (!record(value)) throw badRead()
  const fields = { kind: value.kind, value: value.value, reason: value.reason, number_assignment_confirmed: value.number_assignment_confirmed } as TaxSupplementFields
  if (taxSupplementFieldIssues(fields).length) throw badRead()
  return fields
}
function draftValue(value: unknown, original: TaxSupplementOriginal, expectedId?: string): TaxSupplementDraft {
  if (!record(value) || !isInvoiceDocumentId(value.id) || (expectedId !== undefined && value.id !== expectedId) || !matchesOriginal(value, original) ||
    typeof value.voluntary !== "boolean" || !["draft", "finalized"].includes(String(value.status)) || !version(value.version) ||
    !text(value.created_by) || !timestamp(value.created_at) || !timestamp(value.updated_at) || Date.parse(value.updated_at) < Date.parse(value.created_at)) throw badRead()
  const fields = fieldsValue(value)
  if (value.status === "draft"
    ? value.finalized_supplement_id !== null || value.issue_date !== null || value.pdf_sha256 !== null
    : !isInvoiceDocumentId(value.finalized_supplement_id) || !date(value.issue_date) || !hash(value.pdf_sha256) || !fields.number_assignment_confirmed || value.version < 2) throw badRead()
  return { ...fields, id: value.id, invoice_id: original.id, original_number: original.number, original_issue_date: original.issue_date,
    original_pdf_sha256: original.pdf_sha256, voluntary: value.voluntary, status: value.status as TaxSupplementDraft["status"],
    version: value.version, created_by: value.created_by, created_at: value.created_at, updated_at: value.updated_at,
    finalized_supplement_id: value.finalized_supplement_id as string | null, issue_date: value.issue_date as string | null, pdf_sha256: value.pdf_sha256 as string | null }
}
function effectiveRecipients(value: unknown, original: TaxSupplementOriginal): { to: string; cc: string[]; bcc: string[] } {
  if (!record(value) || (value.to !== undefined && (typeof value.to !== "string" || value.to.length > 254))) throw badRead()
  const to = (typeof value.to === "string" ? value.to.trim() : "") || original.buyer_email?.trim() || ""
  if (!EMAIL_RE.test(to)) throw badRead()
  const seen = new Set([to.toLowerCase()])
  const copies = (list: unknown): string[] => {
    if (list === undefined) return []
    if (!Array.isArray(list) || list.some((entry) => typeof entry !== "string" || entry.length > 254 || !EMAIL_RE.test(entry.trim()))) throw badRead()
    return list.map((entry: string) => {
      const email = entry.trim()
      if (seen.has(email.toLowerCase())) throw badRead()
      seen.add(email.toLowerCase())
      return email
    })
  }
  const cc = copies(value.cc), bcc = copies(value.bcc)
  if (cc.length + bcc.length > 10) throw badRead()
  return { to, cc, bcc }
}
function attemptValue(value: unknown, original: TaxSupplementOriginal): TaxSupplementSendAttempt {
  if (!record(value) || !isInvoiceDocumentId(value.idempotency_key) || !timestamp(value.started_at) ||
    !["sending", "smtp_accepted", "failed", "unknown"].includes(String(value.status)) ||
    !(value.finished_at === null || timestamp(value.finished_at)) ||
    (["failed", "smtp_accepted"].includes(String(value.status)) && value.finished_at === null) ||
    (value.status === "sending" && value.finished_at !== null) ||
    (typeof value.finished_at === "string" && Date.parse(value.finished_at) < Date.parse(value.started_at)) ||
    !Array.isArray(value.cc) || !Array.isArray(value.bcc) || typeof value.to !== "string") throw badRead()
  // Wire addresses are already effective; a missing buyer address cannot alter them.
  const recipients = effectiveRecipients(value, { ...original, buyer_email: null })
  if (!same(recipients, { to: value.to, cc: value.cc, bcc: value.bcc })) throw badRead()
  return { idempotency_key: value.idempotency_key, ...recipients, started_at: value.started_at,
    status: value.status as TaxSupplementSendAttempt["status"], finished_at: value.finished_at as string | null }
}
function finalValue(value: unknown, original: TaxSupplementOriginal, expectedId?: string): TaxSupplementFinal {
  if (!record(value) || !isInvoiceDocumentId(value.id) || (expectedId !== undefined && value.id !== expectedId) || !matchesOriginal(value, original) ||
    typeof value.voluntary !== "boolean" || !date(value.issue_date) || !text(value.created_by) || !timestamp(value.created_at) ||
    !hash(value.pdf_sha256) || !Array.isArray(value.send_attempts)) throw badRead()
  const fields = fieldsValue({ ...value, number_assignment_confirmed: true })
  const attempts = value.send_attempts.map((attempt) => attemptValue(attempt, original))
  if (new Set(attempts.map((attempt) => attempt.idempotency_key.toLowerCase())).size !== attempts.length ||
    value.delivery_status !== (attempts.at(-1)?.status ?? "not_sent") ||
    attempts.some((attempt, index) => index > 0 && Date.parse(attempt.started_at) < Date.parse(attempts[index - 1].started_at))) throw badRead()
  return { id: value.id, invoice_id: original.id, original_number: original.number, original_issue_date: original.issue_date,
    original_pdf_sha256: original.pdf_sha256, kind: fields.kind, value: fields.value, reason: fields.reason, voluntary: value.voluntary,
    issue_date: value.issue_date, created_by: value.created_by, created_at: value.created_at, pdf_sha256: value.pdf_sha256,
    delivery_status: value.delivery_status as TaxSupplementDeliveryStatus, send_attempts: attempts }
}
function sameFinal(left: Immutable<TaxSupplementFinal>, right: Immutable<TaxSupplementFinal>) {
  const { delivery_status: _leftStatus, send_attempts: _leftAttempts, ...leftDocument } = left
  const { delivery_status: _rightStatus, send_attempts: _rightAttempts, ...rightDocument } = right
  void _leftStatus; void _leftAttempts; void _rightStatus; void _rightAttempts
  return same(leftDocument, rightDocument)
}
function assertDraftFinal(draft: TaxSupplementDraft, final: TaxSupplementFinal) {
  if (draft.status !== "finalized" || draft.finalized_supplement_id !== final.id || draft.issue_date !== final.issue_date ||
    draft.pdf_sha256 !== final.pdf_sha256 || draft.kind !== final.kind || draft.value !== final.value || draft.reason !== final.reason || draft.voluntary !== final.voluntary) throw badRead()
}
function editable(draft: Immutable<TaxSupplementDraft>) {
  if (draft.status !== "draft" || draft.version >= Number.MAX_SAFE_INTEGER) throw new Error("Dieser Ergänzungsentwurf ist nicht mehr bearbeitbar. Bitte den aktuellen Stand laden.")
}
function writable(invoice: Invoice) {
  if (invoice.archived || !["final", "sent", "partial", "paid", "overdue"].includes(invoice.status))
    throw new Error("Diese Rechnung erlaubt keinen neuen Ergänzungsauftrag.")
}
function sendAllowed(final: Immutable<TaxSupplementFinal>) {
  if (final.send_attempts.some((attempt) => attempt.status === "sending" || attempt.status === "unknown" || attempt.status === "smtp_accepted"))
    throw new Error("Ein Versand läuft noch, ist ungeklärt oder wurde bereits angenommen. Den konkreten Versuch prüfen; keinen neuen Versand starten.")
}

function commandValue(value: unknown): TaxSupplementCommand {
  if (!record(value) || value.schema !== 1 || !record(value.body) || !isInvoiceDocumentId(value.body.idempotency_key)) throw badPending()
  exactKeys(value, ["schema", "owner", "invoice", "operation", "draft", "final", "body"])
  const owner = ownerValue(value.owner), invoice = originalValue(value.invoice), body = value.body
  if (!isInvoiceDocumentId(body.idempotency_key)) throw badPending()
  const base = { schema: 1 as const, owner, invoice }
  if (value.operation === "create" || value.operation === "update") {
    exactKeys(body, ["kind", "value", "reason", "number_assignment_confirmed", "idempotency_key", ...(value.operation === "update" ? ["expected_version"] : [])])
    const fields = fieldsValue(body)
    if (value.final !== null) throw badPending()
    if (value.operation === "create") {
      if (value.draft !== null) throw badPending()
      return freeze({ ...base, operation: "create" as const, draft: null, final: null, body: { ...fields, idempotency_key: body.idempotency_key } })
    }
    const draft = draftValue(value.draft, invoice)
    editable(draft)
    if (body.expected_version !== draft.version) throw badPending()
    return freeze({ ...base, operation: "update" as const, draft, final: null, body: { ...fields, expected_version: draft.version, idempotency_key: body.idempotency_key } })
  }
  if (value.operation === "finalize") {
    exactKeys(body, ["expected_version", "idempotency_key", "finalization_confirmed"])
    const draft = draftValue(value.draft, invoice)
    editable(draft)
    if (value.final !== null || body.expected_version !== draft.version || body.finalization_confirmed !== true || !draft.number_assignment_confirmed) throw badPending()
    return freeze({ ...base, operation: "finalize" as const, draft, final: null,
      body: { expected_version: draft.version, idempotency_key: body.idempotency_key, finalization_confirmed: true as const } })
  }
  if (value.operation === "send") {
    exactKeys(body, ["idempotency_key", "to", "cc", "bcc"])
    if (value.draft !== null) throw badPending()
    const final = finalValue(value.final, invoice)
    sendAllowed(final)
    effectiveRecipients(body, invoice)
    if (final.send_attempts.some((attempt) => attempt.idempotency_key === body.idempotency_key)) throw badPending()
    return freeze({ ...base, operation: "send" as const, draft: null, final, body: {
      idempotency_key: body.idempotency_key,
      ...(body.to !== undefined ? { to: body.to as string } : {}),
      ...(body.cc !== undefined ? { cc: [...body.cc as string[]] } : {}),
      ...(body.bcc !== undefined ? { bcc: [...body.bcc as string[]] } : {}),
    } })
  }
  throw badPending()
}

export function newTaxSupplementCommand(invoice: Invoice, owner: InvoiceOwner, operation: "create", draft: undefined, fields: TaxSupplementFields): TaxSupplementCommand
export function newTaxSupplementCommand(invoice: Invoice, owner: InvoiceOwner, operation: "update", draft: TaxSupplementDraft, fields: TaxSupplementFields): TaxSupplementCommand
export function newTaxSupplementCommand(invoice: Invoice, owner: InvoiceOwner, operation: "finalize", draft: TaxSupplementDraft): TaxSupplementCommand
export function newTaxSupplementCommand(invoice: Invoice, owner: InvoiceOwner, operation: "send", final: TaxSupplementFinal, recipients?: TaxSupplementRecipients): TaxSupplementCommand
/** Call only from an explicit user action, including accepted/failed resends. */
export function newTaxSupplementCommand(
  invoice: Invoice, owner: InvoiceOwner, operation: TaxSupplementCommand["operation"],
  target?: TaxSupplementDraft | TaxSupplementFinal, fieldsOrRecipients?: TaxSupplementFields | TaxSupplementRecipients,
): TaxSupplementCommand {
  writable(invoice)
  if (operation === "create" || operation === "update") {
    const issues = taxSupplementFieldIssues(fieldsOrRecipients as TaxSupplementFields)
    if (issues.length) throw new InvoiceFieldError(issues)
  }
  const key = crypto.randomUUID()
  const command = commandValue({ schema: 1, owner, invoice: originalFromInvoice(invoice), operation,
    draft: operation === "update" || operation === "finalize" ? target : null,
    final: operation === "send" ? target : null,
    body: operation === "finalize" ? { expected_version: (target as TaxSupplementDraft)?.version, idempotency_key: key, finalization_confirmed: true }
      : { ...fieldsOrRecipients, idempotency_key: key, ...(operation === "update" ? { expected_version: (target as TaxSupplementDraft)?.version } : {}) },
  })
  if (command.operation === "send") freshSends.add(commandSignature(command))
  return command
}

export function pendingTaxSupplementKey(invoiceId: string, owner: InvoiceOwner): string {
  if (!isInvoiceDocumentId(invoiceId)) throw badPending()
  const checked = ownerValue(owner)
  return `va-tax-supplement:${JSON.stringify([checked.userId, checked.tenantId, checked.sessionId, invoiceId])}`
}
/** Corrupt or foreign storage is an error, never an empty pending slot. */
export function readPendingTaxSupplementCommand(invoice: Invoice, owner: InvoiceOwner): TaxSupplementPending | null {
  const key = pendingTaxSupplementKey(invoice.id, owner)
  const raw = sessionStorage.getItem(key)
  if (raw === null) return null
  try {
    const command = commandValue(JSON.parse(raw))
    if (!same(command.owner, ownerValue(owner)) || !same(command.invoice, originalFromInvoice(invoice))) throw badPending()
    return Object.freeze({ key, raw, command })
  } catch { throw badPending() }
}
/** Persist before the first write. An existing slot can only retain the same full request. */
export function persistTaxSupplementCommand(command: TaxSupplementCommand): TaxSupplementPending {
  const checked = commandValue(command)
  const key = pendingTaxSupplementKey(checked.invoice.id, checked.owner)
  const existing = sessionStorage.getItem(key)
  const raw = JSON.stringify(checked)
  if (existing !== null) {
    let prior: unknown
    try { prior = JSON.parse(existing) } catch { throw badPending() }
    if (!same(commandValue(prior), checked)) throw new Error("Für diese Rechnung ist bereits ein anderer Ergänzungsauftrag offen. Zuerst genau diesen Auftrag prüfen.")
    return Object.freeze({ key, raw: existing, command: checked })
  }
  sessionStorage.setItem(key, raw)
  if (sessionStorage.getItem(key) !== raw) throw badPending()
  return Object.freeze({ key, raw, command: checked })
}
function commandSignature(command: TaxSupplementCommand) { return JSON.stringify(commandValue(command)) }
/** Only a verified, settled readback permits removal. Never remove a replaced slot. */
export async function clearPendingTaxSupplementCommand(pending: TaxSupplementPending, signal: AbortSignal = AbortSignal.timeout(15000)): Promise<boolean> {
  const command = commandValue(pending.command)
  if (pending.key !== pendingTaxSupplementKey(command.invoice.id, command.owner) ||
    !same(commandValue(JSON.parse(pending.raw)), command) || !settledCommands.has(commandSignature(command))) throw badPending()
  await checkOwner(command.owner, signal)
  if (sessionStorage.getItem(pending.key) !== pending.raw) return false
  sessionStorage.removeItem(pending.key)
  const cleared = sessionStorage.getItem(pending.key) === null
  await checkOwner(command.owner, signal)
  return cleared
}

async function checkOwner(owner: InvoiceOwner, signal: AbortSignal) {
  const expected = ownerValue(owner)
  signal.throwIfAborted()
  const current = await currentInvoiceOwner(expected.userId, expected)
  if (!same(ownerValue(current), expected)) throw badPending()
  signal.throwIfAborted()
}
async function ownedRequest(path: string, owner: InvoiceOwner, signal: AbortSignal, options: { method?: "POST" | "PUT"; body?: unknown } = {}): Promise<unknown> {
  await checkOwner(owner, signal)
  try { return await invoiceRequest<unknown>(path, { ...options, signal }) }
  finally {
    // Check identity even when the response body, HTTP status or transport failed.
    await currentInvoiceOwner(owner.userId, ownerValue(owner))
    signal.throwIfAborted()
  }
}
const basePath = (original: TaxSupplementOriginal) => `/v1/invoices/${encodeURIComponent(original.id)}/tax-supplements`
async function readOriginal(original: TaxSupplementOriginal, owner: InvoiceOwner, signal: AbortSignal): Promise<Invoice> {
  const value = await ownedRequest(`/v1/invoices/${encodeURIComponent(original.id)}`, owner, signal)
  if (!record(value) || !same(originalFromInvoice(value as Invoice), original))
    throw new Error("Das Rechnungsoriginal stimmt nicht mehr mit dem gespeicherten Auftrag überein. Auftrag beibehalten und die Originalreferenzen klären.")
  return value as Invoice
}
async function readDraft(original: TaxSupplementOriginal, owner: InvoiceOwner, id: string, signal: AbortSignal) {
  if (!isInvoiceDocumentId(id)) throw badRead()
  return draftValue(await ownedRequest(`${basePath(original)}/drafts/${encodeURIComponent(id)}`, owner, signal), original, id)
}
async function readFinal(original: TaxSupplementOriginal, owner: InvoiceOwner, id: string, signal: AbortSignal) {
  if (!isInvoiceDocumentId(id)) throw badRead()
  return finalValue(await ownedRequest(`${basePath(original)}/${encodeURIComponent(id)}`, owner, signal), original, id)
}

export async function readTaxSupplementState(invoice: Invoice, owner: InvoiceOwner, signal: AbortSignal): Promise<{ drafts: TaxSupplementDraft[]; finals: TaxSupplementFinal[] }> {
  const original = originalFromInvoice(invoice)
  await readOriginal(original, owner, signal)
  const [draftRows, finalRows] = await Promise.all([
    ownedRequest(`${basePath(original)}/drafts`, owner, signal), ownedRequest(basePath(original), owner, signal),
  ])
  if (!Array.isArray(draftRows) || !Array.isArray(finalRows)) throw badRead()
  const drafts = draftRows.map((row) => draftValue(row, original)), finals = finalRows.map((row) => finalValue(row, original))
  if (new Set(drafts.map((draft) => draft.id.toLowerCase())).size !== drafts.length ||
    new Set(finals.map((final) => final.id.toLowerCase())).size !== finals.length) throw badRead()
  for (const draft of drafts) {
    if (draft.status === "finalized") {
      const final = finals.find((entry) => entry.id === draft.finalized_supplement_id)
      if (!final) throw badRead()
      assertDraftFinal(draft, final)
    }
  }
  await readOriginal(original, owner, signal)
  return { drafts, finals }
}
export async function readTaxSupplementDraft(invoice: Invoice, owner: InvoiceOwner, id: string, signal: AbortSignal): Promise<TaxSupplementDraft> {
  const original = originalFromInvoice(invoice)
  await readOriginal(original, owner, signal)
  const draft = await readDraft(original, owner, id, signal)
  await readOriginal(original, owner, signal)
  return draft
}
export async function readTaxSupplementFinal(invoice: Invoice, owner: InvoiceOwner, id: string, signal: AbortSignal): Promise<TaxSupplementFinal> {
  const original = originalFromInvoice(invoice)
  await readOriginal(original, owner, signal)
  const final = await readFinal(original, owner, id, signal)
  await readOriginal(original, owner, signal)
  return final
}
function assertHistorical(command: TaxSupplementCommand, result: unknown): TaxSupplementDraftCommand {
  if (command.operation === "send" || !record(result) || result.idempotency_key !== command.body.idempotency_key || result.operation !== command.operation) throw badRead()
  const draft = draftValue(result.draft, command.invoice, command.draft?.id)
  const expectedFields = command.operation === "finalize" ? command.draft : command.body
  if (draft.kind !== expectedFields.kind || draft.value !== expectedFields.value || draft.reason !== expectedFields.reason ||
    draft.number_assignment_confirmed !== expectedFields.number_assignment_confirmed ||
    draft.version !== (command.operation === "create" ? 1 : command.body.expected_version + 1) ||
    draft.status !== (command.operation === "finalize" ? "finalized" : "draft") ||
    result.supplement_id !== draft.finalized_supplement_id ||
    (command.draft && (draft.created_by !== command.draft.created_by || draft.created_at !== command.draft.created_at ||
      draft.voluntary !== command.draft.voluntary || Date.parse(draft.updated_at) < Date.parse(command.draft.updated_at)))) throw badRead()
  return { idempotency_key: result.idempotency_key as string, operation: command.operation, draft, supplement_id: draft.finalized_supplement_id }
}
function assertCurrentDraft(historical: TaxSupplementDraft, current: TaxSupplementDraft) {
  if (current.version < historical.version || current.created_by !== historical.created_by || current.created_at !== historical.created_at ||
    current.voluntary !== historical.voluntary || Date.parse(current.updated_at) < Date.parse(historical.updated_at) ||
    (current.version === historical.version && !same(current, historical)) ||
    (historical.status === "finalized" && !same(current, historical))) throw badRead()
}
function exactSendAttempt(command: Extract<TaxSupplementCommand, { operation: "send" }>, final: TaxSupplementFinal) {
  if (!sameFinal(command.final, final) || final.send_attempts.length < command.final.send_attempts.length ||
    command.final.send_attempts.some((attempt, index) => !same(attempt, final.send_attempts[index]))) throw badRead()
  const attempt = final.send_attempts.find((entry) => entry.idempotency_key === command.body.idempotency_key)
  if (attempt && !same({ to: attempt.to, cc: attempt.cc, bcc: attempt.bcc }, effectiveRecipients(command.body, command.invoice))) throw badRead()
  return attempt ?? null
}
function confirmedRejection(command: TaxSupplementCommand, cause: unknown): InvoiceApiError | null {
  if (!(cause instanceof InvoiceApiError)) return null
  if (command.operation === "send") {
    const beforeReservation: Record<string, number> = { recipient_not_allowed: 403, missing_recipient: 400,
      invalid_recipient: 400, duplicate_recipient: 400, copy_limit_exceeded: 400, email_daily_limit: 429,
      email_not_configured: 501, tax_supplement_send_blocked: 409 }
    return beforeReservation[cause.code] === cause.status ? cause : null
  }
  if (cause.status !== 409) return null
  const codes = command.operation === "create"
    ? ["tax_supplement_draft_exists", "tax_supplement_exists"]
    : ["tax_supplement_version_conflict", "tax_supplement_draft_finalized", "tax_supplement_exists"]
  return codes.includes(cause.code) ? cause : null
}
/** null alone never permits clearing. A known transaction rejection additionally needs exact readback. */
export async function recoverTaxSupplementCommand(command: TaxSupplementCommand, signal: AbortSignal, writeError?: unknown): Promise<TaxSupplementRecovery | null> {
  const checked = commandValue(command)
  settledCommands.delete(commandSignature(checked))
  await readOriginal(checked.invoice, checked.owner, signal)
  let draft: TaxSupplementDraft | null = null, final: TaxSupplementFinal | null = null, settled = true
  if (checked.operation === "send") {
    final = await readFinal(checked.invoice, checked.owner, checked.final.id, signal)
    const attempt = exactSendAttempt(checked, final)
    if (!attempt) {
      const invoice = await readOriginal(checked.invoice, checked.owner, signal)
      const rejection = confirmedRejection(checked, writeError)
      if (!rejection) return null
      settledCommands.add(commandSignature(checked))
      return { draft: null, final, invoice, rejection }
    }
    settled = attempt.status === "failed" || attempt.status === "smtp_accepted"
  } else {
    const result = await ownedRequest(`${basePath(checked.invoice)}/draft-commands/${encodeURIComponent(checked.body.idempotency_key)}`, checked.owner, signal)
    if (result === null) {
      const invoice = await readOriginal(checked.invoice, checked.owner, signal)
      const rejection = confirmedRejection(checked, writeError)
      if (!rejection) return null
      const current = await readTaxSupplementState(invoice, checked.owner, signal)
      const draft = checked.draft ? current.drafts.find((entry) => entry.id === checked.draft.id) ?? null
        : current.drafts.find((entry) => entry.status === "draft") ?? null
      const final = draft?.finalized_supplement_id ? current.finals.find((entry) => entry.id === draft.finalized_supplement_id) ?? null
        : current.finals[0] ?? null
      if (checked.draft && (!draft || draft.version < checked.draft.version)) throw badRead()
      if ((rejection.code === "tax_supplement_version_conflict" && (!draft || draft.version <= checked.draft!.version)) ||
        (rejection.code === "tax_supplement_draft_finalized" && draft?.status !== "finalized") ||
        (rejection.code === "tax_supplement_draft_exists" && !draft) ||
        (rejection.code === "tax_supplement_exists" && !final)) throw badRead()
      await readOriginal(checked.invoice, checked.owner, signal)
      settledCommands.add(commandSignature(checked))
      return { draft, final, invoice, rejection }
    }
    const historical = assertHistorical(checked, result)
    draft = await readDraft(checked.invoice, checked.owner, historical.draft.id, signal)
    assertCurrentDraft(historical.draft, draft)
    if (draft.finalized_supplement_id !== null) {
      final = await readFinal(checked.invoice, checked.owner, draft.finalized_supplement_id, signal)
      assertDraftFinal(draft, final)
    }
  }
  const invoice = await readOriginal(checked.invoice, checked.owner, signal)
  if (settled) settledCommands.add(commandSignature(checked))
  return { draft, final, invoice, rejection: null }
}

/** Explicit continuation always retains the persisted payload/key; known sends are only read. */
export async function submitTaxSupplementCommand(command: TaxSupplementCommand, signal: AbortSignal, continuationConfirmed = false): Promise<void> {
  const checked = commandValue(command)
  const pending = readPendingTaxSupplementCommand(await readOriginal(checked.invoice, checked.owner, signal), checked.owner)
  if (!pending || !same(pending.command, checked)) throw badPending()
  if (checked.operation === "send") {
    const current = await readFinal(checked.invoice, checked.owner, checked.final.id, signal)
    if (current.send_attempts.some((attempt) => attempt.idempotency_key === checked.body.idempotency_key)) {
      exactSendAttempt(checked, current)
      return // A persisted attempt is read, never re-submitted.
    }
    if (!freshSends.has(commandSignature(checked)) && !continuationConfirmed)
      throw new Error("Den unveränderten gespeicherten Versandauftrag nur ausdrücklich fortsetzen.")
    exactSendAttempt(checked, current)
    if (!continuationConfirmed) {
      if (!same(current, checked.final)) throw badRead()
      sendAllowed(current)
    }
    freshSends.delete(commandSignature(checked))
  }
  const path = checked.operation === "create" ? `${basePath(checked.invoice)}/drafts`
    : checked.operation === "send" ? `${basePath(checked.invoice)}/${encodeURIComponent(checked.final.id)}/send`
      : `${basePath(checked.invoice)}/drafts/${encodeURIComponent(checked.draft.id)}${checked.operation === "finalize" ? "/finalize" : ""}`
  // The caller performs exact readback with a fresh lifecycle-bound timeout,
  // retaining the actual rejection even when a subsequent read is unavailable.
  const result = await ownedRequest(path, checked.owner, signal, { method: checked.operation === "update" ? "PUT" : "POST", body: checked.body })
  if (checked.operation === "send") {
    if (!exactSendAttempt(checked, finalValue(result, checked.invoice, checked.final.id))) throw badRead()
  } else draftValue(result, checked.invoice, checked.draft?.id)
}

export async function checkTaxSupplementDraft(invoice: Invoice, owner: InvoiceOwner, draft: TaxSupplementDraft, signal: AbortSignal): Promise<TaxSupplementCheck> {
  const original = originalFromInvoice(invoice), expected = draftValue(draft, original)
  const current = await readTaxSupplementDraft(invoice, owner, expected.id, signal)
  if (!same(current, expected)) throw badRead()
  const value = await ownedRequest(`${basePath(original)}/drafts/${encodeURIComponent(expected.id)}/check`, owner, signal)
  if (!record(value) || value.draft_id !== expected.id || value.version !== expected.version || typeof value.can_finalize !== "boolean" ||
    value.voluntary !== expected.voluntary || !Array.isArray(value.blocking_issues) ||
    !value.blocking_issues.every((issue) => record(issue) && text(issue.code)) ||
    value.can_finalize !== (value.blocking_issues.length === 0)) throw badRead()
  const after = await readTaxSupplementDraft(invoice, owner, expected.id, signal)
  if (!same(after, expected)) throw badRead()
  return { draft_id: expected.id, version: expected.version, can_finalize: value.can_finalize, voluntary: expected.voluntary,
    blocking_issues: value.blocking_issues.map((issue) => ({ code: (issue as { code: string }).code })) }
}

async function pdfResponse(path: string, owner: InvoiceOwner, signal: AbortSignal, expectedHash?: string): Promise<Blob> {
  await checkOwner(owner, signal)
  try {
    const response = await apiFetch(path, { credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error", signal })
    if (!response.ok) throw new InvoiceApiError(response.status, "tax_supplement_pdf_failed", [])
    if (response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/pdf") throw badRead()
    if (expectedHash !== undefined && response.headers.get("X-Content-SHA256") !== expectedHash) throw badRead()
    const bytes = await response.arrayBuffer()
    if (bytes.byteLength < 5 || !new Uint8Array(bytes).subarray(0, 5).every((byte, index) => byte === [37, 80, 68, 70, 45][index])) throw badRead()
    if (expectedHash !== undefined) {
      const digest = await crypto.subtle.digest("SHA-256", bytes)
      const actual = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
      if (actual !== expectedHash) throw new Error("Das Ergänzungs-PDF stimmt nicht mit der archivierten Prüfsumme überein.")
    }
    return new Blob([bytes], { type: "application/pdf" })
  } finally {
    await currentInvoiceOwner(owner.userId, ownerValue(owner))
    signal.throwIfAborted()
  }
}
/** Saved draft preview is explicitly not an archived/final PDF; no final hash is required. */
export async function previewTaxSupplementDraft(invoice: Invoice, owner: InvoiceOwner, draft: TaxSupplementDraft, signal: AbortSignal): Promise<Blob> {
  const original = originalFromInvoice(invoice), expected = draftValue(draft, original)
  editable(expected)
  const before = await readTaxSupplementDraft(invoice, owner, expected.id, signal)
  if (!same(before, expected)) throw badRead()
  const blob = await pdfResponse(`${basePath(original)}/drafts/${encodeURIComponent(expected.id)}/preview`, owner, signal)
  const after = await readTaxSupplementDraft(invoice, owner, expected.id, signal)
  if (!same(after, expected)) throw badRead()
  return blob
}
/** Return bytes only after exact document readback and both archived hash comparisons. */
export async function downloadTaxSupplementPdf(invoice: Invoice, owner: InvoiceOwner, final: TaxSupplementFinal, signal: AbortSignal): Promise<{ blob: Blob; filename: string }> {
  const original = originalFromInvoice(invoice), expected = finalValue(final, original)
  const before = await readTaxSupplementFinal(invoice, owner, expected.id, signal)
  if (!sameFinal(before, expected)) throw badRead()
  const blob = await pdfResponse(`${basePath(original)}/${encodeURIComponent(expected.id)}/pdf`, owner, signal, before.pdf_sha256)
  const after = await readTaxSupplementFinal(invoice, owner, expected.id, signal)
  if (!sameFinal(before, after)) throw badRead()
  return { blob, filename: `Rechnung-Ergaenzung-${expected.id}.pdf` }
}

// Sammelergänzung: dieselben Service-Schritte je Rechnung, serverseitig über
// /v1/tax-supplements/batch/*. Ein Batch-Schlüssel leitet je Rechnung und
// Schritt feste Schlüssel ab; Wiederholen mit demselben Schlüssel erzeugt
// keinen zweiten Beleg und keinen zweiten Versand.
export type OpenTaxSupplementState = "needs_supplement" | "draft_open" | "needs_transmission" | "transmission_unknown"
export type OpenTaxSupplement = {
  invoice_id: string
  number: string
  issue_date: string
  customer: string | null
  gross_total: number | null
  recipient: string | null
  completion_due_date: string | null
  state: OpenTaxSupplementState
  draft_id: string | null
  supplement_id: string | null
  delivery_status: TaxSupplementDeliveryStatus
}
export type OpenTaxSupplements = { items: OpenTaxSupplement[]; profile: { tax_number: string | null; vat_id: string | null } }
export type TaxSupplementBatchOutcome = "ok" | "already_done" | "error" | "unclear"
export type TaxSupplementBatchResult = {
  invoice_id: string
  number: string | null
  outcome: TaxSupplementBatchOutcome
  error: string | null
  supplement_id: string | null
  delivery_status: TaxSupplementDeliveryStatus | null
  to: string | null
}
const OPEN_STATES = ["needs_supplement", "draft_open", "needs_transmission", "transmission_unknown"]
const DELIVERY = ["not_sent", "sending", "smtp_accepted", "failed", "unknown"]
const nullableText = (value: unknown): value is string | null => value === null || typeof value === "string"
const badBatch = () => new Error("Die Antwort war nicht lesbar. Versuch es noch einmal, es entsteht kein zweiter Beleg.")

export async function loadOpenTaxSupplements(signal?: AbortSignal): Promise<OpenTaxSupplements> {
  const value = await invoiceRequest<unknown>("/v1/tax-supplements/open", { signal })
  if (!record(value) || !Array.isArray(value.items) || !record(value.profile) ||
    !nullableText(value.profile.tax_number) || !nullableText(value.profile.vat_id)) throw badRead()
  const items = value.items.map((item): OpenTaxSupplement => {
    if (!record(item) || !isInvoiceDocumentId(item.invoice_id) || !text(item.number) || !date(item.issue_date) ||
      !nullableText(item.customer) || !nullableText(item.recipient) || !nullableText(item.completion_due_date) ||
      !(item.gross_total === null || (typeof item.gross_total === "number" && Number.isSafeInteger(item.gross_total))) ||
      !OPEN_STATES.includes(String(item.state)) || !DELIVERY.includes(String(item.delivery_status)) ||
      !(item.draft_id === null || isInvoiceDocumentId(item.draft_id)) || !(item.supplement_id === null || isInvoiceDocumentId(item.supplement_id))) throw badRead()
    return item as OpenTaxSupplement
  })
  return { items, profile: { tax_number: value.profile.tax_number, vat_id: value.profile.vat_id } }
}

function batchResults(value: unknown, key: string, ids: string[]): TaxSupplementBatchResult[] {
  if (!record(value) || value.idempotency_key !== key.toLowerCase() || !Array.isArray(value.results) || value.results.length !== ids.length) throw badBatch()
  return value.results.map((entry, index): TaxSupplementBatchResult => {
    if (!record(entry) || entry.invoice_id !== ids[index].toLowerCase() || !nullableText(entry.number) ||
      !["ok", "already_done", "error", "unclear"].includes(String(entry.outcome)) || !nullableText(entry.error) ||
      ((entry.outcome === "error" || entry.outcome === "unclear") !== (typeof entry.error === "string")) ||
      !(entry.supplement_id === null || isInvoiceDocumentId(entry.supplement_id)) ||
      !(entry.delivery_status === null || DELIVERY.includes(String(entry.delivery_status))) || !nullableText(entry.to)) throw badBatch()
    return entry as TaxSupplementBatchResult
  })
}

/** Entwurf, Prüfung und Ausstellen je Rechnung; die Bestätigung gilt für alle übergebenen Rechnungen. */
export async function batchFinalizeTaxSupplements(key: string, invoiceIds: string[], fields: TaxSupplementFields & { number_assignment_confirmed: true }, signal?: AbortSignal) {
  const issues = taxSupplementFieldIssues(fields)
  if (issues.length) throw new InvoiceFieldError(issues)
  const value = await invoiceRequest<unknown>("/v1/tax-supplements/batch/finalize", {
    method: "POST", signal: signal ?? AbortSignal.timeout(60000),
    body: { idempotency_key: key, invoice_ids: invoiceIds, kind: fields.kind, value: fields.value, reason: fields.reason, number_assignment_confirmed: true },
  })
  return batchResults(value, key, invoiceIds)
}

/** Versand je Ergänzung über den bestehenden Versandweg, an die E-Mail-Adresse aus der Rechnung. */
export async function batchSendTaxSupplements(key: string, invoiceIds: string[], signal?: AbortSignal) {
  const value = await invoiceRequest<unknown>("/v1/tax-supplements/batch/send", {
    method: "POST", signal: signal ?? AbortSignal.timeout(60000), body: { idempotency_key: key, invoice_ids: invoiceIds },
  })
  return batchResults(value, key, invoiceIds)
}

const batchMessages: Record<string, string> = {
  tax_supplement_draft_differs: "Hier gibt es schon einen Entwurf mit anderen Angaben. Schließe ihn in der Rechnung ab.",
  tax_supplement_draft_exists: "Hier gibt es schon einen Entwurf. Schließe ihn in der Rechnung ab.",
  tax_supplement_target_exists: "Diese Nummer steht schon auf der Rechnung.",
  tax_supplement_unsupported_original: "Diese Rechnung lässt sich nicht ergänzen. Das geht nur bei PDF-Rechnungen mit 7 oder 19 % Umsatzsteuer.",
  tax_supplement_original_corrupt: "Das gespeicherte Original ist beschädigt. Eine Ergänzung ist nicht möglich.",
  tax_supplement_number_unconfirmed: "Die Bestätigung, dass die Nummer erteilt ist, fehlt.",
  tax_supplement_version_conflict: "Der Entwurf wurde inzwischen geändert. Versuch es noch einmal.",
  tax_supplement_missing: "Zu dieser Rechnung ist noch keine Ergänzung ausgestellt.",
  tax_supplement_send_blocked: "Die Ergänzung wird gerade versendet oder ist schon versendet.",
  pdf_transition_expired: "PDF-Rechnungen dieser Art dürfen nicht mehr neu versendet werden.",
  idempotency_conflict: "Dieser Schritt lief schon mit anderen Angaben. Lade die Seite neu.",
  invalid_tax_supplement: "Bitte Nummer und Begründung prüfen.",
  owner_only: "Nur der Inhaber darf Ergänzungen ausstellen und versenden.",
  insufficient_scope: "Dieser Zugang darf keine Ergänzungen ausstellen.",
  not_found: "Diese Rechnung gibt es nicht mehr.",
  missing_recipient: "Beim Kunden ist keine E-Mail hinterlegt. Sende die Ergänzung aus der Rechnung an eine andere Adresse.",
  invalid_recipient: "Die E-Mail-Adresse beim Kunden ist ungültig.",
  recipient_not_allowed: "Diese Empfängeradresse ist nicht freigegeben.",
  email_not_configured: "Der E-Mail-Versand ist nicht eingerichtet. Es wurde nichts versendet.",
  email_daily_limit: "Das Tageslimit für E-Mails ist erreicht. Sende morgen weiter.",
  email_send_failed: "Der Versand ist fehlgeschlagen. Du kannst es erneut versuchen.",
  email_delivery_state_unknown: "Ob die E-Mail rausging, ist unklar. Prüfe den Versandstand in der Rechnung.",
  state_unknown: "Nicht bestätigt. Versuch es noch einmal, es entsteht kein zweiter Beleg.",
}
export function taxSupplementBatchMessage(code: string | null): string {
  return (code && batchMessages[code]) ?? "Das ging bei dieser Rechnung nicht. Öffne sie und prüfe die Steuerergänzung."
}
