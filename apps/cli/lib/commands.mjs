/**
 * openfibu commands — thin adapters over the REST API (CONTRACT §4).
 * --json prints the raw data object, otherwise human-readable tables.
 * Amounts are passed as EUR strings (--amount 19.99 → amount_eur) and
 * displayed with 2 decimals + EUR.
 */
import { ApiError, UsageError, connect, download, request, upload } from "./client.mjs";
import { booleanFlag, integerFlag, jsonFlag, LIST_FLAGS, listQuery } from "./fields.mjs";
import { dateFlag, invoiceCorrectionSendBody, invoiceFinalizeBody, invoiceSendBody, invoiceTracking, invoiceDeliveryLabel, INVOICE_PDF_HELP, TAX_SUPPLEMENT_HELP, PENDING_TAX_FLAGS, positiveEuroFlag } from "./financial-commands.mjs";
import { BOOKING_TAX_HELP, BOOKING_TAX_FLAGS, bookingLifecycleLabel, bookingTaxFields, bookingTaxLines, copyBookingTax, printWarnings, sameBookingId, validateBookingFilters, writeBooking } from "./booking-tax.mjs";
import { draftDetails, draftFields, draftItemInput, invoiceVersion, INVOICE_REQUIRED_FIELDS_HELP } from "./invoice-inputs.mjs";
import { monthlyFinalizeBody, monthlyPaymentBody, MONTHLY_PAYMENT_FLAGS, MONTHLY_SERVICE_HELP } from "./invoice-monthly-commands.mjs";
import { removeWorkflowRecord, WORKFLOW_REMOVAL_HELP } from "./workflow-removal.mjs";
import { uploadContactLogo } from "./contact-logo.mjs";
import { randomUUID } from "node:crypto";

/** Parsed flag bag — `instance` and `json` are reserved, everything else is a command flag. */
export function flag(args, ...names) {
  for (const name of names) {
    const v = args[name];
    if (typeof v === "string") return v;
    if (Array.isArray(v)) {
      const s = v.find((x) => typeof x === "string");
      if (s !== undefined) return s;
    }
  }
  return undefined;
}

function flagAll(args, ...names) {
  const out = [];
  for (const name of names) {
    const v = args[name];
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) out.push(...v.filter((x) => typeof x === "string"));
  }
  return out;
}

function need(args, name, usage) {
  const v = flag(args, name);
  if (v === undefined || v === "") throw new UsageError(usage);
  return v;
}

function positionalId(args, usage) {
  const v = flag(args, "id");
  if (v !== undefined && v !== "") return v;
  const pos = args._positional ?? [];
  if (pos[0] !== undefined && pos[0] !== "") return pos[0];
  throw new UsageError(usage);
}

export function emit(ctx, text, data) {
  if (ctx.json) {
    process.stdout.write(JSON.stringify(data, null, 2) + "\n");
  } else {
    process.stdout.write(text + (data?.archived === true ? `\nArchiviert seit ${data.archived_at}. Original und Historie bleiben lesbar.` : "") + "\n");
  }
}

function pad(value, width) {
  return value.length > width ? value.slice(0, width - 1) + "…" : value + " ".repeat(width - value.length);
}

export function table(rows, headers) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[headers[i]] ?? "").length)));
  const line = (cells) => cells.map((c, i) => pad(c, widths[i])).join("  ");
  const out = [line(headers), line(widths.map((w) => "─".repeat(w)))];
  for (const row of rows) out.push(line(headers.map((h) => String(row[h] ?? ""))));
  return out.join("\n");
}

function short(id) {
  return String(id ?? "").slice(0, 8);
}

function asList(data, ...keys) {
  if (Array.isArray(data)) return { rows: data, total: data.length };
  for (const key of [...keys, "rows", "items", "data"]) {
    if (Array.isArray(data?.[key])) {
      const rows = data[key];
      return { rows, total: data?.total ?? rows.length, extra: data };
    }
  }
  return { rows: [], total: 0, extra: data };
}

/** Prefer the *_eur string from the API, fall back to minor units (SCALE=4). */
export function eurOf(row, eurKey = "amount_eur", minorKey = "amount") {
  if (!row || typeof row !== "object") return "";
  const e = row[eurKey];
  if (typeof e === "string" && e !== "") return e;
  if (typeof e === "number") return e.toFixed(2);
  const m = row[minorKey];
  if (typeof m === "number") return (m / 10000).toFixed(2);
  if (typeof m === "string" && /^-?\d+$/.test(m.trim())) return (Number(m.trim()) / 10000).toFixed(2);
  return "";
}

function eurCell(row, eurKey = "amount_eur", minorKey = "amount") {
  const v = eurOf(row, eurKey, minorKey);
  return v === "" ? "" : `${v} €`;
}

/** Copy optional CLI flags into the request body (EUR amounts end in -eur on the wire). */
function copyOpts(args, body, pairs) {
  for (const [opt, api] of pairs) {
    const v = flag(args, opt);
    if (v !== undefined) body[api] = ["active", "is_default", "show_in_menu", "movable_asset", "independently_usable"].includes(api) ? booleanFlag(v, opt) : v;
  }
}

/** Heutiges Datum als ISO-String (YYYY-MM-DD, lokal — nicht UTC). */
export function todayIso() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// --------------------------------------------------- unknown-flag detection
// P1-19/P2-08: unbekannte Flags werfen einen Fehler statt stillschweigend
// ignoriert zu werden. Ein Befehl pro Schlüssel ("command sub").
const GLOBAL_FLAGS = ["instance", "context", "json", "help", "h", "debug", "timeout-ms", "version"];

export const COMMAND_FLAGS = {
  config: GLOBAL_FLAGS,
  "auth login": [...GLOBAL_FLAGS, "token"],
  "auth whoami": GLOBAL_FLAGS,
  "auth logout": GLOBAL_FLAGS,
  health: GLOBAL_FLAGS,
  bookings: [...GLOBAL_FLAGS, "type", "from", "to", "coa", "contact", "currency", "min", "max", "limit", "page"],
  "booking show": [...GLOBAL_FLAGS, "id"],
  "booking add": [...GLOBAL_FLAGS, "type", "date", "amount", "tax-date", "tax-rate", "tax-amount", "currency", "coa", "counter-coa", "contact", "category", "doc-number", "document-number", "iban", "notes", "rationale", "status", "sphere"],
  "booking update": [...GLOBAL_FLAGS, "id", "type", "date", "amount", "tax-date", "tax-rate", "tax-amount", "currency", "coa", "counter-coa", "contact", "category", "doc-number", "document-number", "iban", "notes", "rationale", "status"],
  "booking rm": [...GLOBAL_FLAGS, "id"],
  "booking reverse": [...GLOBAL_FLAGS, "id", "reason", "date"],
  "booking link-doc": [...GLOBAL_FLAGS, "id", "document-id"],
  "booking unlink-doc": [...GLOBAL_FLAGS, "id", "document-id"],
  "booking suggest": [...GLOBAL_FLAGS, "bank-id"],
  documents: [...GLOBAL_FLAGS, "search", "from", "to", "limit", "page"],
  "document show": [...GLOBAL_FLAGS, "id"],
  "document add": [...GLOBAL_FLAGS, "file", "date", "info", "number", "counterparty", "amount", "currency"],
  "document update": [...GLOBAL_FLAGS, "id", "info", "counterparty", "amount", "currency"],
  "document rm": [...GLOBAL_FLAGS, "id"],
  accounts: GLOBAL_FLAGS,
  "account add": [...GLOBAL_FLAGS, "name", "holder", "iban", "bic", "bank-name", "skr-account", "cash"],
  "account update": [...GLOBAL_FLAGS, "id", "name", "holder", "iban", "bic", "bank-name", "skr-account", "cash", "no-cash"],
  "account rm": [...GLOBAL_FLAGS, "id"],
  skr: [...GLOBAL_FLAGS, "framework", "search", "limit", "page"],
  "skr add": [...GLOBAL_FLAGS, "framework", "number", "name"],
  "skr update": [...GLOBAL_FLAGS, "id", "framework", "number", "name"],
  "skr rm": [...GLOBAL_FLAGS, "id"],
  contacts: [...GLOBAL_FLAGS, "type", "search", "limit", "page"],
  "contact show": [...GLOBAL_FLAGS, "id"],
  "contact add": [...GLOBAL_FLAGS, "entity-type", "display-name", "abbreviation", "email", "phone", "website", "notes", "type", "street", "zip", "city", "country", "address-kind", "legal-name", "tax-id", "tax-number", "commercial-register", "managing-director", "registered-office", "iban", "bic", "first-name", "last-name", "birth-date", "position"],
  "contact update": [...GLOBAL_FLAGS, "id", "entity-type", "display-name", "abbreviation", "email", "phone", "website", "notes", "type", "street", "zip", "city", "country", "address-kind", "legal-name", "tax-id", "tax-number", "commercial-register", "managing-director", "registered-office", "iban", "bic", "first-name", "last-name", "birth-date", "position"],
  "contact rm": [...GLOBAL_FLAGS, "id"],
  categories: GLOBAL_FLAGS,
  "category list": GLOBAL_FLAGS,
  "category add": [...GLOBAL_FLAGS, "name", "parent-id", "kind"],
  "category rm": [...GLOBAL_FLAGS, "id"],
  articles: [...GLOBAL_FLAGS, "active", "search", "limit", "page"],
  "article add": [...GLOBAL_FLAGS, "name", "net-price", "unit", "tax-rate", "active"],
  "article update": [...GLOBAL_FLAGS, "id", "name", "net-price", "unit", "tax-rate", "active"],
  "article rm": [...GLOBAL_FLAGS, "id"],
  invoices: [...GLOBAL_FLAGS, "status", "type", "overdue", "limit", "page"],
  "invoice show": [...GLOBAL_FLAGS, "id"],
  "invoice add": [...GLOBAL_FLAGS, "contact-id", "item", "items", "issue-date", "due-date", "valid-until", "notes"],
  "invoice update": [...GLOBAL_FLAGS, "id", "notes", "due-date", "issue-date"],
  "invoice finalize": [...GLOBAL_FLAGS, "id", "format", "invoice-format", "business-case", "recipient-consent", "force", "pending-tax", ...PENDING_TAX_FLAGS],
  "invoice rm": [...GLOBAL_FLAGS, "id"],
  "invoice send": [...GLOBAL_FLAGS, "id", "to", "cc", "bcc", "force", "pending-tax", "idempotency-key", "confirm-send"],
  "invoice correction send": [...GLOBAL_FLAGS, "id", "to", "cc", "bcc", "idempotency-key", "confirm-send"],
  "invoice payment": GLOBAL_FLAGS,
  "invoice payment add": [...GLOBAL_FLAGS, "id", "amount", "booking-id", "bank-account-id", "paid-at"],
  "invoice pdf": [...GLOBAL_FLAGS, "id", "out"],
  "invoice xml": [...GLOBAL_FLAGS, "id", "out"],
  quotes: [...GLOBAL_FLAGS, "status", "limit", "page"],
  "quote add": [...GLOBAL_FLAGS, "contact-id", "item", "items", "valid-until", "notes", "document-settings"],
  "quote convert": [...GLOBAL_FLAGS, "id"],
  "quote rm": [...GLOBAL_FLAGS, "id"],
  reminders: [...GLOBAL_FLAGS, "due-within-days"],
  assets: [...GLOBAL_FLAGS, "method", "limit", "page"],
  "asset add": [...GLOBAL_FLAGS, "name", "category-id", "category", "acquired-at", "cost", "method", "useful-life", "notes"],
  "asset update": [...GLOBAL_FLAGS, "id", "name", "category-id", "category", "acquired-at", "cost", "method", "useful-life", "notes"],
  "asset rm": [...GLOBAL_FLAGS, "id"],
  "asset schedule": [...GLOBAL_FLAGS, "id"],
  dashboard: [...GLOBAL_FLAGS, "year", "account-id", "basis", "include-drafts"],
  euer: [...GLOBAL_FLAGS, "year"],
  "open-items": GLOBAL_FLAGS,
  "token create": [...GLOBAL_FLAGS, "name", "scopes", "expires-in-days", "no-expiry"],
  tokens: [...GLOBAL_FLAGS],
  "token revoke": [...GLOBAL_FLAGS, "id"],
  "number-ranges": GLOBAL_FLAGS,
  "number-ranges list": GLOBAL_FLAGS,
  "number-ranges ensure": [...GLOBAL_FLAGS, "kind", "prefix", "letter", "year", "current"],
  setup: [...GLOBAL_FLAGS, "display-name", "entity-type", "legal-name", "tax-id", "tax-number", "first-name", "last-name", "email", "phone", "website", "street", "zip", "city", "country", "address-kind", "bank-name", "iban", "bic", "holder", "receipt-prefix", "receipt-letter", "categories", "skip-categories", "skip-bank", "skip-range"]
};

for (const key of ["documents", "accounts", "skr", "contacts", "articles", "invoices", "quotes", "assets", "categories", "category list", "reminders", "open-items"]) {
  COMMAND_FLAGS[key] = [...new Set([...COMMAND_FLAGS[key], ...LIST_FLAGS])];
}
for (const key of ["contact add", "contact update"]) COMMAND_FLAGS[key].push("addresses", "types", "roles", "role", "logo-path");
for (const key of ["skr add", "skr update"]) COMMAND_FLAGS[key].push("is-default", "show-in-menu");
for (const key of ["article add", "article update"]) COMMAND_FLAGS[key].push("description");
for (const key of ["contact add", "article add"]) COMMAND_FLAGS[key].push("idempotency-key");
for (const key of ["invoice add", "invoice update", "quote add"]) COMMAND_FLAGS[key].push("contact-id", "item", "items", "delivery-date", "buyer-reference", "seller-snapshot", "buyer-snapshot", "valid-until", "issue-date", "due-date");
COMMAND_FLAGS["invoice update"].push("status");
COMMAND_FLAGS["quote update"] = [...COMMAND_FLAGS["invoice update"], "document-settings"];
for (const key of ["invoice add", "invoice update"]) COMMAND_FLAGS[key].push("seller-contact-id", "payment-terms", "document-settings", "service-period-start", "service-period-end");
COMMAND_FLAGS["invoice send"].push("format", "invoice-format", "business-case", "recipient-consent");
COMMAND_FLAGS["invoice add"].push("idempotency-key");
COMMAND_FLAGS["quote add"].push("idempotency-key");
COMMAND_FLAGS["quote update"].push("expected-version");
COMMAND_FLAGS["invoice update"].push("expected-version", "cancel-reason");
COMMAND_FLAGS["contact update"].push("expected-updated-at");
COMMAND_FLAGS["article update"].push("expected-version");
COMMAND_FLAGS["invoice finalize"].push("monthly-services");
COMMAND_FLAGS["invoice payment add"].push(...MONTHLY_PAYMENT_FLAGS);
for (const key of ["booking add", "booking update"]) COMMAND_FLAGS[key] = [...new Set([...COMMAND_FLAGS[key], ...BOOKING_TAX_FLAGS])];
COMMAND_FLAGS.bookings.push("include-counter", "flat");
COMMAND_FLAGS["booking add"].push("document-id");
for (const key of ["asset add", "asset update"]) COMMAND_FLAGS[key].push("parent-id", "booking-id");
COMMAND_FLAGS.assets.push("parent-id");
for (const key of ["bookings", "documents", "accounts", "skr", "contacts", "articles", "invoices", "quotes", "assets", "categories", "category list", "reminders", "number-ranges", "number-ranges list"]) COMMAND_FLAGS[key].push("archived");
COMMAND_FLAGS.setup.push("invoice-prefix", "invoice-letter", "quote-prefix", "quote-letter", "skr-account");
COMMAND_FLAGS["asset add"].push("extra-booking-ids", "movable-asset", "independently-usable", "fixed-asset-coa-id", "depreciation-coa-id", "declining-rate");
COMMAND_FLAGS["asset update"].push("declining-rate");

/**
 * Wirft einen UsageError bei Flags, die der Befehl nicht kennt (P1-19).
 * `key` ist "command" oder "command sub" — ohne Tabelleneintrag wird nicht
 * geprüft (dann greift die "Unknown command"-Meldung).
 */
export function checkUnknownFlags(key, flags) {
  const allowed = COMMAND_FLAGS[key];
  if (!allowed) return;
  for (const name of Object.keys(flags)) {
    if (name === "_positional" || allowed.includes(name)) continue;
    throw new UsageError(
      `Unknown flag --${name} for "openfibu ${key}". ` +
        `Allowed: ${allowed.map((f) => `--${f}`).join(" ")} (try: openfibu ${key.split(" ")[0]} --help)`
    );
  }
}

// ------------------------------------------------------------------- bookings

export const BOOKINGS_LIST_HELP = `Aufbau: Jede Zeile ist eine Buchung, ein Bankkopf (type bank) oder eine Teilbuchung (type entry). Ein Bankkopf enthält seine Teilbuchungen zusätzlich unter entries, dort zeigt parent_booking_id auf den Bankkopf. Teilbuchungen mit dem Bankkonto im Soll stehen ohne Weiteres nur unter entries; --include-counter true zeigt sie auch als eigene Zeile.
--flat liefert jede Buchung genau einmal als eigene Zeile, ohne entries. Zusammengehöriges findet parent_booking_id. Für Skripte und Summen diese Form nehmen.`;

export const BOOKING_STATUS_HELP = `Ein Bankkopf ist die importierte Bankquelle, keine Journalbuchung. allocation_status beschreibt die Zuordnung: unassigned|partial|complete. journal_status beschreibt die Festschreibung der verknüpften Entries: unposted|partial|posted. Diese Felder gelten nur für Bankköpfe; Entries liefern null und behalten ihren eigenen lifecycle draft|posted|reversed.
status open|linked|ok und lifecycle bleiben getrennt erhalten. linked bedeutet keine Festschreibung. Fehlende oder unbekannte Statusfelder älterer Server bleiben unbekannt; keine Ableitung aus linked, Konten oder Bankkopf-lifecycle. --json erhält alle API-Felder unverändert.
${WORKFLOW_REMOVAL_HELP}`;

function bookingStatusFields(booking) {
  const fields = { lifecycle: bookingLifecycleLabel(booking?.lifecycle) };
  if (booking?.type !== 'bank') return fields;
  const label = (value, labels) => Object.hasOwn(labels, value) ? `${labels[value]} [${value}]` : 'Unbekannt';
  fields.Zuordnung = label(booking.allocation_status, { unassigned: 'Nicht zugeordnet', partial: 'Teilweise zugeordnet', complete: 'Vollständig zugeordnet' });
  fields.Journal = label(booking.journal_status, { unposted: 'Nicht festgeschrieben', partial: 'Teilweise festgeschrieben', posted: 'Festgeschrieben' });
  return fields;
}

function bookingStatusLines(booking) {
  return Object.entries(bookingStatusFields(booking)).map(([name, value]) => `  ${name}: ${value}`).join('\n');
}

export async function cmdBookings(args, ctx) {
  validateBookingFilters(args);
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/bookings",
    query: { ...listQuery(args),
      type: flag(args, "type"), include_counter: flag(args, "include-counter"),
      ...(args.flat === true ? { flat: "true" } : {}),
      from: flag(args, "from"),
      to: flag(args, "to"),
      coa: flag(args, "coa"),
      contact: flag(args, "contact"),
      currency: flag(args, "currency"),
      min: flag(args, "min"),
      max: flag(args, "max"),
      page: flag(args, "page"),
      limit: flag(args, "limit")
    },
    token: key
  });
  const { rows } = asList(data, "bookings");
  // The list carries no total. A full page may continue, also for --json readers.
  const page = Number(flag(args, "page") ?? 1);
  if (rows.length === Number(flag(args, "limit") ?? 50))
    console.error(`Hinweis: Seite ${page} ist voll. Weitere Buchungen mit --page ${page + 1}, je Seite höchstens --limit 100.`);
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Buchungen gefunden.");
  console.log(
    table(
      rows.map((b) => ({
        id: short(b.id),
        date: b.booking_date ?? "",
        type: b.type ?? "",
        amount: eurCell(b),
        ...bookingTaxFields(b),
        status: b.status ?? "",
        ...bookingStatusFields(b),
        doc: b.document_number ?? "",
        ...(args.flat === true ? { bankkopf: b.parent_booking_id ? short(b.parent_booking_id) : "" } : {}),
        notes: (b.notes ?? "").slice(0, 40)
      })),
      ["id", "date", "type", "amount", ...Object.keys(bookingTaxFields({})), "status", "lifecycle", "Zuordnung", "Journal", "doc", ...(args.flat === true ? ["bankkopf"] : []), "notes"]
    )
  );
  console.log(`\n${rows.length} Buchung(en) auf ${url}`);
}

export const BOOKING_HELP = `openfibu booking — show | add | update | bulk | cents | rounding-difference | entry add | journal | journal show | tax-cases | rm | reverse | link-doc | unlink-doc | suggest

Usage:
  openfibu booking show --id <id>
  openfibu booking tax-cases [--json]
  openfibu booking journal [--lifecycle draft|posted|reversed] [--page 1 --limit 25]
  openfibu booking journal show --id <entry-id>
  openfibu booking add --type bank|entry --date <iso> --amount <eur>
                              [--tax-date <iso>] [--tax-rate <n>] [--coa <id>] [--counter-coa <id>]
                              [--contact <id>] [--category <id>] [--document-number <v>] (auch --doc-number)
                              [--iban <v>] [--currency EUR] [--notes <buchungstext>]
                              [--rationale <herleitung>] [--status draft]
                              [--sphere ideal|assets|purpose|business] (Vereine und Stiftungen, purpose nur gemeinnützig)
                              (standardmäßig draft, auch mit beiden Konten)
  --notes ist der Buchungstext: kurz und lesbar, höchstens etwa 60 Zeichen mit
  Leerzeichen. Kursrechnung, Rechtsgrundlage und Begründung gehören in --rationale.
  openfibu booking update --id <id> [--amount <eur> ...] [--tax-date <iso>]
  openfibu booking rm --id <id>   (nur drafts, auch ein Storno-Entwurf; sonst reverse)
  openfibu booking reverse --id <id> --reason <v> [--date <iso>]   (Storno per Gegenbuchung;
                              ohne --date am Tag der Buchung, sonst am ersten offenen Tag danach)
  openfibu booking link-doc --id <bookingId> --document-id <docId>
  openfibu booking unlink-doc --id <bookingId> --document-id <docId>
  openfibu booking suggest --bank-id <id>
  openfibu booking entry add --id <bankkopf-id> --amount <eur> [--tax-date <iso>] [--tax-category <kategorie> ...]
  openfibu booking bulk preview|apply|status   (mehrere Bankumsätze gleich kontieren)
  openfibu booking cents [apply]   (Entwürfe auf ganze Cent stellen)
  openfibu booking rounding-difference [book] --period YYYY-MM
  --tax-date ist das Steuerdatum (Leistungszeitpunkt). Reverse Charge (rc-incoming-*) und
  jeder Fall mit tax_date in den Pflichtfeldern braucht es ausdrücklich, sonst 422
  reverse_charge_tax_date_required bzw. tax_context_required.

${BOOKING_STATUS_HELP}

${BOOKING_TAX_HELP}`;

const BOOKING_FIELDS = [
  ["type", "type"],
  ["date", "booking_date"],
  ["tax-date", "tax_date"],
  ["amount", "amount_eur"],
  ["tax-amount", "tax_amount_eur"],
  ["currency", "currency"],
  ["coa", "coa_id"],
  ["counter-coa", "counter_coa_id"],
  ["contact", "contact_id"],
  ["category", "category_id"],
  ["doc-number", "document_number"],
  ["document-number", "document_number"],
  ["iban", "foreign_iban"],
  ["notes", "notes"],
  ["rationale", "rationale"],
  ["status", "status"],
  ["sphere", "sphere"]
];

/** Stored tax date, or the derived one marked as not stored. */
function taxDateCell(b) {
  if (b.tax_date) return b.tax_date;
  return b.effective_tax_date ? `nicht gespeichert, wirksam ${b.effective_tax_date} = Buchungsdatum` : "—";
}

export async function cmdBookingShow(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "openfibu booking show needs --id <id>");
  const data = await request(url, { path: `/v1/bookings/${encodeURIComponent(id)}`, token: key });
  const b = data?.booking ?? data;
  if (ctx.json) return emit(ctx, "", data);
  const lines = [
    `Buchung ${b.id ?? id}`,
    `  Typ:      ${b.type ?? "—"}`,
    `  Datum:    ${b.booking_date ?? "—"} (Steuer: ${taxDateCell(b)})`,
    `  Betrag:   ${eurCell(b)} ${b.currency ?? ""}`,
    `  Steuerbetrag: ${eurCell(b, "tax_amount_eur", "tax_amount")}`,
    bookingTaxLines(b),
    `  Status:   ${b.status ?? "—"}`,
    bookingStatusLines(b),
    `  Belegnr.: ${b.document_number ?? "—"}`,
    `  IBAN:     ${b.foreign_iban ?? "—"}`,
    `  Buchungstext: ${b.notes ?? "—"}`,
    ...(b.rationale ? [`  Herleitung: ${b.rationale}`] : [])
  ];
  if (Array.isArray(b.entries) && b.entries.length) {
    lines.push(`  Splits (${b.entries.length}):`);
    for (const e of b.entries) lines.push(`    - ${e.id} ${e.booking_date ?? ""} ${eurCell(e)} Status: ${e.status ?? "Unbekannt"}, lifecycle: ${bookingLifecycleLabel(e.lifecycle)} ${e.notes ?? ""}\n${bookingTaxLines(e, "      ")}`);
  }
  if (Array.isArray(b.documents) && b.documents.length) {
    lines.push(`  Belege (${b.documents.length}):`);
    for (const d of b.documents) lines.push(`    - ${short(d.id)} ${d.number ?? ""} ${d.filename ?? ""}`);
  }
  console.log(lines.join("\n"));
}

export async function cmdBookingAdd(args, ctx) {
  checkUnknownFlags("booking add", args);
  const { url, key } = connect(args.instance);
  const type = need(args, "type", "openfibu booking add needs --type bank|entry");
  const date = need(args, "date", "openfibu booking add needs --date <iso>");
  const amount = need(args, "amount", "openfibu booking add needs --amount <eur> (z. B. 19.99)");
  const body = { type, booking_date: date, amount_eur: amount };
  if (args['document-id'] !== undefined) body.document_id = args['document-id'];
  copyOpts(args, body, BOOKING_FIELDS.filter(([o]) => !["type", "date", "amount"].includes(o)));
  copyBookingTax(args, body, true);
  const data = await writeBooking(url, { key, method: "POST", path: "/v1/bookings", body });
  const b = data?.booking ?? data;
  emit(ctx, `Buchung angelegt und zurückgelesen ${b.id} (${eurCell(b)})\n${bookingTaxLines(b)}\n${bookingStatusLines(b)}`, data);
}

export async function cmdBookingUpdate(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu booking update needs --id <id>");
  const body = {};
  copyOpts(args, body, BOOKING_FIELDS);
  copyBookingTax(args, body);
  if (Object.keys(body).length === 0) throw new UsageError("openfibu booking update needs at least one field to change");
  const data = await writeBooking(url, { key, method: "PUT", path: `/v1/bookings/${encodeURIComponent(id)}`, body, id });
  const b = data?.booking ?? data;
  emit(ctx, `✓ Buchung aktualisiert und zurückgelesen ${b.id}\n${bookingTaxLines(b)}\n${bookingStatusLines(b)}`, data);
}

export async function cmdBookingRm(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu booking rm needs --id <id>");

  const data = await removeWorkflowRecord(url, { path: `/v1/bookings/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ Buchung gelöscht ${id}`, data);
}

export async function cmdBookingReverse(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu booking reverse needs --id <id>");
  const body = {};
  if (args.reason) body.reason = args.reason;
  if (args.date) body.date = args.date;
  const data = await writeBooking(url, { key, method: "POST", path: `/v1/bookings/${encodeURIComponent(id)}/reverse`, body });
  const b = data?.booking ?? data;
  const originalData = await request(url, { path: `/v1/bookings/${encodeURIComponent(id)}`, token: key });
  const original = originalData?.booking ?? originalData;
  const historical = original?.lifecycle === "reversed" && sameBookingId(original.reversed_by, b.id);
  const pending = b.lifecycle === "draft" && original?.lifecycle === "posted" && (original.reversed_by === null || sameBookingId(original.reversed_by, b.id));
  if (!sameBookingId(original?.id, id) || !sameBookingId(b.reversal_of, id) || (!historical && !pending)) throw new UsageError(`Stornorücklesung nicht bestätigt. booking show ${id} --json lesen; nicht erneut stornieren.`);
  emit(ctx, `✓ Gegenbuchung ${b.id} zu ${id}, beide zurückgelesen${b.lifecycle === "draft" ? "; Entwurf bis zur Periodensperre" : ""}\n${b.reversal?.message ? `${b.reversal.message}\n` : ""}${bookingTaxLines(b)}\n${bookingStatusLines(b)}`, data);
}

export async function cmdBookingLinkDoc(args, ctx, unlink = false) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", `openfibu booking ${unlink ? "unlink-doc" : "link-doc"} needs --id <bookingId>`);
  const docId = need(args, "document-id", `openfibu booking ${unlink ? "unlink-doc" : "link-doc"} needs --document-id <docId>`);
  const data = unlink
    ? await request(url, {
        method: "DELETE",
        path: `/v1/bookings/${encodeURIComponent(id)}/documents`,
        body: { document_id: docId },
        token: key
      })
    : await request(url, {
        method: "POST",
        path: `/v1/bookings/${encodeURIComponent(id)}/documents`,
        body: { document_id: docId },
        token: key
      });
  emit(ctx, unlink ? `✓ Beleg-Verknüpfung gelöst (${id} ↔ ${docId})` : `✓ Beleg verknüpft (${id} ↔ ${docId})`, data);
}

export async function cmdBookingSuggest(args, ctx) {
  const { url, key } = connect(args.instance);
  const bankId = need(args, "bank-id", "openfibu booking suggest needs --bank-id <id>");
  const data = await request(url, { path: "/v1/bookings/suggest", query: { bank_id: bankId }, token: key });
  if (ctx.json) return emit(ctx, "", data);
  const s = data?.suggestion ?? data ?? {};
  console.log(
    [
      `Kontierungsvorschlag für Bankbuchung ${short(bankId)}`,
      `  SKR:      ${s.coa_id ?? s.coa ?? "—"}`,
      bookingTaxLines(s),
      `  Belegnr.: ${s.document_number ?? "—"}`,
      ...(Array.isArray(s.splits) ? [`  Splits:   ${s.splits.length} Vorlage(n)`, ...s.splits.map((split) => bookingTaxLines(split, "    "))] : [])
    ].join("\n")
  );
}

// ------------------------------------------------------------------- documents

export async function cmdDocuments(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/documents",
    query: { ...listQuery(args),
      search: flag(args, "search"),
      from: flag(args, "from"),
      to: flag(args, "to"),
      page: flag(args, "page"),
      limit: flag(args, "limit")
    },
    token: key
  });
  const { rows, total } = asList(data, "documents");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Belege gefunden.");
  console.log(
    table(
      rows.map((d) => ({
        id: short(d.id),
        number: d.number ?? "",
        date: d.date ?? "",
        counterparty: (d.counterparty ?? "").slice(0, 30),
        amount: d.total_amount_eur == null ? "" : `${d.total_amount_eur} ${d.currency ?? ""}`.trim(),
        file: d.filename ?? "",
        info: (d.info ?? "").slice(0, 40)
      })),
      ["id", "number", "date", "counterparty", "amount", "file", "info"]
    )
  );
  console.log(`\n${rows.length}/${total} Beleg(e) auf ${url}`);
}

export const DOCUMENT_HELP = `openfibu document — show | add | update | rm

Usage:
  openfibu document show --id <id>
  openfibu document add <file> --date <iso> [--info <text>] [--number <v>]
                        [--counterparty <name>] [--amount <brutto>] [--currency <ISO>]
  openfibu document update --id <id> [--info <text>]
                        [--counterparty <name>] [--amount <brutto>] [--currency <ISO>]
  Belegnummer und Belegdatum sind nach dem Upload gesperrt; document update lehnt
  --number und --date ab (API: 409 document_locked).
  openfibu document rm --id <id>

Ohne --date nutzt die CLI das heutige Datum als Belegdatum (Pflichtfeld der API).
--counterparty, --amount und --currency sind optional und stehen so auf dem Beleg:
Gegenpartei (Lieferant oder Kunde), Bruttobetrag als Dezimalzahl (1234.56 oder 1.234,56,
Gutschrift negativ) und ISO-Währung (EUR, USD). Ein Betrag braucht eine Währung.
Leerer Wert (--amount "") leert das Feld. Nichts aus --info ableiten, nur Angaben vom Beleg.
Steht derselbe Beleg vermutlich schon da (gleiche Datei, gleiche Rechnungsnummer oder gleicher
Betrag und Tag beim selben Lieferanten), nennt die Antwort die anderen in duplicates. Es bleibt gespeichert.
${WORKFLOW_REMOVAL_HELP}`;

export async function cmdDocumentShow(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "openfibu document show needs --id <id>");
  const data = await request(url, { path: `/v1/documents/${encodeURIComponent(id)}`, token: key });
  const d = data?.document ?? data;
  if (ctx.json) return emit(ctx, "", data);
  console.log(
    [
      `Beleg ${d.id ?? id}`,
      `  Nummer: ${d.number ?? "—"}`,
      `  Datum:  ${d.date ?? "—"}`,
      `  Datei:  ${d.filename ?? "—"}`,
      `  Gegenpartei: ${d.counterparty || "—"}`,
      `  Betrag: ${d.total_amount_eur == null ? "—" : `${d.total_amount_eur} ${d.currency ?? ""}`.trim()}`,
      `  Info:   ${d.info ?? "—"}`
    ].join("\n")
  );
  printWarnings(d.duplicates);
}

export async function cmdDocumentAdd(args, ctx) {
  checkUnknownFlags("document add", args);
  const { url, key } = connect(args.instance);
  const file = flag(args, "file") ?? (args._positional ?? [])[0];
  if (!file) throw new UsageError("openfibu document add needs a file: document add <file> [--date <iso>] [--info <text>]");
  // Belegdatum ist API-Pflicht (CreateDocumentDto.date) — Default: heute (P1-21).
  const date = flag(args, "date") ?? todayIso();
  const data = await upload(url, {
    path: "/v1/documents",
    token: key,
    filePath: file,
    fields: {
      date,
      info: flag(args, "info"),
      number: flag(args, "number"),
      counterparty: flag(args, "counterparty"),
      total_amount_eur: flag(args, "amount"),
      currency: flag(args, "currency")
    }
  });
  const d = data?.document ?? data;
  printWarnings(d.duplicates);
  emit(ctx, `Beleg hochgeladen ${d.id ?? ""} (${d.number ?? ""}, Belegdatum ${date})`, data);
}

export async function cmdDocumentUpdate(args, ctx) {
  checkUnknownFlags("document update", args);
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu document update needs --id <id>");
  const body = {};
  copyOpts(args, body, [
    ["info", "info"],
    ["counterparty", "counterparty"],
    ["amount", "total_amount_eur"],
    ["currency", "currency"]
  ]);
  if (body.total_amount_eur === "") body.total_amount_eur = null;
  if (body.currency === "") body.currency = null;
  if (Object.keys(body).length === 0) throw new UsageError("openfibu document update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/documents/${encodeURIComponent(id)}`, body, token: key });
  const d = data?.document ?? data;
  emit(ctx, `✓ Beleg aktualisiert ${d.id ?? id}`, data);
}

export async function cmdDocumentRm(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu document rm needs --id <id>");

  const data = await removeWorkflowRecord(url, { path: `/v1/documents/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ Beleg gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- bank accounts

export async function cmdAccounts(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/bank-accounts", query: listQuery(args), token: key });
  const { rows, total } = asList(data, "bank_accounts", "accounts");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Konten gefunden.");
  console.log(
    table(
      rows.map((a) => ({
        id: short(a.id),
        name: a.name ?? "",
        iban: a.iban ?? "",
        skr: a.skr_account ?? "",
        cash: a.is_cash ? "ja" : ""
      })),
      ["id", "name", "iban", "skr", "cash"]
    )
  );
  console.log(`\n${rows.length}/${total} Konto/Konten auf ${url}`);
}

export const ACCOUNT_HELP = `openfibu account — add | update | rm

Usage:
  openfibu account add --name <v> [--holder <v>] [--iban <v>] [--bic <v>]
                              [--bank-name <v>] [--skr-account <n>] [--cash]
  openfibu account update --id <id> [--name <v> ...]
  openfibu account rm --id <id>   (Kasse ist nicht löschbar)`;

const ACCOUNT_FIELDS = [
  ["name", "name"],
  ["holder", "holder"],
  ["iban", "iban"],
  ["bic", "bic"],
  ["bank-name", "bank_name"],
  ["skr-account", "skr_account"]
];

export async function cmdAccountAdd(args, ctx) {
  checkUnknownFlags("account add", args);
  const { url, key } = connect(args.instance);
  const name = need(args, "name", "openfibu account add needs --name <v>");
  const body = { name };
  copyOpts(args, body, ACCOUNT_FIELDS.filter(([o]) => o !== "name"));
  if (args.cash === true) body.is_cash = true;
  const data = await request(url, { method: "POST", path: "/v1/bank-accounts", body, token: key });
  const a = data?.bank_account ?? data?.account ?? data;
  emit(ctx, `Konto angelegt „${a.name ?? name}" ${a.id ?? ""}`, data);
}

export async function cmdAccountUpdate(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu account update needs --id <id>");
  const body = {};
  copyOpts(args, body, ACCOUNT_FIELDS);
  if (args.cash === true) body.is_cash = true;
  if (args["no-cash"] === true) body.is_cash = false;
  if (Object.keys(body).length === 0) throw new UsageError("openfibu account update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/bank-accounts/${encodeURIComponent(id)}`, body, token: key });
  const a = data?.bank_account ?? data?.account ?? data;
  emit(ctx, `✓ Konto aktualisiert ${a.id ?? id}`, data);
}

export async function cmdAccountRm(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu account rm needs --id <id>");
  const data = await removeWorkflowRecord(url, { path: `/v1/bank-accounts/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ Konto gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- SKR chart of accounts

export async function cmdSkr(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/skr",
    query: { ...listQuery(args),
      framework: flag(args, "framework"),
      search: flag(args, "search"),
      page: flag(args, "page"),
      limit: flag(args, "limit")
    },
    token: key
  });
  const { rows, total } = asList(data, "skr", "accounts", "entries");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine SKR-Konten gefunden.");
  console.log(
    table(
      rows.map((s) => ({
        id: short(s.id),
        fw: s.framework ?? "",
        number: s.number ?? "",
        name: s.name ?? ""
      })),
      ["id", "fw", "number", "name"]
    )
  );
  console.log(`\n${rows.length}/${total} SKR-Konto/Konten auf ${url}`);
}

export async function cmdSkrAdd(args, ctx) {
  const { url, key } = connect(args.instance);
  const framework = need(args, "framework", "openfibu skr add needs --framework 04 (nur SKR04 wird angeboten)");
  const number = need(args, "number", "openfibu skr add needs --number <Kontonummer>");
  const name = need(args, "name", "openfibu skr add needs --name <v>");
  const body = { framework, number, name };
  copyOpts(args, body, [["is-default", "is_default"], ["show-in-menu", "show_in_menu"]]);
  const data = await request(url, { method: "POST", path: "/v1/skr", body, token: key });
  const s = data?.skr ?? data?.account ?? data;
  emit(ctx, `SKR-Konto angelegt ${s.number ?? number} ${s.name ?? name}`, data);
}

export async function cmdSkrUpdate(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu skr update needs --id <id>");
  const body = {};
  copyOpts(args, body, [
    ["framework", "framework"],
    ["number", "number"],
    ["name", "name"], ["is-default", "is_default"], ["show-in-menu", "show_in_menu"]
  ]);
  if (Object.keys(body).length === 0) throw new UsageError("openfibu skr update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/skr/${encodeURIComponent(id)}`, body, token: key });
  const s = data?.skr ?? data?.account ?? data;
  emit(ctx, `✓ SKR-Konto aktualisiert ${s.id ?? id}`, data);
}

export async function cmdSkrRm(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu skr rm needs --id <id>");
  const data = await removeWorkflowRecord(url, { path: `/v1/skr/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ SKR-Konto gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- contacts

export async function cmdContacts(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/contacts",
    query: { ...listQuery(args),
      type: flag(args, "type"),
      search: flag(args, "search"),
      page: flag(args, "page"),
      limit: flag(args, "limit")
    },
    token: key
  });
  const { rows, total } = asList(data, "contacts");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Kontakte gefunden.");
  console.log(
    table(
      rows.map((c) => ({
        id: short(c.id),
        name: c.display_name ?? "",
        type: c.entity_type ?? "",
        email: c.email ?? "",
        phone: c.phone ?? ""
      })),
      ["id", "name", "type", "email", "phone"]
    )
  );
  console.log(`\n${rows.length}/${total} Kontakt(e) auf ${url}`);
}

export const CONTACT_DETAILS_HELP = `--registered-office überträgt den bestätigten Satzungssitz unverändert in company_details.registered_office, nicht aus der Postanschrift abgeleitet. --managing-director enthält alle Geschäftsführer, --commercial-register das Registergericht und die tatsächlich erteilte Nummer. Mehrzeilige Werte und Leerzeichen bleiben unverändert; leere Angaben bleiben leer. Firmierung einschließlich i.G. unverändert eingeben, keine Registerdaten erfinden.
contact update --id <id> --logo-path <datei> lädt ein PNG (bis 10 MB, größer als 2048 Pixel oder 2 MB wird serverseitig verkleinert, dann meldet die Antwort logo_resized und nur die Referenz wird geprüft) oder JPEG (bis 2 MB und 2048 Pixel) über den Multipart-Logoendpunkt hoch, nur für Firmenkontakte mit Typ own. Keine weiteren Änderungsflags kombinieren: Der Logoauftrag sendet kein JSON-PUT und erhält die übrigen Firmendetails. Die CLI liest Kontakt und Logo-Bytes zurück und prüft SHA-256 vor der Erfolgsmeldung. --logo-path ist ein lokaler Dateipfad, kein gespeicherter invoice-logo:-Wert. Bei contact add zuerst ohne Logo anlegen, danach separat hochladen. Keine automatische Wiederholung bei unklarem Ausgang.
contact add und article add senden immer einen Wiederholungsschlüssel (--idempotency-key <uuid>, sonst zufällig). Bei unklarem Ausgang denselben Befehl mit demselben Schlüssel wiederholen: Der zuerst angelegte Eintrag kommt zurück (replayed:true), abweichende Angaben → 409 idempotency_conflict. Wurde der zu diesem Schlüssel angelegte Eintrag inzwischen gelöscht oder archiviert, antwortet die API 409 idempotency_key_used mit id und message. Dann nicht mit demselben Schlüssel wiederholen. Erst den Eintrag mit show --id <id> prüfen und nur bei weiterhin gewünschter Neuanlage einen neuen Schlüssel verwenden.
Achtung bei anderen contact update-Aufträgen: Mit einem Firmenfeld wird company_details vollständig ersetzt; mit einem Personenfeld wird person_details vollständig ersetzt. Ausgelassene Detailwerte werden gelöscht bzw. auf Standardwerte zurückgesetzt. Alle zu erhaltenden Steuer-, Bank- und übrigen Detailwerte ausdrücklich mitsenden. Ein bereits gespeichertes Logo erhält die API bei Firmenupdates ohne logo_path. Ohne Details-Flags bleibt das jeweilige Objekt unverändert. Die CLI führt kein automatisches GET/Merge aus. Vorher contact show --json prüfen und nachher erneut rücklesen; parallele Änderungen vermeiden.`;

export const CONTACT_HELP = `openfibu contact — show | add | update | rm

Usage:
  openfibu contact show --id <id>
  openfibu contact add --entity-type company|person --display-name <v>
                              [--email <v>] [--phone <v>] [--website <v>] [--notes <v>]
                              [--type customer|supplier|...]...
                              [--street <v>] [--zip <v>] [--city <v>] [--country DE] [--address-kind billing|shipping|other]
                              Firmen: [--legal-name <v>] [--tax-id <v>] [--tax-number <v>]
                                      [--commercial-register <v>] [--managing-director <v>] [--registered-office <v>] [--iban <v>] [--bic <v>]
                              Personen: [--first-name <v>] [--last-name <v>] [--birth-date <iso>] [--position <v>]
  openfibu contact update --id <id> [dieselben Flags wie add] [--expected-updated-at <updated_at>]
  openfibu contact update --id <id> --logo-path <datei.png|datei.jpg>
  --expected-updated-at übernimmt updated_at aus contact show unverändert. Hat ein anderer
  Vorgang den Kontakt inzwischen geändert, antwortet die API 409 stale_record mit dem aktuellen Wert.
  openfibu contact rm --id <id>

Stammdaten werden verschachtelt gesendet: --legal-name/--tax-id/--tax-number/... →
company_details{...}, --first-name/--last-name/... → person_details{...} (API-Vertrag §2).
${CONTACT_DETAILS_HELP}
Adressen (--street/...) ersetzen bei add UND update die Adressliste.
--addresses/--types/--roles akzeptieren vollständige JSON-Arrays, [] leert die Liste.
--role ist wiederholbar. Nicht mit der jeweiligen JSON-Array-Option kombinieren.`;

/** Contact-Body-Builder: flache CLI-Flags → verschachtelter API-Payload (P1-19). */
function buildContactBody(args) {
  const body = {};
  copyOpts(args, body, [
    ["entity-type", "entity_type"],
    ["display-name", "display_name"],
    ["abbreviation", "abbreviation"],
    ["email", "email"],
    ["phone", "phone"],
    ["website", "website"],
    ["notes", "notes"]
  ]);
  // Firmen-Stammdaten → company_details{...}
  const company = {};
  copyOpts(args, company, [
    ["legal-name", "legal_name"],
    ["tax-id", "tax_id"],
    ["tax-number", "tax_number"],
    ["commercial-register", "commercial_register"],
    ["managing-director", "managing_director"],
    ["registered-office", "registered_office"],
    ["iban", "iban"],
    ["bic", "bic"]
  ]);
  if (Object.keys(company).length > 0) body.company_details = company;
  // Personen-Stammdaten → person_details{...}
  const person = {};
  copyOpts(args, person, [
    ["first-name", "first_name"],
    ["last-name", "last_name"],
    ["birth-date", "birth_date"],
    ["position", "position"]
  ]);
  if (Object.keys(person).length > 0) body.person_details = person;
  // Adresse(n) — bei add UND update (P1-19)
  const street = flag(args, "street");
  const zip = flag(args, "zip");
  const city = flag(args, "city");
  if (street !== undefined || zip !== undefined || city !== undefined || flag(args, "country") !== undefined || flag(args, "address-kind") !== undefined) {
    body.addresses = [
      {
        kind: flag(args, "address-kind") ?? "billing",
        street: street ?? "",
        zip: zip ?? "",
        city: city ?? "",
        country: flag(args, "country") ?? "DE"
      }
    ];
  }
  const types = flagAll(args, "type");
  if (types.length) body.types = types;
  const roles = flagAll(args, "role");
  if (roles.length) body.roles = roles;
  for (const name of ["addresses", "types", "roles"]) {
    const value = flag(args, name);
    if (value === undefined) continue;
    if (body[name] !== undefined) throw new UsageError(`--${name} nicht mit einzelnen ${name}-Feldern kombinieren`);
    body[name] = jsonFlag(value, name);
  }
  return body;
}

export async function cmdContactShow(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "openfibu contact show needs --id <id>");
  const data = await request(url, { path: `/v1/contacts/${encodeURIComponent(id)}`, token: key });
  const c = data?.contact ?? data;
  if (ctx.json) return emit(ctx, "", data);
  console.log(
    [
      `Kontakt ${c.id ?? id}`,
      `  Name:   ${c.display_name ?? "—"} (${c.entity_type ?? "—"})`,
      `  E-Mail: ${c.email || "—"}`,
      `  Telefon:${c.phone || "—"}`,
      `  Web:    ${c.website || "—"}`
    ].join("\n")
  );
}

/** Contacts and products: every create carries a retry key. On an unclear
 * outcome the same command with --idempotency-key <key> returns the entry
 * created first instead of a duplicate. */
function retryKey(args) {
  const given = flag(args, "idempotency-key");
  if (given !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(given)) throw new UsageError("--idempotency-key braucht eine UUID.");
  return given ?? randomUUID();
}
async function retryableCreate(url, path, body, key) {
  try {
    return await request(url, { method: "POST", path, body, token: key });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 0 || error.status >= 500)) error.message += `\nAusgang unklar. Denselben Befehl mit --idempotency-key ${body.idempotency_key} wiederholen; ein schon angelegter Eintrag wird dann zurückgegeben, nicht doppelt angelegt.`;
    if (error instanceof ApiError && error.status === 409 && error.body?.error === "idempotency_key_used") error.message += `${typeof error.body.message === "string" ? `\n${error.body.message}` : ""}${typeof error.body.id === "string" ? `\nBetroffene ID: ${error.body.id}` : ""}\nNicht mit demselben Schlüssel wiederholen. Erst prüfen, ob die Neuanlage noch gewünscht ist, dann einen neuen --idempotency-key verwenden.`;
    throw error;
  }
}

export async function cmdContactAdd(args, ctx) {
  checkUnknownFlags("contact add", args);
  if (args["logo-path"] !== undefined) throw new UsageError('Das Logo separat nach dem Anlegen mit contact update --id <id> --logo-path <datei> hochladen. Der Kontakt wurde nicht angelegt.');
  const { url, key } = connect(args.instance);
  const entityType = need(args, "entity-type", "openfibu contact add needs --entity-type company|person");
  const displayName = need(args, "display-name", "openfibu contact add needs --display-name <v>");
  const body = buildContactBody(args);
  body.entity_type = entityType;
  body.display_name = displayName;
  body.idempotency_key = retryKey(args);
  const data = await retryableCreate(url, "/v1/contacts", body, key);
  const c = data?.contact ?? data;
  emit(ctx, `Kontakt angelegt „${c.display_name ?? displayName}" ${c.id ?? ""}`, data);
}

export async function cmdContactUpdate(args, ctx) {
  checkUnknownFlags("contact update", args);
  const id = need(args, "id", "openfibu contact update needs --id <id>");
  const body = buildContactBody(args);
  if (args["logo-path"] !== undefined) {
    if (Object.keys(body).length) throw new UsageError('--logo-path nicht mit weiteren Kontaktänderungen kombinieren. Logo und Stammdaten separat aktualisieren; es wurde nichts geschrieben.');
    const data = await uploadContactLogo(args, id);
    return emit(ctx, data?.logo_resized ? `✓ Firmenlogo auf höchstens 2048 Pixel verkleinert gespeichert ${id}. Übrige Firmendetails unverändert.` : `✓ Firmenlogo hochgeladen und bytegenau zurückgelesen ${id}. Übrige Firmendetails unverändert.`, data);
  }
  const { url, key } = connect(args.instance);
  if (Object.keys(body).length === 0) throw new UsageError("openfibu contact update needs at least one field to change");
  if (args["expected-updated-at"] !== undefined) {
    const expected = args["expected-updated-at"];
    if (typeof expected !== "string" || Number.isNaN(Date.parse(expected)) || !/^\d{4}-\d{2}-\d{2}T/.test(expected)) throw new UsageError("--expected-updated-at erwartet den ISO-Zeitstempel updated_at aus contact show");
    body.expected_updated_at = expected;
  }
  const data = await request(url, { method: "PUT", path: `/v1/contacts/${encodeURIComponent(id)}`, body, token: key });
  const c = data?.contact ?? data;
  emit(ctx, `✓ Kontakt aktualisiert ${c.id ?? id}`, data);
}

export async function cmdContactRm(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu contact rm needs --id <id>");
  const data = await removeWorkflowRecord(url, { path: `/v1/contacts/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ Kontakt gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- categories

export async function cmdCategories(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/categories", query: listQuery(args), token: key });
  const { rows, total } = asList(data, "categories");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Kategorien gefunden.");
  const flat = [];
  const walk = (nodes, depth) => {
    for (const n of nodes ?? []) {
      flat.push({ id: short(n.id), name: `${"  ".repeat(depth)}${n.name ?? ""}`, kind: n.kind ?? "" });
      if (Array.isArray(n.children)) walk(n.children, depth + 1);
    }
  };
  if (rows.some((r) => Array.isArray(r.children))) walk(rows, 0);
  else for (const r of rows) flat.push({ id: short(r.id), name: r.name ?? "", kind: r.kind ?? "" });
  console.log(table(flat, ["id", "name", "kind"]));
  console.log(`\n${rows.length}/${total} Kategorie(n) auf ${url}`);
}

export const CATEGORY_HELP = `openfibu category — list | add | rm

Usage:
  openfibu category list          (= categories)
  openfibu category add --name <v> [--parent-id <id>] [--kind private|business]
  openfibu category rm --id <id>`;

export async function cmdCategoryAdd(args, ctx) {
  checkUnknownFlags("category add", args);
  const { url, key } = connect(args.instance);
  const name = need(args, "name", "openfibu category add needs --name <v>");
  const body = { name };
  copyOpts(args, body, [
    ["parent-id", "parent_id"],
    ["kind", "kind"]
  ]);
  const data = await request(url, { method: "POST", path: "/v1/categories", body, token: key });
  const c = data?.category ?? data;
  emit(ctx, `Kategorie angelegt „${c.name ?? name}" ${c.id ?? ""}`, data);
}

export async function cmdCategoryRm(args, ctx) {
  checkUnknownFlags("category rm", args);
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu category rm needs --id <id>");
  const data = await removeWorkflowRecord(url, { path: `/v1/categories/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ Kategorie gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- articles

export async function cmdArticles(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/articles",
    query: { ...listQuery(args),
      active: flag(args, "active"),
      search: flag(args, "search"),
      page: flag(args, "page"),
      limit: flag(args, "limit")
    },
    token: key
  });
  const { rows, total } = asList(data, "articles");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Artikel gefunden.");
  console.log(
    table(
      rows.map((a) => ({
        id: short(a.id),
        name: a.name ?? "",
        price: eurCell(a, "net_price_eur", "net_price"),
        tax: a.tax_rate ?? "",
        unit: a.unit ?? ""
      })),
      ["id", "name", "price", "tax", "unit"]
    )
  );
  console.log(`\n${rows.length}/${total} Artikel auf ${url}`);
}

export const ARTICLE_ADD_HELP = `article add sendet immer einen Wiederholungsschlüssel (--idempotency-key <uuid>, sonst zufällig). Bei unklarem Ausgang denselben Befehl mit demselben Schlüssel wiederholen: Der zuerst angelegte Artikel kommt zurück (replayed:true), abweichende Angaben → 409 idempotency_conflict. Wurde der Artikel zu diesem Schlüssel inzwischen gelöscht oder archiviert, antwortet die API 409 idempotency_key_used mit id und message. Dann nicht mit demselben Schlüssel wiederholen. Erst mit article show --id <id> prüfen und nur bei weiterhin gewünschter Neuanlage einen neuen Schlüssel verwenden.`;

export const ARTICLE_HELP = `openfibu article — add | update | rm

Usage:
  openfibu article add --name <v> --net-price <eur> [--unit <v>] [--tax-rate <n>]
  openfibu article update --id <id> [--name <v> ...] [--expected-version <version>]
  openfibu article rm --id <id>

--expected-version übernimmt version aus article show unverändert (32 Hexzeichen, kein Zähler).
Weicht der gespeicherte Stand ab, antwortet die API 409 stale_record mit der aktuellen Version.

${ARTICLE_ADD_HELP}`;

const ARTICLE_FIELDS = [
  ["name", "name"],
  ["net-price", "net_price_eur"],
  ["unit", "unit"],
  ["tax-rate", "tax_rate"],
  ["description", "description"],
  ["active", "active"]
];

export async function cmdArticleAdd(args, ctx) {
  const { url, key } = connect(args.instance);
  const name = need(args, "name", "openfibu article add needs --name <v>");
  const netPrice = need(args, "net-price", "openfibu article add needs --net-price <eur> (z. B. 99.00)");
  const body = { name, net_price_eur: netPrice };
  copyOpts(args, body, ARTICLE_FIELDS.filter(([o]) => !["name", "net-price"].includes(o)));
  body.idempotency_key = retryKey(args);
  const data = await retryableCreate(url, "/v1/articles", body, key);
  const a = data?.article ?? data;
  emit(ctx, `Artikel angelegt „${a.name ?? name}" ${a.id ?? ""}`, data);
}

export async function cmdArticleUpdate(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu article update needs --id <id>");
  const body = {};
  copyOpts(args, body, ARTICLE_FIELDS);
  if (Object.keys(body).length === 0) throw new UsageError("openfibu article update needs at least one field to change");
  if (args["expected-version"] !== undefined) {
    if (typeof args["expected-version"] !== "string" || !/^[0-9a-f]{32}$/.test(args["expected-version"])) throw new UsageError("--expected-version erwartet version aus article show (32 kleine Hexzeichen)");
    body.expected_version = args["expected-version"];
  }
  const data = await request(url, { method: "PUT", path: `/v1/articles/${encodeURIComponent(id)}`, body, token: key });
  const a = data?.article ?? data;
  emit(ctx, `✓ Artikel aktualisiert ${a.id ?? id}`, data);
}

export async function cmdArticleRm(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu article rm needs --id <id>");
  const data = await removeWorkflowRecord(url, { path: `/v1/articles/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ Artikel gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- invoices & quotes

export async function cmdInvoices(args, ctx, docType) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: docType === "quote" ? "/v1/quotes" : "/v1/invoices",
    query: { ...listQuery(args),
      status: flag(args, "status"),
      type: docType === "quote" ? undefined : flag(args, "type"),
      overdue: flag(args, "overdue"),
      page: flag(args, "page"),
      limit: flag(args, "limit")
    },
    token: key
  });
  const { rows, total } = asList(data, "invoices");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log(docType === "quote" ? "Keine Angebote gefunden." : "Keine Rechnungen gefunden.");
  console.log(
    table(
      rows.map((inv) => ({
        id: short(inv.id),
        number: inv.number ?? "",
        buyer: inv.buyer_name ?? inv.buyer_snapshot?.name ?? inv.buyer_snapshot?.display_name ?? "",
        gross: eurCell(inv, "gross_total_eur", "gross_total"),
        status: inv.status ?? "",
        ...invoiceTracking(inv)
      })),
      ["id", "number", "buyer", "gross", "status", ...new Set(rows.flatMap((inv) => Object.keys(invoiceTracking(inv))))]
    )
  );
  console.log(`\n${rows.length}/${total} ${docType === "quote" ? "Angebot(e)" : "Rechnung(en)"} auf ${url}`);
}

export const INVOICE_HELP = `openfibu invoice — show | add | update | finalize | rm | send | payment | pdf | xml

Usage:
  openfibu invoice show --id <id>
  openfibu invoice add --contact-id <id> --item "Text | Menge | Nettopreis | Steuer" ...
                              [--issue-date <iso>] [--due-date <iso>] [--notes <v>]
                              [--items '[{"description":...,"quantity":1,"net_price_eur":"10.00","tax_rate":19}]']
  openfibu invoice update --id <id> [--notes <v>] [--due-date <iso>]
  openfibu invoice update --id <id> --status cancelled [--cancel-reason <grund>]
      storniert eine ausgestellte Rechnung; der Grund steht im Storno, sonst Standardtext
  openfibu invoice preview --contact-id <id> --item ... --out ./vorschau.pdf
  openfibu invoice preview --draft-id <id> --out ./vorschau.pdf   (Entwurfs-PDF, schreibt nichts)
  openfibu invoice finalize --id <id>   (draft → final, friert Nummer/Snapshots ein)
  openfibu invoice rm --id <id>
  openfibu invoice send --id <id> [--to <email>] [--cc <email>]... [--bcc <email>]...
  openfibu invoice payment add --id <invoiceId> --amount <eur>
      [--booking-id <id>] [--bank-account-id <id>] [--paid-at YYYY-MM-DD]
  openfibu invoice correction add <id> --issue-date YYYY-MM-DD
      --legal-ground agreed_repayment --reason <grund> --document-id <uuid>
      --vat-pending-account-id <uuid> [--idempotency-key <uuid>]
  openfibu invoice correction show <id>   (Storno mit send_attempts und delivery_status)
  openfibu invoice correction send <id> --confirm-send --idempotency-key <uuid>
      [--to <email>] [--cc <email>]... [--bcc <email>]...
      versendet den archivierten Stornobeleg (PDF, bei XRechnung zusätzlich XML)
  openfibu invoice refunds <id>
  openfibu invoice refund add <id> --source-payment-id <uuid>
      --kind consideration|overpayment --amount <eur> --refunded-at YYYY-MM-DD
      --bank-account-id <uuid> --document-id <uuid> --reference <bankreferenz>
      --reason <grund> --idempotency-key <uuid> [--booking-id <uuid>]
      --correction-id <uuid> nur und zwingend bei consideration
  Korrektur und Geldrückzahlung sind getrennt, keine automatische Rückzahlung.
  Nur belegte vollständige Rückzahlungsvereinbarung, EUR, deutsches 7%/19%-Geschäft.
  Keine freie Steuerperiode, Teilgutschrift, Aufrechnung oder erfundene Annahme.
  openfibu invoice pdf <id> --out <file>
  openfibu invoice xml <id> --out <file>   (XRechnung oder ZUGFeRD-CII laut Originalformat)

${WORKFLOW_REMOVAL_HELP}

${INVOICE_REQUIRED_FIELDS_HELP}

${MONTHLY_SERVICE_HELP}

${INVOICE_PDF_HELP}

${TAX_SUPPLEMENT_HELP}`;

/** --item "Text | Menge | Nettopreis | Steuer" (repeatable) + --items JSON → invoice items. */
export function invoiceItems(args, required, update = false) {
  const items = [];
  const rawJson = flag(args, "items");
  if (rawJson !== undefined) {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new UsageError("--items must be valid JSON");
    }
    if (!Array.isArray(parsed)) throw new UsageError("--items must be a JSON array");
    items.push(...parsed.map((item) => draftItemInput(item, update)));
  }
  for (const spec of flagAll(args, "item")) {
    const parts = spec.split("|").map((p) => p.trim());
    if (parts.length > 8) throw new UsageError("--item erwartet höchstens acht Felder; Text mit | als --items JSON angeben");
    const [description, qty, net, tax, unit, start, end, exemption] = parts;
    if (!description) throw new UsageError(`--item needs at least a text (got "${spec}")`);
    const item = { description };
    if (qty) item.quantity = qty;
    if (net) item.net_price_eur = net;
    if (tax) item.tax_rate = tax;
    if (unit) item.unit = unit;
    if (start) item.service_period_start = start;
    if (end) item.service_period_end = end;
    if (exemption) item.tax_exemption_reason = exemption;
    items.push(item);
  }
  if (required && items.length === 0) {
    throw new UsageError("openfibu invoice add needs at least one --item (or --items JSON)");
  }
  return items;
}

export async function cmdInvoiceShow(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "openfibu invoice show needs --id <id>");
  const data = await request(url, { path: `/v1/invoices/${encodeURIComponent(id)}`, token: key });
  const inv = data?.invoice ?? data;
  if (ctx.json) return emit(ctx, "", data);
  const lines = [
    `Rechnung ${inv.number ?? inv.id ?? id} (${inv.status ?? "—"})`,
    `  Kunde:  ${inv.buyer_name ?? inv.buyer_snapshot?.display_name ?? inv.buyer_snapshot?.name ?? "—"}`,
    `  Datum:  ${inv.issue_date ?? "—"} → fällig ${inv.due_date ?? "—"}`,
    `  Netto:  ${eurCell(inv, "net_total_eur", "net_total")}`,
    `  Steuer: ${eurCell(inv, "tax_total_eur", "tax_total")}`,
    `  Brutto: ${eurCell(inv, "gross_total_eur", "gross_total")}`
  ];
  lines.push(...draftDetails(inv));
  for (const [label, value] of Object.entries(invoiceTracking(inv))) lines.push(`  ${label}: ${value}`);
  if (Array.isArray(inv.items) && inv.items.length) {
    lines.push(`  Positionen (${inv.items.length}):`);
    for (const it of inv.items)
      lines.push(`    ${it.position ?? ""}. ${it.description ?? ""} × ${it.quantity ?? "?"} ${it.unit ?? ""} à ${eurCell(it, "net_price_eur", "net_price")} | ${it.service_period_start ?? "?"} bis ${it.service_period_end ?? "?"}${it.tax_exemption_reason ? ` | ${it.tax_exemption_reason}` : ""}`, bookingTaxLines(it, "      ", true));
  }
  if (Array.isArray(inv.payments) && inv.payments.length) {
    lines.push(`  Zahlungen (${inv.payments.length}):`);
    for (const p of inv.payments) lines.push(`    - ${p.paid_at ?? ""} ${eurCell(p)}`);
  }
  console.log(lines.join("\n"));
  printWarnings(inv.warning_issues);
}

export async function cmdInvoiceAdd(args, ctx, docType = "invoice") {
  checkUnknownFlags(docType === "quote" ? "quote add" : "invoice add", args);
  const { url, key } = connect(args.instance);
  const contactId = need(args, "contact-id", `openfibu ${docType === "quote" ? "quote" : "invoice"} add needs --contact-id <id>`);
  const items = invoiceItems(args, true);
  const body = { contact_id: contactId, items };
  if (docType === "quote") body.document_type = "quote";
  copyOpts(args, body, [
    ["issue-date", "issue_date"],
    ["due-date", "due_date"],
    ["valid-until", "valid_until"],
    ["delivery-date", "delivery_date"], ["buyer-reference", "buyer_reference"],
    ["notes", "notes"]
  ]);
  for (const name of ["seller-snapshot", "buyer-snapshot"]) if (args[name] !== undefined) body[name.replaceAll("-", "_")] = jsonFlag(args[name], name, "object");
  if (docType === "quote" && args["document-settings"] !== undefined) body.document_settings = jsonFlag(args["document-settings"], "document-settings", "object");
  if (docType === "invoice") draftFields(args, body, true);
  // Quotes share the draft retry identity: given or random key, same key on an unclear outcome.
  if (docType === "quote") body.idempotency_key = retryKey(args);
  const data = docType === "quote"
    ? await retryableCreate(url, "/v1/quotes", body, key)
    : await request(url, { method: "POST", path: "/v1/invoices", body, token: key });
  const inv = data?.invoice ?? data;
  emit(ctx, `${docType === "quote" ? "Angebot" : "Rechnung"} angelegt ${inv.number ?? inv.id ?? ""}`, data);
}

export async function cmdInvoiceUpdate(args, ctx, docType = "invoice") {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu invoice update needs --id <id>");
  const body = {};
  copyOpts(args, body, [
    ["notes", "notes"],
    ["due-date", "due_date"],
    ["issue-date", "issue_date"], ["valid-until", "valid_until"],
    ["contact-id", "contact_id"], ["delivery-date", "delivery_date"],
    ["buyer-reference", "buyer_reference"], ["status", "status"], ["cancel-reason", "cancel_reason"]
  ]);
  if (body.cancel_reason !== undefined && body.status !== "cancelled") throw new UsageError("--cancel-reason nur zusammen mit --status cancelled bei einer ausgestellten Rechnung");
  if (args.item !== undefined || args.items !== undefined) body.items = invoiceItems(args, false, docType === "invoice");
  for (const name of ["seller-snapshot", "buyer-snapshot"]) if (args[name] !== undefined) body[name.replaceAll("-", "_")] = jsonFlag(args[name], name, "object");
  if (docType === "quote" && args["document-settings"] !== undefined) body.document_settings = jsonFlag(args["document-settings"], "document-settings", "object");
  if (docType === "invoice") draftFields(args, body);
  // Like invoice drafts: every content edit of a quote draft names its draft_version.
  if (docType === "quote" && (args["expected-version"] !== undefined || Object.keys(body).some((k) => k !== "status" && k !== "cancel_reason"))) body.expected_version = invoiceVersion(args["expected-version"]);
  if (Object.keys(body).filter((field) => !["expected_version", "cancel_reason"].includes(field)).length === 0) throw new UsageError("openfibu invoice update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/${docType === "quote" ? "quotes" : "invoices"}/${encodeURIComponent(id)}`, body, token: key });
  const inv = data?.invoice ?? data;
  emit(ctx, `✓ Rechnung aktualisiert ${inv.number ?? inv.id ?? id}`, data);
}

export async function cmdInvoiceFinalize(args, ctx) {
  checkUnknownFlags("invoice finalize", args);
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "openfibu invoice finalize needs --id <id>");
  const monthly = monthlyFinalizeBody(args);
  const base = invoiceFinalizeBody(args);
  const body = monthly ? { ...base, monthly_services: monthly } : base;
  let data;
  try {
    data = await request(url, { method: "POST", path: `/v1/invoices/${encodeURIComponent(id)}/finalize`, ...(body === undefined ? {} : { body }), token: key });
  } catch (error) {
    if ((monthly || body?.pending_tax || body?.force || body?.format === 'zugferd') && error instanceof ApiError && (error.status === 0 || error.status >= 500)) {
      error.message += `\nFinalisierungsausgang unklar. Auf derselben Instanz invoice show ${id} --json${monthly ? ` und invoice service-ledger ${id} --json` : ''} zurücklesen. Alle Schlüssel und den ganzen Payload beibehalten, nicht blind wiederholen.`;
    }
    throw error;
  }
  const inv = data?.invoice ?? data;
  const tracking = Object.entries(invoiceTracking(inv)).map(([label, value]) => `  ${label}: ${value}`);
  emit(ctx, [`Rechnung finalisiert ${inv.number ?? inv.id ?? id}${body?.pending_tax || inv.pending_tax ? ', formal unvollständig. Keine Vorsteuerzusage.' : ''}`, ...tracking].join('\n'), data);
}

export async function cmdInvoiceRm(args, ctx, docType = "invoice") {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", `openfibu ${docType === "quote" ? "quote" : "invoice"} rm needs --id <id>`);
  const noun = docType === "quote" ? "Angebot" : "Rechnung";

  const data = await removeWorkflowRecord(url, { path: `/v1/${docType === "quote" ? "quotes" : "invoices"}/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ ${noun} gelöscht ${id}`, data);
}

export async function cmdInvoiceSend(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu invoice send needs --id <id>");
  const body = invoiceSendBody(args);
  let data;
  try {
    data = await request(url, { method: "POST", path: `/v1/invoices/${encodeURIComponent(id)}/send`, body, token: key });
  } catch (error) {
    if ((body.idempotency_key || body.force || body.format === 'zugferd') && error instanceof ApiError) error.message += '\nVersandausgang ggf. unklar. Schlüssel und Payload beibehalten; auf derselben Instanz mit invoice show <invoice-id> --json zurücklesen. Nicht automatisch wiederholen oder einen neuen Schlüssel wählen.';
    throw error;
  }
  emit(ctx, data?.delivery_status !== undefined || body.idempotency_key || body.force ? `Originalversand ${id}: ${invoiceDeliveryLabel(data?.delivery_status)}` : `✓ Rechnung versendet ${id}`, data);
}

export async function cmdInvoiceCorrectionSend(args, ctx) {
  checkUnknownFlags("invoice correction send", args);
  const id = positionalId(args, "openfibu invoice correction send needs <invoice-id>");
  const body = invoiceCorrectionSendBody({ ...args, id });
  const { url, key } = connect(args.instance);
  let data;
  try {
    data = await request(url, { method: "POST", path: `/v1/invoices/${encodeURIComponent(id)}/correction/send`, body, token: key });
  } catch (error) {
    if (error instanceof ApiError) error.message += '\nVersandausgang ggf. unklar. Schlüssel und Payload beibehalten; mit invoice correction show <invoice-id> --json zurücklesen. Nicht automatisch wiederholen oder einen neuen Schlüssel wählen.';
    throw error;
  }
  emit(ctx, `Stornoversand ${id}: ${invoiceDeliveryLabel(data?.delivery_status)}`, data);
}

export async function cmdInvoicePaymentAdd(args, ctx) {
  checkUnknownFlags("invoice payment add", args);
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "openfibu invoice payment add needs --id <invoiceId>");
  const monthly = monthlyPaymentBody(args);
  const amount = monthly ? flag(args, "amount") : need(args, "amount", "openfibu invoice payment add needs --amount <eur> (z. B. 19.99)");
  if (amount !== undefined) positiveEuroFlag(amount, 'amount', 128);
  if (args['paid-at'] !== undefined) dateFlag(args['paid-at'], 'paid-at');
  const body = monthly ?? { amount_eur: amount };
  copyOpts(args, body, [
    ["booking-id", "booking_id"],
    ["bank-account-id", "bank_account_id"],
    ["paid-at", "paid_at"]
  ]);
  const data = await request(url, {
    method: "POST",
    path: `/v1/invoices/${encodeURIComponent(id)}/payments`,
    body,
    token: key
  });
  emit(ctx, `✓ Zahlung gebucht ${eurCell({ amount_eur: amount })} auf Rechnung ${id}${monthly ? "; belegte Monatsallokationen. Mit invoice service-ledger zurücklesen." : ""}`, data);
}

export async function cmdInvoiceFile(args, ctx, kind) {
  checkUnknownFlags(`invoice ${kind}`, args);
  const { url, key } = connect(args.instance);
  const id = positionalId(args, `openfibu invoice ${kind} needs <id> --out <file>`);
  const out = need(args, "out", `openfibu invoice ${kind} needs --out <file>`);
  const invoicePath = `/v1/invoices/${encodeURIComponent(id)}`;
  let endpoint = "pdf";
  let label = "PDF";
  if (kind === "xml") {
    const data = await request(url, { path: invoicePath, token: key });
    const invoice = data?.invoice ?? data;
    // Legacy invoices without an explicit format retain their XRechnung path.
    // Never ask the API to convert an issued PDF or an unknown original format.
    if (!invoice || ![undefined, "xrechnung", "zugferd"].includes(invoice.invoice_format)) {
      throw new ApiError("invoice_format_not_supported", 400, { error: "invoice_format_not_supported" });
    }
    endpoint = invoice.invoice_format === "zugferd" ? "zugferd-xml" : "xrechnung";
    label = invoice.invoice_format === "zugferd" ? "ZUGFeRD-XML" : "XRechnung";
  }
  const result = await download(url, {
    path: `${invoicePath}/${endpoint}`,
    token: key,
    out
  });
  emit(ctx, `✓ ${label} gespeichert: ${out} (${result.bytes} Bytes)`, { instance: url, ...result });
}

export const QUOTE_HELP = `openfibu quote — add | update | preview | convert | rm

Usage:
  openfibu quote add --contact-id <id> --item "Text | Menge | Nettopreis | Steuer" ...
                            [--valid-until <iso>] [--notes <v>]
                            [--document-settings '{"subject":"…","discount":{"kind":"percent","value":"5"}}']
                            [--idempotency-key <uuid>]
  openfibu quote update --id <id> --expected-version <draft_version> [dieselben Felder]
  openfibu quote preview --draft-id <id> --out ./angebot.pdf   (Angebots-PDF, schreibt nichts)
  openfibu quote convert --id <id>   (Angebot → Rechnungsentwurf im Format ZUGFeRD)
  openfibu quote rm --id <id>

Positionstitel und Positionsrabatt über --items JSON (items[].name, items[].discount).
document_settings nimmt bei Angeboten nur subject, header_text, footer_text und discount an.
**Text** in header_text, footer_text und --notes steht im PDF fett und rot.
quote add sendet immer einen Wiederholungsschlüssel (--idempotency-key, sonst zufällig). Bei unklarem Ausgang denselben Befehl mit demselben Schlüssel wiederholen: derselbe Entwurf kommt zurück; anderer Inhalt → 409 idempotency_conflict.
quote update mit Inhalt braucht --expected-version (draft_version aus invoice show --id <id>). Abweichung → 409 draft_version_conflict. Statuswechsel (--status) ohne Version.`;

// ------------------------------------------------------------------- reminders

export const REMINDERS_HELP = `openfibu reminders — Mahnwesen

Usage: openfibu reminders [--due-within-days <n>]
  ?due_within_days liefert die Fälligkeitsvorschau, ohne Option die Mahnungen.
  reminder add ist ein Alias für reminder mark und verlangt wie dieses --date.`;

export async function cmdReminders(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/reminders",
    query: { ...listQuery(args), due_within_days: flag(args, "due-within-days") },
    token: key
  });
  const { rows, total } = asList(data, "reminders");
  if (ctx.json) return emit(ctx, "", data);
  if (flag(args, "due-within-days") !== undefined) {
    if (rows.length === 0) return console.log("Keine fälligen Rechnungen gefunden.");
    console.log(table(rows.map(r => ({
      Rechnung: r.number ?? short(r.invoice_id),
      Fällig: r.due_date ?? "",
      Offen: r.remaining_eur ?? "",
      Mahnstufe: r.suggested_level ?? "gesperrt",
      Hinweis: r.delivery_notice ?? "",
    })), ["Rechnung", "Fällig", "Offen", "Mahnstufe", "Hinweis"]));
    console.log(`\n${rows.length}/${total} Fällige Rechnung(en) auf ${url}`);
    return;
  }
  if (rows.length === 0) return console.log("Keine Mahnungen gefunden.");
  console.log(
    table(
      rows.map((r) => ({
        id: short(r.id),
        invoice: r.invoice_number ?? short(r.invoice_id),
        level: r.level ?? "",
        sent: r.sent_at ?? "",
        notes: (r.notes ?? "").slice(0, 30)
      })),
      ["id", "invoice", "level", "sent", "notes"]
    )
  );
  console.log(`\n${rows.length}/${total} Mahnung(en) auf ${url}`);
}

// ------------------------------------------------------------------- assets

export async function cmdAssets(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/assets",
    query: { ...listQuery(args), method: flag(args, "method"), parent_id: flag(args, "parent-id"), page: flag(args, "page"), limit: flag(args, "limit") },
    token: key
  });
  const { rows, total } = asList(data, "assets");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Anlagen gefunden.");
  console.log(
    table(
      rows.map((a) => ({
        id: short(a.id),
        inv: a.inventory_number ?? "",
        name: a.name ?? "",
        cost: eurCell(a, "cost_eur", "cost"),
        method: a.method ?? ""
      })),
      ["id", "inv", "name", "cost", "method"]
    )
  );
  console.log(`\n${rows.length}/${total} Anlage(n) auf ${url}`);
}

export const ASSET_HELP = `openfibu asset — add | update | rm | schedule

Usage:
  openfibu asset add --name <v> --acquired-at <iso> --cost <eur>
                            --method linear|declining|gwg --movable-asset true|false
                            --fixed-asset-coa-id <id> --depreciation-coa-id <id>
                            --booking-id <uuid> [--extra-booking-ids <uuid>,<uuid>]
                            [--category-id <id>] [--useful-life <years>] [--notes <v>]
      Der Kauf steht festgeschrieben auf einem Anlagenkonto: 500 (Büro, Geräte),
      470 (degressiv) oder 670 (gwg, bis 800 EUR netto). Auch ohne ausgewiesene
      Umsatzsteuer, zum Beispiel bei Differenzbesteuerung. Nebenkosten wie
      Versand (§ 255 Abs. 1 HGB) auf dasselbe Konto buchen und mit
      --extra-booking-ids dazunehmen. --cost ist die Summe aller Buchungen, netto
      plus nicht abziehbare Umsatzsteuer. asset_acquisition_mismatch nennt beide
      Beträge und den Unterschied. Der letzte Monat des Geschäftsjahres muss offen sein.
  Kategorien: openfibu asset-categories
  openfibu asset depreciate --id <id> --year <yyyy>
  openfibu asset dispose <id> --disposed-at YYYY-MM-DD
      --kind scrapping|invoiced-sale --reason <grund> --document-id <uuid>
      --residual-coa-id <uuid>
      [--sale-invoice-id <uuid> --sale-revenue-booking-id <uuid>]
  Beide Verkaufsverknüpfungen sind nur bei invoiced-sale erforderlich und erlaubt.
  Ein Abgangsjahr genügt nicht. Kein Verkaufserlös, keine Steuer oder Bankbewegung
  wird erneut angelegt. Sonderfälle wie Privatentnahme und freie Barverkäufe
  sind nicht unterstützt und werden als Fehler abgelehnt.
  openfibu asset update --id <id> [--name <v> ...]
  openfibu asset rm --id <id>
  openfibu asset schedule --id <id>   (AfA-Plan live gerechnet)`;

const ASSET_FIELDS = [
  ["name", "name"],
  ["category-id", "category_id"],
  ["acquired-at", "acquired_at"],
  ["cost", "cost_eur"],
  ["method", "method"],
  ["useful-life", "useful_life_years"],
  ["parent-id", "parent_id"], ["booking-id", "booking_id"], ["declining-rate", "declining_rate_pct"],
  ["notes", "notes"]
];

export async function cmdAssetAdd(args, ctx) {
  checkUnknownFlags("asset add", args);
  const { url, key } = connect(args.instance);
  const categoryId = flag(args, "category-id") ?? flag(args, "category");
  const body = {
    name: need(args, "name", "openfibu asset add needs --name <v>"),
    category_id: categoryId,
    acquired_at: need(args, "acquired-at", "openfibu asset add needs --acquired-at <iso>"),
    cost_eur: need(args, "cost", "openfibu asset add needs --cost <eur> (z. B. 1299.00)"),
    method: need(args, "method", "openfibu asset add needs --method linear|declining|gwg")
  };
  copyOpts(args, body, [...ASSET_FIELDS, ["movable-asset", "movable_asset"], ["independently-usable", "independently_usable"], ["fixed-asset-coa-id", "fixed_asset_coa_id"], ["depreciation-coa-id", "depreciation_coa_id"]]);
  const extras = flag(args, "extra-booking-ids");
  if (extras !== undefined) body.extra_booking_ids = String(extras).split(",").map((id) => id.trim()).filter(Boolean);
  const data = await request(url, { method: "POST", path: "/v1/assets", body, token: key });
  const a = data?.asset ?? data;
  emit(ctx, `Anlage angelegt ${a.inventory_number ?? a.id ?? ""} („${a.name ?? body.name}")`, data);
}

export async function cmdAssetUpdate(args, ctx) {
  checkUnknownFlags("asset update", args);
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu asset update needs --id <id>");
  const body = {};
  copyOpts(args, body, [...ASSET_FIELDS, ["category", "category_id"]]);
  if (Object.keys(body).length === 0) throw new UsageError("openfibu asset update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/assets/${encodeURIComponent(id)}`, body, token: key });
  const a = data?.asset ?? data;
  emit(ctx, `✓ Anlage aktualisiert ${a.id ?? id}`, data);
}

export async function cmdAssetRm(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "openfibu asset rm needs --id <id>");
  const data = await removeWorkflowRecord(url, { path: `/v1/assets/${encodeURIComponent(id)}`, id, token: key });
  emit(ctx, `✓ Anlage gelöscht ${id}`, data);
}

export async function cmdAssetSchedule(args, ctx) {
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "openfibu asset schedule needs --id <id>");
  const data = await request(url, { path: `/v1/assets/${encodeURIComponent(id)}/schedule`, token: key });
  const a = data?.asset ?? data;
  const schedule = a.schedule ?? [];
  if (ctx.json) return emit(ctx, "", data);
  if (!Array.isArray(schedule) || schedule.length === 0) return console.log(`Kein AfA-Plan für Anlage ${id}.`);
  console.log(`AfA-Plan ${a.inventory_number ?? id} („${a.name ?? ""}", ${a.method ?? ""}):`);
  console.log(
    table(
      schedule.map((s) => ({
        year: s.year ?? "",
        start: eurCell(s, "book_value_start_eur", "book_value_start"),
        dep: eurCell(s, "amount_eur", "amount"),
        end: eurCell(s, "book_value_end_eur", "book_value_end")
      })),
      ["year", "start", "dep", "end"]
    )
  );
}

// ------------------------------------------------------------------- dashboard / euer / open-items

export async function cmdDashboard(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/dashboard",
    query: { year: flag(args, "year"), account_id: flag(args, "account-id", "accountId"), basis: flag(args, "basis"), ...(args["include-drafts"] === undefined ? {} : { include_drafts: args["include-drafts"] === true ? "true" : "false" }) },
    token: key
  });
  if (ctx.json) return emit(ctx, "", data);
  const d = data?.dashboard ?? data ?? {};
  const lines = [`Dashboard ${flag(args, "year") ?? d.year ?? ""}`.trim()];
  const t = d.totals ?? {};
  if (t && typeof t === "object") {
    for (const [k, v] of Object.entries(t)) {
      if (v !== null && typeof v !== "object") lines.push(`  ${k}: ${v}`);
    }
  }
  const monthly = Array.isArray(d.monthly) ? d.monthly : [];
  if (monthly.length) {
    lines.push(
      table(
        monthly.map((m) => ({
          monat: m.label ?? m.year_month ?? m.month ?? "",
          einnahmen: m.income_eur ?? m.revenue_eur ?? "",
          ausgaben: m.expense_eur ?? m.expenses_eur ?? "",
        })),
        ["monat", "einnahmen", "ausgaben"],
      ),
    );
  }
  for (const [k, v] of Object.entries(d ?? {})) {
    if (v !== null && typeof v !== "object") lines.push(`  ${k}: ${v}`);
  }
  console.log(lines.join("\n"));
}

export async function cmdEuer(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/euer", query: { year: flag(args, "year") }, token: key });
  if (ctx.json) return emit(ctx, "", data);
  const e = data?.euer ?? data ?? {};
  const groups = [
    ["Betriebseinnahmen", e.einnahmen, e.totals?.einnahmen_eur],
    ["Betriebsausgaben", e.ausgaben, e.totals?.ausgaben_eur],
    ["Sonstige", e.sonstige, undefined],
  ];
  const hasGroups = groups.some(([, rows]) => Array.isArray(rows));
  if (hasGroups) {
    const out = [`EÜR ${e.year ?? flag(args, "year") ?? ""}`.trim()];
    if (e.totals?.ergebnis_eur !== undefined) out.push(`Ergebnis: ${e.totals.ergebnis_eur} €`);
    for (const [label, rows, total] of groups) {
      const safe = Array.isArray(rows) ? rows : [];
      out.push(`\n${label}${total !== undefined ? ` (${total} €)` : ""}:`);
      out.push(
        table(
          safe.map((l) => ({
            konto: l.account ?? "",
            name: l.name ?? "",
            betrag: eurCell(l, "amount_eur", "amount"),
          })),
          ["konto", "name", "betrag"],
        ),
      );
    }
    if (e.form) {
      out.push(`\n${e.form.source.title}:`);
      out.push(table(e.form.lines.map((l) => ({ zeile: String(l.line), bezeichnung: l.title, betrag: eurCell(l, "amount_eur", "amount") })), ["zeile", "bezeichnung", "betrag"]));
      for (const l of e.form.open) out.push(`Keine Zeile: ${l.account} ${l.name}, ${eurCell(l, "amount_eur", "amount")}`);
      out.push(...e.form.notes);
    }
    for (const note of e.ten_day_rule ?? []) out.push(`${note.date}, ${eurCell(note, "amount_eur", "amount")}: ${note.message}`);
    console.log(out.join("\n"));
    return;
  }
  const blocks = Array.isArray(data) ? data : (data?.blocks ?? []);
  if (Array.isArray(blocks) && blocks.length && typeof blocks[0] === "object") {
    console.log(
      table(
        blocks.map((b) => ({ block: b.name ?? b.block ?? b.title ?? "", total: eurCell(b, "total_eur", "total") })),
        ["block", "total"]
      )
    );
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
}

// Reason first, then the next step the API names in next_action.
function openItemHint(o) {
  const reason =
    o.reminder_blocked_reason === "invoice_not_sent" ? "nie versendet"
    : o.reminder_blocked_reason === "pending_tax_completion_required" ? "Steuerergänzung offen"
    : "";
  const action =
    o.next_action === "send_invoice" ? "Rechnung senden (invoice send)"
    : o.next_action === "remind" ? "mahnen (reminder send)"
    : "";
  return [reason, action].filter(Boolean).join(" → ");
}

export async function cmdOpenItems(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/open-items", query: listQuery(args), token: key });
  const { rows, total } = asList(data, "open_items", "openItems", "invoices");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine offenen Posten.");
  console.log(
    table(
      rows.map((o) => ({
        id: short(o.id ?? o.invoice_id),
        number: o.number ?? o.invoice_number ?? "",
        buyer: o.buyer_name ?? "",
        due: o.due_date ?? "",
        rest: eurCell(o, "remaining_eur", "remaining"),
        hint: openItemHint(o)
      })),
      ["id", "number", "buyer", "due", "rest", "hint"]
    )
  );
  console.log(`\n${rows.length}/${total} offene Posten auf ${url}`);
}

// ------------------------------------------------------------------- import / export

export const EXPORT_HELP = `openfibu export — GoBD-Z3-Datenexport (Download)

Usage:
  openfibu export z3 --out <file>       (vollständiges JSON-Bundle)`;

// ------------------------------------------------------------------- tokens

export const TOKENS_HELP = `openfibu tokens | token create | token revoke (alte Namen tokens ls|create|revoke bleiben gültig)

Usage:
  openfibu tokens
  openfibu token create --name <label> [--scopes '["read","write"]'] [--expires-in-days <1-90> | --no-expiry]
  openfibu token revoke --id <id>

tokens zeigt eigene Tokens, ein Inhaber-Token mit admin alle Tokens des Mandanten.
token create geht in der Web-Session unter /settings/tokens oder per CLI mit dem Token eines Inhabers, der write und admin hat.
Der neue Token (va_ plus 48 Hexzeichen) erscheint genau einmal auf stdout, mit --json im Feld token. Direkt in eine private Datei (0600) umleiten.
Schutzregeln der API: --scopes nur aus den Scopes des aufrufenden Tokens (sonst 403 token_scope_exceeded).
Der neue Token läuft nicht später ab als der aufrufende, und ein befristeter Token legt keinen unbefristeten an (sonst 403 token_expiry_exceeded).
Ohne --expires-in-days gelten 30 Tage. Läuft der eigene Token früher ab, --expires-in-days innerhalb der Restlaufzeit angeben; der neue Token endet dann spätestens mit dem aufrufenden (Ablauf steht in der Ausgabe).`;

const TOKEN_SCOPES = ["read", "write", "admin"];

export async function cmdTokensCreate(args, ctx) {
  const name = need(args, "name", "token create benötigt --name <label>");
  const body = { name };
  if (args.scopes !== undefined) {
    body.scopes = jsonFlag(args.scopes, "scopes");
    if (!body.scopes.length || body.scopes.some((s) => !TOKEN_SCOPES.includes(s)) || new Set(body.scopes).size !== body.scopes.length) throw new UsageError('--scopes erwartet ein JSON-Array ohne Doppelungen aus read, write und admin, z. B. \'["read","write"]\'');
  }
  if (args["no-expiry"] === true && args["expires-in-days"] !== undefined) throw new UsageError("--no-expiry und --expires-in-days dürfen nicht kombiniert werden");
  if (args["no-expiry"] === true) body.expiresInDays = null;
  else if (args["expires-in-days"] !== undefined) {
    body.expiresInDays = integerFlag(args["expires-in-days"], "expires-in-days");
    if (body.expiresInDays < 1 || body.expiresInDays > 90) throw new UsageError("--expires-in-days erwartet 1 bis 90 Tage; unbegrenzt ausdrücklich mit --no-expiry wählen");
  }
  const { url, key } = connect(args.instance);
  let data;
  try {
    data = await request(url, { method: "POST", path: "/v1/tokens", body, token: key });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 0 || error.status >= 500 || error.body?.error === "invalid_response")) error.message += `\nAusgang unklar. Mit openfibu tokens prüfen, ob ein Token „${name}" angelegt wurde. Der Klartext lässt sich nicht erneut abrufen: einen angelegten Token mit token revoke --id <id> widerrufen und neu anlegen.`;
    throw error;
  }
  if (ctx.json) return emit(ctx, "", data);
  const token = typeof data?.token === "string" ? data.token : "";
  const scopes = Array.isArray(data?.scopes) ? data.scopes.join(", ") : "?";
  const expiry = data?.expiresAt === null ? "unbefristet" : data?.expiresAt ? `gültig bis ${data.expiresAt}` : "Ablauf unbekannt";
  console.log(`✓ Token „${name}" angelegt (ID ${data?.id ?? "?"}, Präfix ${data?.prefix ?? "?"}, Scopes ${scopes}, ${expiry}).`);
  if (token) console.log(`\nToken, wird nur dieses eine Mal angezeigt:\n\n  ${token}\n\nJetzt in einer privaten Datei (0600) oder einem Passwortmanager speichern. Nicht in Tickets, Logs oder die Shell-Historie kopieren.`);
  else console.log("Die API hat keinen Token-Klartext geliefert. Mit tokens prüfen und einen angelegten Token gegebenenfalls widerrufen.");
}

export async function cmdTokensLs(args, ctx) {
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/tokens", token: key });
  const { rows, total } = asList(data, "tokens");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine API-Tokens.");
  console.log(
    table(
      rows.map((t) => ({
        id: t.id ?? "",
        name: t.name ?? "",
        prefix: t.prefix ?? "",
        owner: t.ownerEmail ?? t.owner_email ?? "",
        scopes: Array.isArray(t.scopes) ? t.scopes.join(",") : "",
        last: t.lastUsedAt ?? t.last_used_at ?? "",
        expiry: t.expiresAt === null ? "Unbegrenzt" : t.expiresAt ?? "Unbekannt",
        revoked: t.revokedAt ?? ""
      })),
      ["id", "name", "prefix", "owner", "scopes", "last", "expiry", "revoked"]
    )
  );
  console.log(`\n${rows.length}/${total} Token(s) auf ${url}`);
}

export async function cmdTokensRevoke(args, ctx) {
  const id = positionalId(args, "token revoke benötigt --id <id>");
  const { url, key } = connect(args.instance);
  const data = await request(url, { method: "DELETE", path: `/v1/tokens/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Token widerrufen ${id}`, data);
}

// --------------------------------------------------------------- number-ranges (P1-21)

export const NUMBER_RANGES_HELP = `openfibu number-ranges — Nummernkreise (receipt/invoice/quote)

Usage:
  openfibu number-ranges list
  openfibu number-ranges ensure --kind receipt|invoice|quote [--prefix <v>] [--letter <v>] [--year <yyyy>] [--current <n>]

ensure legt den Nummernkreis an, falls er fehlt; existiert er schon, wird er nur gemeldet.`;

export async function cmdNumberRanges(args, ctx, sub) {
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/number-ranges", query: listQuery(args), token: key });
  const { rows } = asList(data, "number_ranges", "ranges");
  if (!sub || sub === "list") {
    emit(ctx, rows.length ? table(rows, ["id", "kind", "prefix", "letter", "year", "current", "next_preview"]) : "Keine Nummernkreise angelegt.", data);
    return;
  }
  if (sub !== "ensure") throw new UsageError("number-ranges benötigt list oder ensure");
  const kind = need(args, "kind", "number-ranges ensure benötigt --kind receipt|invoice|quote");
  if (!["receipt", "invoice", "quote"].includes(kind)) throw new UsageError("--kind erwartet receipt, invoice oder quote");
  const year = flag(args, "year");
  const found = rows.find((r) => r.kind === kind && (year === undefined || r.year === integerFlag(year, "year")));
  if (found) { emit(ctx, `Nummernkreis ${kind} existiert bereits`, { number_range: found, existed: true }); return; }
  const body = { kind };
  copyOpts(args, body, [["prefix", "prefix"], ["letter", "letter"]]);
  for (const name of ["year", "current"]) if (args[name] !== undefined) body[name] = integerFlag(args[name], name);
  const created = await request(url, { method: "POST", path: "/v1/number-ranges", body, token: key });
  emit(ctx, `Nummernkreis ${kind} angelegt`, { number_range: created, existed: false });
}

// --------------------------------------------------------------- setup (P1-21)

export const SETUP_HELP = `openfibu setup — frische Instanz einrichten (non-interaktiv, idempotent)

Usage: openfibu setup [--instance <url>] [options]

Legt an (falls noch nicht vorhanden):
  1. Own-Contact (--display-name <v>; Firmen-/Personen-Flags wie bei contact add)
  2. Kategorien: Gründungskosten, Software & SaaS, App Stores / Plattformumsätze,
     Steuern & Abgaben  (--skip-categories zum Überspringen)
  3. Bankkonto (--bank-name <v> oder Standard "Bankkonto"; optional --iban/--bic/--holder)
  4. Getrennte Nummernkreise receipt, invoice und quote
     (--receipt-prefix, --invoice-prefix, --quote-prefix sowie jeweils -letter)

Examples:
  openfibu setup --instance http://localhost:3120 --display-name "Max Mustermann" \\
      --entity-type person --first-name Max --last-name Mustermann \\
      --iban DE02120300000000202051 --receipt-prefix R
  openfibu setup --display-name "Meine Firma UG" --legal-name "Meine Firma UG" --tax-id DE123...`;

export function setupCategoryNames() {
  return ["Gründungskosten", "Software & SaaS", "App Stores / Plattformumsätze", "Steuern & Abgaben"];
}

export async function cmdSetup(args, ctx) {
  checkUnknownFlags("setup", args);
  const { url, key } = connect(args.instance);
  const summary = { instance: url, contact: null, categories_created: [], bank_account: null, number_range: null, number_ranges: [] };
  const createdNames = [];

  // ---- 1. own contact
  const displayName = need(args, "display-name", "openfibu setup needs --display-name <v> (own contact)");
  const contactsData = await request(url, {
    path: "/v1/contacts",
    query: { type: "own", search: displayName, limit: 50 },
    token: key
  });
  const existingContacts = asList(contactsData, "contacts").rows.filter((c) => c.display_name === displayName);
  if (existingContacts.length > 0) {
    summary.contact = existingContacts[0];
  } else {
    const body = buildContactBody(args);
    body.entity_type = flag(args, "entity-type") ?? "company";
    body.display_name = displayName;
    body.types = ["own"];
    const data = await request(url, { method: "POST", path: "/v1/contacts", body, token: key });
    summary.contact = data?.contact ?? data;
    createdNames.push("own contact");
  }

  // ---- 2. Kategorien
  if (args["skip-categories"] !== true) {
    const catsData = await request(url, { path: "/v1/categories", token: key });
    const catRows = asList(catsData, "categories").rows;
    const byName = new Map();
    const remember = (rows) => { for (const c of rows) { byName.set(String(c.name ?? "").toLowerCase(), c); if (Array.isArray(c.children)) remember(c.children); } };
    remember(catRows);
    const wanted = flag(args, "categories")
      ? String(flag(args, "categories")).split(",").map((s) => s.trim()).filter(Boolean)
      : setupCategoryNames();
    for (const name of wanted) {
      if (byName.has(name.toLowerCase())) continue;
      const data = await request(url, { method: "POST", path: "/v1/categories", body: { name, kind: "business" }, token: key });
      summary.categories_created.push(data?.category ?? data);
      byName.set(name.toLowerCase(), data?.category ?? data);
      createdNames.push(`Kategorie „${name}"`);
    }
  }

  // ---- 3. Bankkonto
  if (args["skip-bank"] !== true) {
    const bankName = flag(args, "bank-name") ?? "Bankkonto";
    const accountsData = await request(url, { path: "/v1/bank-accounts", token: key });
    const rows = asList(accountsData, "bank_accounts", "accounts").rows;
    const existing = rows.find((a) => a.name === bankName);
    if (existing) {
      summary.bank_account = existing;
    } else {
      const body = { name: bankName };
      for (const [opt, api] of [["iban", "iban"], ["bic", "bic"], ["holder", "holder"], ["skr-account", "skr_account"]]) {
        const v = flag(args, opt);
        if (v !== undefined) body[api] = v;
      }
      const data = await request(url, { method: "POST", path: "/v1/bank-accounts", body, token: key });
      summary.bank_account = data?.bank_account ?? data?.account ?? data;
      createdNames.push(`Bankkonto „${bankName}"`);
    }
  }

  // Sequential setup is idempotent; transactions/concurrency remain API-owned.
  if (args["skip-range"] !== true) {
    const rangesData = await request(url, { path: "/v1/number-ranges", token: key });
    const rows = asList(rangesData, "number_ranges", "ranges").rows;
    for (const kind of ["receipt", "invoice", "quote"]) {
      let range = rows.find((r) => r.kind === kind);
      if (!range) {
        const body = { kind };
        for (const name of ["prefix", "letter"]) if (args[`${kind}-${name}`] !== undefined) body[name] = args[`${kind}-${name}`];
        range = await request(url, { method: "POST", path: "/v1/number-ranges", body, token: key });
        createdNames.push(`Nummernkreis ${kind}`);
      }
      summary.number_ranges.push(range);
      if (kind === "receipt") summary.number_range = range;
    }
  }

  emit(
    ctx,
    `✓ Setup abgeschlossen auf ${url}${createdNames.length ? ` — angelegt: ${createdNames.join(", ")}` : " — alles bereits vorhanden"}`,
    summary
  );
}
