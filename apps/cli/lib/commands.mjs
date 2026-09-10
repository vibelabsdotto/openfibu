/**
 * vibe-accounting commands — thin adapters over the REST API (CONTRACT §4).
 * --json prints the raw data object, otherwise human-readable tables.
 * Amounts are passed as EUR strings (--amount 19.99 → amount_eur) and
 * displayed with 2 decimals + EUR.
 */
import { ApiError, UsageError, connect, download, request, upload } from "./client.mjs";
import { booleanFlag, integerFlag, jsonFlag, LIST_FLAGS, listQuery } from "./fields.mjs";
import { dateFlag, invoiceFinalizeBody, invoiceSendBody, invoiceTracking, invoiceDeliveryLabel, INVOICE_PDF_HELP, TAX_SUPPLEMENT_HELP, PENDING_TAX_FLAGS, positiveEuroFlag } from "./financial-commands.mjs";
import { BOOKING_TAX_HELP, bookingTaxLabel, validateCapitalBooking } from "./booking-tax.mjs";
import { draftDetails, draftFields, draftItemInput, INVOICE_REQUIRED_FIELDS_HELP } from "./invoice-inputs.mjs";
import { monthlyFinalizeBody, monthlyPaymentBody, MONTHLY_PAYMENT_FLAGS, MONTHLY_SERVICE_HELP } from "./invoice-monthly-commands.mjs";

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
    process.stdout.write(text + "\n");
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

function wantsHelp(args) {
  return args.help === true || args.h === true;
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
  "booking add": [...GLOBAL_FLAGS, "type", "date", "amount", "tax-date", "tax-rate", "tax-amount", "currency", "coa", "counter-coa", "contact", "category", "doc-number", "document-number", "iban", "notes", "status"],
  "booking update": [...GLOBAL_FLAGS, "id", "type", "date", "amount", "tax-date", "tax-rate", "tax-amount", "currency", "coa", "counter-coa", "contact", "category", "doc-number", "document-number", "iban", "notes", "status"],
  "booking rm": [...GLOBAL_FLAGS, "id"],
  "booking post": [...GLOBAL_FLAGS, "id"],
  "booking reverse": [...GLOBAL_FLAGS, "id", "reason"],
  "booking link-doc": [...GLOBAL_FLAGS, "id", "document-id"],
  "booking unlink-doc": [...GLOBAL_FLAGS, "id", "document-id"],
  "booking suggest": [...GLOBAL_FLAGS, "bank-id"],
  documents: [...GLOBAL_FLAGS, "search", "from", "to", "limit", "page"],
  "document show": [...GLOBAL_FLAGS, "id"],
  "document add": [...GLOBAL_FLAGS, "file", "date", "info", "number"],
  "document update": [...GLOBAL_FLAGS, "id", "date", "info", "number"],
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
  "invoice finalize": [...GLOBAL_FLAGS, "id", "format", "invoice-format", "business-case", "recipient-consent", "pending-tax", ...PENDING_TAX_FLAGS],
  "invoice rm": [...GLOBAL_FLAGS, "id"],
  "invoice send": [...GLOBAL_FLAGS, "id", "to", "pending-tax", "idempotency-key", "confirm-send"],
  "invoice payment": GLOBAL_FLAGS,
  "invoice payment add": [...GLOBAL_FLAGS, "id", "amount", "booking-id", "bank-account-id", "paid-at"],
  "invoice pdf": [...GLOBAL_FLAGS, "id", "out"],
  "invoice xml": [...GLOBAL_FLAGS, "id", "out"],
  quotes: [...GLOBAL_FLAGS, "status", "limit", "page"],
  "quote add": [...GLOBAL_FLAGS, "contact-id", "item", "items", "valid-until", "notes"],
  "quote convert": [...GLOBAL_FLAGS, "id"],
  "quote rm": [...GLOBAL_FLAGS, "id"],
  reminders: [...GLOBAL_FLAGS, "due-within-days"],
  "reminder add": [...GLOBAL_FLAGS, "invoice-id", "level", "notes"],
  assets: [...GLOBAL_FLAGS, "method", "limit", "page"],
  "asset add": [...GLOBAL_FLAGS, "name", "category-id", "category", "acquired-at", "cost", "method", "useful-life", "notes"],
  "asset update": [...GLOBAL_FLAGS, "id", "name", "category-id", "category", "acquired-at", "cost", "method", "useful-life", "notes"],
  "asset rm": [...GLOBAL_FLAGS, "id"],
  "asset schedule": [...GLOBAL_FLAGS, "id"],
  worktime: [...GLOBAL_FLAGS, "person", "from", "to", "kind", "limit", "page"],
  "worktime add": [...GLOBAL_FLAGS, "person-name", "date", "kind", "start", "end", "break-minutes", "location", "contact-id", "notes"],
  "worktime rm": [...GLOBAL_FLAGS, "id"],
  "worktime pdf": [...GLOBAL_FLAGS, "id", "out"],
  trips: [...GLOBAL_FLAGS, "driver", "from", "to", "limit", "page"],
  "trip add": [...GLOBAL_FLAGS, "driver", "date", "start-location", "destination", "odometer-start", "odometer-end", "document-id", "notes"],
  "trip rm": [...GLOBAL_FLAGS, "id"],
  dashboard: [...GLOBAL_FLAGS, "year", "account-id"],
  euer: [...GLOBAL_FLAGS, "year"],
  "open-items": GLOBAL_FLAGS,
  "import wiso": [...GLOBAL_FLAGS, "file", "commit"],
  "export datev": [...GLOBAL_FLAGS, "from", "to", "out"],
  "export db": [...GLOBAL_FLAGS, "out"],
  "tokens create": [...GLOBAL_FLAGS, "name", "scopes", "expires-in-days", "no-expiry"],
  "tokens ls": GLOBAL_FLAGS,
  "tokens revoke": [...GLOBAL_FLAGS, "id"],
  "number-ranges": GLOBAL_FLAGS,
  "number-ranges list": GLOBAL_FLAGS,
  "number-ranges ensure": [...GLOBAL_FLAGS, "kind", "prefix", "letter", "year", "current"],
  setup: [...GLOBAL_FLAGS, "display-name", "entity-type", "legal-name", "tax-id", "tax-number", "first-name", "last-name", "email", "phone", "website", "street", "zip", "city", "country", "address-kind", "bank-name", "iban", "bic", "holder", "receipt-prefix", "receipt-letter", "categories", "skip-categories", "skip-bank", "skip-range"]
};

for (const key of ["bookings", "documents", "accounts", "skr", "contacts", "articles", "invoices", "quotes", "assets", "worktime", "trips", "categories", "category list", "reminders", "open-items"]) {
  COMMAND_FLAGS[key] = [...new Set([...COMMAND_FLAGS[key], ...LIST_FLAGS])];
}
for (const key of ["contact add", "contact update"]) COMMAND_FLAGS[key].push("addresses", "types", "roles", "role", "logo-path");
for (const key of ["skr add", "skr update"]) COMMAND_FLAGS[key].push("is-default", "show-in-menu");
for (const key of ["article add", "article update"]) COMMAND_FLAGS[key].push("description");
for (const key of ["invoice add", "invoice update", "quote add"]) COMMAND_FLAGS[key].push("contact-id", "item", "items", "delivery-date", "buyer-reference", "seller-snapshot", "buyer-snapshot", "valid-until", "issue-date", "due-date");
COMMAND_FLAGS["invoice update"].push("status");
COMMAND_FLAGS["quote update"] = [...COMMAND_FLAGS["invoice update"]];
for (const key of ["invoice add", "invoice update"]) COMMAND_FLAGS[key].push("seller-contact-id", "payment-terms");
COMMAND_FLAGS["invoice add"].push("idempotency-key");
COMMAND_FLAGS["invoice update"].push("expected-version");
COMMAND_FLAGS["invoice finalize"].push("monthly-services");
COMMAND_FLAGS["invoice payment add"].push(...MONTHLY_PAYMENT_FLAGS);
for (const key of ["booking add", "booking update"]) COMMAND_FLAGS[key].push("tax-category");
COMMAND_FLAGS.bookings.push("include-counter");
COMMAND_FLAGS["booking add"].push("document-id");
for (const key of ["asset add", "asset update"]) COMMAND_FLAGS[key].push("parent-id", "booking-id");
COMMAND_FLAGS.assets.push("parent-id");
COMMAND_FLAGS.setup.push("invoice-prefix", "invoice-letter", "quote-prefix", "quote-letter", "skr-account");
COMMAND_FLAGS["asset add"].push("movable-asset", "independently-usable", "fixed-asset-coa-id", "depreciation-coa-id", "declining-rate");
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
      `Unknown flag --${name} for "vibe-accounting ${key}". ` +
        `Allowed: ${allowed.map((f) => `--${f}`).join(" ")} (try: vibe-accounting ${key.split(" ")[0]} --help)`
    );
  }
}

// ------------------------------------------------------------------- bookings

export const BOOKINGS_HELP = `vibe-accounting bookings — list bookings (bank + entry merged)

Usage: vibe-accounting bookings [--type bank|entry] [--from <iso>] [--to <iso>]
                               [--coa <id>] [--contact <id>] [--currency EUR|USD|GBP|CHF]
                               [--min <eur>] [--max <eur>] [--limit <n>] [--page <n>]`;

export async function cmdBookings(args, ctx) {
  if (wantsHelp(args)) {
    console.log(BOOKINGS_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/bookings",
    query: { ...listQuery(args),
      type: flag(args, "type"), include_counter: flag(args, "include-counter"),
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
  const { rows, total } = asList(data, "bookings");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Buchungen gefunden.");
  console.log(
    table(
      rows.map((b) => ({
        id: short(b.id),
        date: b.booking_date ?? "",
        type: b.type ?? "",
        amount: eurCell(b),
        Steuerkategorie: bookingTaxLabel(b),
        status: b.status ?? "",
        doc: b.document_number ?? "",
        notes: (b.notes ?? "").slice(0, 40)
      })),
      ["id", "date", "type", "amount", "Steuerkategorie", "status", "doc", "notes"]
    )
  );
  console.log(`\n${rows.length}/${total} Buchung(en) auf ${url}`);
}

export const BOOKING_HELP = `vibe-accounting booking — show | add | update | rm | post | reverse | link-doc | unlink-doc | suggest

Usage:
  vibe-accounting booking show --id <id>
  vibe-accounting booking add --type bank|entry --date <iso> --amount <eur>
                              [--tax-rate <n>] [--coa <id>] [--counter-coa <id>]
                              [--contact <id>] [--category <id>] [--doc-number <v>]
                              [--iban <v>] [--currency EUR] [--notes <v>]
                              [--status draft|posted]
                              (ohne beide Konten wird automatisch draft angelegt)
  vibe-accounting booking update --id <id> [--amount <eur> ...]
  vibe-accounting booking rm --id <id>   (nur drafts; sonst reverse)
  vibe-accounting booking post --id <id>   (draft festschreiben)
  vibe-accounting booking reverse --id <id> [--reason <v>]   (Storno per Gegenbuchung)
  vibe-accounting booking link-doc --id <bookingId> --document-id <docId>
  vibe-accounting booking unlink-doc --id <bookingId> --document-id <docId>
  vibe-accounting booking suggest --bank-id <id>
  vibe-accounting booking entry add --id <bankkopf-id> --amount <eur> [--tax-category <kategorie> ...]

${BOOKING_TAX_HELP}`;

const BOOKING_FIELDS = [
  ["type", "type"],
  ["date", "booking_date"],
  ["tax-date", "tax_date"],
  ["amount", "amount_eur"],
  ["tax-rate", "tax_rate"],
  ["tax-amount", "tax_amount_eur"],
  ["tax-category", "tax_category"],
  ["currency", "currency"],
  ["coa", "coa_id"],
  ["counter-coa", "counter_coa_id"],
  ["contact", "contact_id"],
  ["category", "category_id"],
  ["doc-number", "document_number"],
  ["document-number", "document_number"],
  ["iban", "foreign_iban"],
  ["notes", "notes"],
  ["status", "status"]
];

export async function cmdBookingShow(args, ctx) {
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting booking show needs --id <id>");
  const data = await request(url, { path: `/v1/bookings/${encodeURIComponent(id)}`, token: key });
  const b = data?.booking ?? data;
  if (ctx.json) return emit(ctx, "", data);
  const lines = [
    `Buchung ${b.id ?? id}`,
    `  Typ:      ${b.type ?? "—"}`,
    `  Datum:    ${b.booking_date ?? "—"} (Steuer: ${b.tax_date ?? "—"})`,
    `  Betrag:   ${eurCell(b)} ${b.currency ?? ""}`,
    `  Steuer:   ${b.tax_rate ?? "—"} % (${eurCell(b, "tax_amount_eur", "tax_amount")})`,
    `  Steuerkategorie: ${bookingTaxLabel(b)}`,
    `  Status:   ${b.status ?? "—"}`,
    `  Belegnr.: ${b.document_number ?? "—"}`,
    `  IBAN:     ${b.foreign_iban ?? "—"}`,
    `  Notizen:  ${b.notes ?? "—"}`
  ];
  if (Array.isArray(b.entries) && b.entries.length) {
    lines.push(`  Splits (${b.entries.length}):`);
    for (const e of b.entries) lines.push(`    - ${short(e.id)} ${e.booking_date ?? ""} ${eurCell(e)} ${bookingTaxLabel(e)} ${e.notes ?? ""}`);
  }
  if (Array.isArray(b.documents) && b.documents.length) {
    lines.push(`  Belege (${b.documents.length}):`);
    for (const d of b.documents) lines.push(`    - ${short(d.id)} ${d.number ?? ""} ${d.filename ?? ""}`);
  }
  console.log(lines.join("\n"));
}

export async function cmdBookingAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  checkUnknownFlags("booking add", args);
  const { url, key } = connect(args.instance);
  const type = need(args, "type", "vibe-accounting booking add needs --type bank|entry");
  const date = need(args, "date", "vibe-accounting booking add needs --date <iso>");
  const amount = need(args, "amount", "vibe-accounting booking add needs --amount <eur> (z. B. 19.99)");
  const body = { type, booking_date: date, amount_eur: amount };
  if (args['document-id'] !== undefined) body.document_id = args['document-id'];
  copyOpts(args, body, BOOKING_FIELDS.filter(([o]) => !["type", "date", "amount"].includes(o)));
  validateCapitalBooking(body);
  if (!body.status && (!body.coa_id || !body.counter_coa_id)) {
    body.status = "draft";
  }
  const data = await request(url, { method: "POST", path: "/v1/bookings", body, token: key });
  const b = data?.booking ?? data;
  emit(ctx, `Buchung angelegt ${b.id ?? ""} (${eurCell({ amount_eur: amount })})\n  Steuerkategorie: ${bookingTaxLabel(b)}`, data);
}

export async function cmdBookingUpdate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting booking update needs --id <id>");
  const body = {};
  copyOpts(args, body, BOOKING_FIELDS);
  validateCapitalBooking(body);
  if (Object.keys(body).length === 0) throw new UsageError("vibe-accounting booking update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/bookings/${encodeURIComponent(id)}`, body, token: key });
  const b = data?.booking ?? data;
  emit(ctx, `✓ Buchung aktualisiert ${b.id ?? id}\n  Steuerkategorie: ${bookingTaxLabel(b)}`, data);
}

export async function cmdBookingRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting booking rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/bookings/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Buchung gelöscht ${id}`, data);
}

export async function cmdBookingPost(args, ctx) {
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting booking post needs --id <id>");
  const data = await request(url, { method: "POST", path: `/v1/bookings/${encodeURIComponent(id)}/post`, token: key });
  const b = data?.booking ?? data;
  emit(ctx, `✓ Buchung festgeschrieben ${b.id ?? id}\n  Steuerkategorie: ${bookingTaxLabel(b)}`, data);
}

export async function cmdBookingReverse(args, ctx) {
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting booking reverse needs --id <id>");
  const body = {};
  if (args.reason) body.reason = args.reason;
  const data = await request(url, { method: "POST", path: `/v1/bookings/${encodeURIComponent(id)}/reverse`, body, token: key });
  const b = data?.booking ?? data;
  emit(ctx, `✓ Buchung storniert ${id} → Gegenbuchung ${b.id ?? ""}\n  Steuerkategorie: ${bookingTaxLabel(b)}`, data);
}

export async function cmdBookingLinkDoc(args, ctx, unlink = false) {
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", `vibe-accounting booking ${unlink ? "unlink-doc" : "link-doc"} needs --id <bookingId>`);
  const docId = need(args, "document-id", `vibe-accounting booking ${unlink ? "unlink-doc" : "link-doc"} needs --document-id <docId>`);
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
  if (wantsHelp(args)) {
    console.log(BOOKING_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const bankId = need(args, "bank-id", "vibe-accounting booking suggest needs --bank-id <id>");
  const data = await request(url, { path: "/v1/bookings/suggest", query: { bank_id: bankId }, token: key });
  if (ctx.json) return emit(ctx, "", data);
  const s = data?.suggestion ?? data ?? {};
  console.log(
    [
      `Kontierungsvorschlag für Bankbuchung ${short(bankId)}`,
      `  SKR:      ${s.coa_id ?? s.coa ?? "—"}`,
      `  Steuer:   ${s.tax_rate ?? "—"} %`,
      `  Belegnr.: ${s.document_number ?? "—"}`,
      ...(Array.isArray(s.splits) ? [`  Splits:   ${s.splits.length} Vorlage(n)`] : [])
    ].join("\n")
  );
}

// ------------------------------------------------------------------- documents

export const DOCUMENTS_HELP = `vibe-accounting documents — list receipts

Usage: vibe-accounting documents [--search <q>] [--from <iso>] [--to <iso>] [--limit <n>] [--page <n>]`;

export async function cmdDocuments(args, ctx) {
  if (wantsHelp(args)) {
    console.log(DOCUMENTS_HELP);
    return;
  }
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
        file: d.filename ?? "",
        info: (d.info ?? "").slice(0, 40)
      })),
      ["id", "number", "date", "file", "info"]
    )
  );
  console.log(`\n${rows.length}/${total} Beleg(e) auf ${url}`);
}

export const DOCUMENT_HELP = `vibe-accounting document — show | add | update | rm

Usage:
  vibe-accounting document show --id <id>
  vibe-accounting document add <file> --date <iso> [--info <text>] [--number <v>]
  vibe-accounting document update --id <id> [--date <iso>] [--info <text>] [--number <v>]
  vibe-accounting document rm --id <id>

Ohne --date nutzt die CLI das heutige Datum als Belegdatum (Pflichtfeld der API).`;

export async function cmdDocumentShow(args, ctx) {
  if (wantsHelp(args)) {
    console.log(DOCUMENT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting document show needs --id <id>");
  const data = await request(url, { path: `/v1/documents/${encodeURIComponent(id)}`, token: key });
  const d = data?.document ?? data;
  if (ctx.json) return emit(ctx, "", data);
  console.log(
    [
      `Beleg ${d.id ?? id}`,
      `  Nummer: ${d.number ?? "—"}`,
      `  Datum:  ${d.date ?? "—"}`,
      `  Datei:  ${d.filename ?? "—"}`,
      `  Info:   ${d.info ?? "—"}`
    ].join("\n")
  );
}

export async function cmdDocumentAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(DOCUMENT_HELP);
    return;
  }
  checkUnknownFlags("document add", args);
  const { url, key } = connect(args.instance);
  const file = flag(args, "file") ?? (args._positional ?? [])[0];
  if (!file) throw new UsageError("vibe-accounting document add needs a file: document add <file> [--date <iso>] [--info <text>]");
  // Belegdatum ist API-Pflicht (CreateDocumentDto.date) — Default: heute (P1-21).
  const date = flag(args, "date") ?? todayIso();
  const data = await upload(url, {
    path: "/v1/documents",
    token: key,
    filePath: file,
    fields: {
      date,
      info: flag(args, "info"),
      number: flag(args, "number")
    }
  });
  const d = data?.document ?? data;
  emit(ctx, `Beleg hochgeladen ${d.id ?? ""} (${d.number ?? ""}, Belegdatum ${date})`, data);
}

export async function cmdDocumentUpdate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(DOCUMENT_HELP);
    return;
  }
  checkUnknownFlags("document update", args);
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting document update needs --id <id>");
  const body = {};
  copyOpts(args, body, [
    ["date", "date"],
    ["info", "info"],
    ["number", "number"]
  ]);
  if (Object.keys(body).length === 0) throw new UsageError("vibe-accounting document update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/documents/${encodeURIComponent(id)}`, body, token: key });
  const d = data?.document ?? data;
  emit(ctx, `✓ Beleg aktualisiert ${d.id ?? id}`, data);
}

export async function cmdDocumentRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(DOCUMENT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting document rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/documents/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Beleg gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- bank accounts

export const ACCOUNTS_HELP = `vibe-accounting accounts — list bank accounts (incl. Kasse)

Usage: vibe-accounting accounts`;

export async function cmdAccounts(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ACCOUNTS_HELP);
    return;
  }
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

export const ACCOUNT_HELP = `vibe-accounting account — add | update | rm

Usage:
  vibe-accounting account add --name <v> [--holder <v>] [--iban <v>] [--bic <v>]
                              [--bank-name <v>] [--skr-account <n>] [--cash]
  vibe-accounting account update --id <id> [--name <v> ...]
  vibe-accounting account rm --id <id>   (Kasse ist nicht löschbar)`;

const ACCOUNT_FIELDS = [
  ["name", "name"],
  ["holder", "holder"],
  ["iban", "iban"],
  ["bic", "bic"],
  ["bank-name", "bank_name"],
  ["skr-account", "skr_account"]
];

export async function cmdAccountAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ACCOUNT_HELP);
    return;
  }
  checkUnknownFlags("account add", args);
  const { url, key } = connect(args.instance);
  const name = need(args, "name", "vibe-accounting account add needs --name <v>");
  const body = { name };
  copyOpts(args, body, ACCOUNT_FIELDS.filter(([o]) => o !== "name"));
  if (args.cash === true) body.is_cash = true;
  const data = await request(url, { method: "POST", path: "/v1/bank-accounts", body, token: key });
  const a = data?.bank_account ?? data?.account ?? data;
  emit(ctx, `Konto angelegt „${a.name ?? name}" ${a.id ?? ""}`, data);
}

export async function cmdAccountUpdate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ACCOUNT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting account update needs --id <id>");
  const body = {};
  copyOpts(args, body, ACCOUNT_FIELDS);
  if (args.cash === true) body.is_cash = true;
  if (args["no-cash"] === true) body.is_cash = false;
  if (Object.keys(body).length === 0) throw new UsageError("vibe-accounting account update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/bank-accounts/${encodeURIComponent(id)}`, body, token: key });
  const a = data?.bank_account ?? data?.account ?? data;
  emit(ctx, `✓ Konto aktualisiert ${a.id ?? id}`, data);
}

export async function cmdAccountRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ACCOUNT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting account rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/bank-accounts/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Konto gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- SKR chart of accounts

export const SKR_HELP = `vibe-accounting skr — list SKR accounts

Usage: vibe-accounting skr [--framework 03|04|07|14|49|51|70] [--search <q>] [--limit <n>]`;

export async function cmdSkr(args, ctx) {
  if (wantsHelp(args)) {
    console.log(SKR_HELP);
    return;
  }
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

export const SKR_ENTRY_HELP = `vibe-accounting skr add|update|rm — manage SKR accounts

Usage:
  vibe-accounting skr add --framework <fw> --number <n> --name <v>
  vibe-accounting skr update --id <id> [--framework <fw>] [--number <n>] [--name <v>]
  vibe-accounting skr rm --id <id>   (409 bei Verwendung in Buchungen)`;

export async function cmdSkrAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(SKR_ENTRY_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const framework = need(args, "framework", "vibe-accounting skr add needs --framework <03|04|07|14|49|51|70>");
  const number = need(args, "number", "vibe-accounting skr add needs --number <Kontonummer>");
  const name = need(args, "name", "vibe-accounting skr add needs --name <v>");
  const body = { framework, number, name };
  copyOpts(args, body, [["is-default", "is_default"], ["show-in-menu", "show_in_menu"]]);
  const data = await request(url, { method: "POST", path: "/v1/skr", body, token: key });
  const s = data?.skr ?? data?.account ?? data;
  emit(ctx, `SKR-Konto angelegt ${s.number ?? number} ${s.name ?? name}`, data);
}

export async function cmdSkrUpdate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(SKR_ENTRY_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting skr update needs --id <id>");
  const body = {};
  copyOpts(args, body, [
    ["framework", "framework"],
    ["number", "number"],
    ["name", "name"], ["is-default", "is_default"], ["show-in-menu", "show_in_menu"]
  ]);
  if (Object.keys(body).length === 0) throw new UsageError("vibe-accounting skr update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/skr/${encodeURIComponent(id)}`, body, token: key });
  const s = data?.skr ?? data?.account ?? data;
  emit(ctx, `✓ SKR-Konto aktualisiert ${s.id ?? id}`, data);
}

export async function cmdSkrRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(SKR_ENTRY_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting skr rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/skr/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ SKR-Konto gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- contacts

export const CONTACTS_HELP = `vibe-accounting contacts — list contacts

Usage: vibe-accounting contacts [--type customer|supplier|own|insurance|other]
                               [--search <q>] [--limit <n>] [--page <n>]`;

export async function cmdContacts(args, ctx) {
  if (wantsHelp(args)) {
    console.log(CONTACTS_HELP);
    return;
  }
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
Achtung bei contact update: Mit einem Firmenfeld wird company_details vollständig ersetzt; mit einem Personenfeld wird person_details vollständig ersetzt. Ausgelassene Felder innerhalb des gesendeten Details-Objekts werden gelöscht bzw. auf Standardwerte zurückgesetzt. Alle zu erhaltenden Steuer-, Bank-, Logo- und übrigen Detailwerte ausdrücklich mitsenden. Ohne Details-Flags bleibt das jeweilige Objekt unverändert. Die CLI führt kein automatisches GET/Merge aus. Vorher contact show --json prüfen und nachher erneut rücklesen; parallele Änderungen vermeiden.`;

export const CONTACT_HELP = `vibe-accounting contact — show | add | update | rm

Usage:
  vibe-accounting contact show --id <id>
  vibe-accounting contact add --entity-type company|person --display-name <v>
                              [--email <v>] [--phone <v>] [--website <v>] [--notes <v>]
                              [--type customer|supplier|...]...
                              [--street <v>] [--zip <v>] [--city <v>] [--country DE] [--address-kind billing|shipping|other]
                              Firmen: [--legal-name <v>] [--tax-id <v>] [--tax-number <v>]
                                      [--commercial-register <v>] [--managing-director <v>] [--registered-office <v>] [--iban <v>] [--bic <v>]
                              Personen: [--first-name <v>] [--last-name <v>] [--birth-date <iso>] [--position <v>]
  vibe-accounting contact update --id <id> [dieselben Flags wie add]
  vibe-accounting contact rm --id <id>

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
    ["logo-path", "logo_path"],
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
  if (wantsHelp(args)) {
    console.log(CONTACT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting contact show needs --id <id>");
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

export async function cmdContactAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(CONTACT_HELP);
    return;
  }
  checkUnknownFlags("contact add", args);
  const { url, key } = connect(args.instance);
  const entityType = need(args, "entity-type", "vibe-accounting contact add needs --entity-type company|person");
  const displayName = need(args, "display-name", "vibe-accounting contact add needs --display-name <v>");
  const body = buildContactBody(args);
  body.entity_type = entityType;
  body.display_name = displayName;
  const data = await request(url, { method: "POST", path: "/v1/contacts", body, token: key });
  const c = data?.contact ?? data;
  emit(ctx, `Kontakt angelegt „${c.display_name ?? displayName}" ${c.id ?? ""}`, data);
}

export async function cmdContactUpdate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(CONTACT_HELP);
    return;
  }
  checkUnknownFlags("contact update", args);
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting contact update needs --id <id>");
  const body = buildContactBody(args);
  if (Object.keys(body).length === 0) throw new UsageError("vibe-accounting contact update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/contacts/${encodeURIComponent(id)}`, body, token: key });
  const c = data?.contact ?? data;
  emit(ctx, `✓ Kontakt aktualisiert ${c.id ?? id}`, data);
}

export async function cmdContactRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(CONTACT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting contact rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/contacts/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Kontakt gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- categories

export const CATEGORIES_HELP = `vibe-accounting categories — list categories (tree)

Usage: vibe-accounting categories`;

export async function cmdCategories(args, ctx) {
  if (wantsHelp(args)) {
    console.log(CATEGORIES_HELP);
    return;
  }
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

export const CATEGORY_HELP = `vibe-accounting category — list | add | rm

Usage:
  vibe-accounting category list          (= categories)
  vibe-accounting category add --name <v> [--parent-id <id>] [--kind private|business]
  vibe-accounting category rm --id <id>`;

export async function cmdCategoryAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(CATEGORY_HELP);
    return;
  }
  checkUnknownFlags("category add", args);
  const { url, key } = connect(args.instance);
  const name = need(args, "name", "vibe-accounting category add needs --name <v>");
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
  if (wantsHelp(args)) {
    console.log(CATEGORY_HELP);
    return;
  }
  checkUnknownFlags("category rm", args);
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting category rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/categories/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Kategorie gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- articles

export const ARTICLES_HELP = `vibe-accounting articles — list articles

Usage: vibe-accounting articles [--active true|false] [--search <q>] [--limit <n>]`;

export async function cmdArticles(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ARTICLES_HELP);
    return;
  }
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

export const ARTICLE_HELP = `vibe-accounting article — add | update | rm

Usage:
  vibe-accounting article add --name <v> --net-price <eur> [--unit <v>] [--tax-rate <n>]
  vibe-accounting article update --id <id> [--name <v> ...]
  vibe-accounting article rm --id <id>`;

const ARTICLE_FIELDS = [
  ["name", "name"],
  ["net-price", "net_price_eur"],
  ["unit", "unit"],
  ["tax-rate", "tax_rate"],
  ["description", "description"],
  ["active", "active"]
];

export async function cmdArticleAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ARTICLE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const name = need(args, "name", "vibe-accounting article add needs --name <v>");
  const netPrice = need(args, "net-price", "vibe-accounting article add needs --net-price <eur> (z. B. 99.00)");
  const body = { name, net_price_eur: netPrice };
  copyOpts(args, body, ARTICLE_FIELDS.filter(([o]) => !["name", "net-price"].includes(o)));
  const data = await request(url, { method: "POST", path: "/v1/articles", body, token: key });
  const a = data?.article ?? data;
  emit(ctx, `Artikel angelegt „${a.name ?? name}" ${a.id ?? ""}`, data);
}

export async function cmdArticleUpdate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ARTICLE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting article update needs --id <id>");
  const body = {};
  copyOpts(args, body, ARTICLE_FIELDS);
  if (Object.keys(body).length === 0) throw new UsageError("vibe-accounting article update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/articles/${encodeURIComponent(id)}`, body, token: key });
  const a = data?.article ?? data;
  emit(ctx, `✓ Artikel aktualisiert ${a.id ?? id}`, data);
}

export async function cmdArticleRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ARTICLE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting article rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/articles/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Artikel gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- invoices & quotes

export const INVOICES_HELP = `vibe-accounting invoices — list invoices

Usage: vibe-accounting invoices [--status draft|final|sent|paid|partial|overdue|cancelled]
                               [--type invoice|quote] [--overdue true] [--limit <n>]`;

export async function cmdInvoices(args, ctx, docType) {
  if (wantsHelp(args)) {
    console.log(docType === "quote" ? QUOTES_HELP : INVOICES_HELP);
    return;
  }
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

export const INVOICE_HELP = `vibe-accounting invoice — show | add | update | finalize | rm | send | payment | pdf | xml

Usage:
  vibe-accounting invoice show --id <id>
  vibe-accounting invoice add --contact-id <id> --item "Text | Menge | Nettopreis | Steuer" ...
                              [--issue-date <iso>] [--due-date <iso>] [--notes <v>]
                              [--items '[{"description":...,"quantity":1,"net_price_eur":"10.00","tax_rate":19}]']
  vibe-accounting invoice update --id <id> [--notes <v>] [--due-date <iso>]
  vibe-accounting invoice finalize --id <id>   (draft → final, friert Nummer/Snapshots ein)
  vibe-accounting invoice rm --id <id>
  vibe-accounting invoice send --id <id> [--to <email>]
  vibe-accounting invoice payment add --id <invoiceId> --amount <eur>
      [--booking-id <id>] [--bank-account-id <id>] [--paid-at YYYY-MM-DD]
  vibe-accounting invoice correction add <id> --issue-date YYYY-MM-DD
      --legal-ground agreed_repayment --reason <grund> --document-id <uuid>
      --vat-pending-account-id <uuid>
  vibe-accounting invoice refunds <id>
  vibe-accounting invoice refund add <id> --source-payment-id <uuid>
      --kind consideration|overpayment --amount <eur> --refunded-at YYYY-MM-DD
      --bank-account-id <uuid> --document-id <uuid> --reference <bankreferenz>
      --reason <grund> --idempotency-key <uuid> [--booking-id <uuid>]
      --correction-id <uuid> nur und zwingend bei consideration
  Korrektur und Geldrückzahlung sind getrennt, keine automatische Rückzahlung.
  Nur belegte vollständige Rückzahlungsvereinbarung, EUR, deutsches 7%/19%-Geschäft.
  Keine freie Steuerperiode, Teilgutschrift, Aufrechnung oder erfundene Annahme.
  vibe-accounting invoice pdf <id> --out <file>
  vibe-accounting invoice xml <id> --out <file>   (XRechnung EN 16931)

${INVOICE_REQUIRED_FIELDS_HELP}

${MONTHLY_SERVICE_HELP}

${INVOICE_PDF_HELP}

${TAX_SUPPLEMENT_HELP}`;

/** --item "Text | Menge | Nettopreis | Steuer" (repeatable) + --items JSON → invoice items. */
function invoiceItems(args, required, update = false) {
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
    throw new UsageError("vibe-accounting invoice add needs at least one --item (or --items JSON)");
  }
  return items;
}

export async function cmdInvoiceShow(args, ctx) {
  if (wantsHelp(args)) {
    console.log(INVOICE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting invoice show needs --id <id>");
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
      lines.push(`    ${it.position ?? ""}. ${it.description ?? ""} × ${it.quantity ?? "?"} ${it.unit ?? ""} à ${eurCell(it, "net_price_eur", "net_price")} | ${it.service_period_start ?? "?"} bis ${it.service_period_end ?? "?"}${it.tax_exemption_reason ? ` | ${it.tax_exemption_reason}` : ""}`);
  }
  if (Array.isArray(inv.payments) && inv.payments.length) {
    lines.push(`  Zahlungen (${inv.payments.length}):`);
    for (const p of inv.payments) lines.push(`    - ${p.paid_at ?? ""} ${eurCell(p)}`);
  }
  console.log(lines.join("\n"));
}

export async function cmdInvoiceAdd(args, ctx, docType = "invoice") {
  if (wantsHelp(args)) {
    console.log(docType === "quote" ? QUOTE_HELP : INVOICE_HELP);
    return;
  }
  checkUnknownFlags(docType === "quote" ? "quote add" : "invoice add", args);
  const { url, key } = connect(args.instance);
  const contactId = need(args, "contact-id", `vibe-accounting ${docType === "quote" ? "quote" : "invoice"} add needs --contact-id <id>`);
  const items = invoiceItems(args, true);
  const body = { contact_id: contactId, items };
  if (docType === "quote") body.document_type = "quote";
  else draftFields(args, body, true);
  copyOpts(args, body, [
    ["issue-date", "issue_date"],
    ["due-date", "due_date"],
    ["valid-until", "valid_until"],
    ["delivery-date", "delivery_date"], ["buyer-reference", "buyer_reference"],
    ["notes", "notes"]
  ]);
  for (const name of ["seller-snapshot", "buyer-snapshot"]) if (args[name] !== undefined) body[name.replaceAll("-", "_")] = jsonFlag(args[name], name, "object");
  const data = await request(url, { method: "POST", path: docType === "quote" ? "/v1/quotes" : "/v1/invoices", body, token: key });
  const inv = data?.invoice ?? data;
  emit(ctx, `${docType === "quote" ? "Angebot" : "Rechnung"} angelegt ${inv.number ?? inv.id ?? ""}`, data);
}

export async function cmdInvoiceUpdate(args, ctx, docType = "invoice") {
  if (wantsHelp(args)) {
    console.log(INVOICE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting invoice update needs --id <id>");
  const body = {};
  copyOpts(args, body, [
    ["notes", "notes"],
    ["due-date", "due_date"],
    ["issue-date", "issue_date"], ["valid-until", "valid_until"],
    ["contact-id", "contact_id"], ["delivery-date", "delivery_date"],
    ["buyer-reference", "buyer_reference"], ["status", "status"]
  ]);
  if (args.item !== undefined || args.items !== undefined) body.items = invoiceItems(args, false, docType === "invoice");
  for (const name of ["seller-snapshot", "buyer-snapshot"]) if (args[name] !== undefined) body[name.replaceAll("-", "_")] = jsonFlag(args[name], name, "object");
  if (docType === "invoice") draftFields(args, body);
  if (Object.keys(body).filter((field) => field !== "expected_version").length === 0) throw new UsageError("vibe-accounting invoice update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/${docType === "quote" ? "quotes" : "invoices"}/${encodeURIComponent(id)}`, body, token: key });
  const inv = data?.invoice ?? data;
  emit(ctx, `✓ Rechnung aktualisiert ${inv.number ?? inv.id ?? id}`, data);
}

export async function cmdInvoiceFinalize(args, ctx) {
  if (wantsHelp(args)) {
    console.log(INVOICE_HELP);
    return;
  }
  checkUnknownFlags("invoice finalize", args);
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting invoice finalize needs --id <id>");
  const monthly = monthlyFinalizeBody(args);
  const base = invoiceFinalizeBody(args);
  const body = monthly ? { ...base, monthly_services: monthly } : base;
  const data = await request(url, { method: "POST", path: `/v1/invoices/${encodeURIComponent(id)}/finalize`, ...(body === undefined ? {} : { body }), token: key });
  const inv = data?.invoice ?? data;
  const tracking = Object.entries(invoiceTracking(inv)).map(([label, value]) => `  ${label}: ${value}`);
  emit(ctx, [`Rechnung finalisiert ${inv.number ?? inv.id ?? id}${body?.pending_tax ? ', formal unvollständig. Keine Vorsteuerzusage.' : ''}`, ...tracking].join('\n'), data);
}

export async function cmdInvoiceRm(args, ctx, docType = "invoice") {
  if (wantsHelp(args)) {
    console.log(docType === "quote" ? QUOTE_HELP : INVOICE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", `vibe-accounting ${docType === "quote" ? "quote" : "invoice"} rm needs --id <id>`);
  const data = await request(url, { method: "DELETE", path: `/v1/${docType === "quote" ? "quotes" : "invoices"}/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ ${docType === "quote" ? "Angebot" : "Rechnung"} gelöscht ${id}`, data);
}

export async function cmdInvoiceSend(args, ctx) {
  if (wantsHelp(args)) {
    console.log(INVOICE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting invoice send needs --id <id>");
  const body = invoiceSendBody(args);
  let data;
  try {
    data = await request(url, { method: "POST", path: `/v1/invoices/${encodeURIComponent(id)}/send`, body, token: key });
  } catch (error) {
    if (body.idempotency_key && error instanceof ApiError) error.message += '\nVersandausgang ggf. unklar. Schlüssel und Payload beibehalten; auf derselben Instanz mit invoice show <invoice-id> --json zurücklesen. Nicht automatisch wiederholen oder einen neuen Schlüssel wählen.';
    throw error;
  }
  emit(ctx, data?.delivery_status !== undefined || body.idempotency_key ? `Originalversand ${id}: ${invoiceDeliveryLabel(data?.delivery_status)}` : `✓ Rechnung versendet ${id}`, data);
}

export async function cmdInvoicePaymentAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(INVOICE_HELP);
    return;
  }
  checkUnknownFlags("invoice payment add", args);
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting invoice payment add needs --id <invoiceId>");
  const monthly = monthlyPaymentBody(args);
  const amount = monthly ? flag(args, "amount") : need(args, "amount", "vibe-accounting invoice payment add needs --amount <eur> (z. B. 19.99)");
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
  if (wantsHelp(args)) {
    console.log(INVOICE_HELP);
    return;
  }
  checkUnknownFlags(`invoice ${kind}`, args);
  const { url, key } = connect(args.instance);
  const id = positionalId(args, `vibe-accounting invoice ${kind} needs <id> --out <file>`);
  const out = need(args, "out", `vibe-accounting invoice ${kind} needs --out <file>`);
  const result = await download(url, {
    path: `/v1/invoices/${encodeURIComponent(id)}/${kind === "xml" ? "xrechnung" : "pdf"}`,
    token: key,
    out
  });
  emit(ctx, `✓ ${kind === "xml" ? "XRechnung" : "PDF"} gespeichert: ${out} (${result.bytes} Bytes)`, { instance: url, ...result });
}

export const QUOTES_HELP = `vibe-accounting quotes — list quotes

Usage: vibe-accounting quotes [--status draft|sent|accepted|declined|expired] [--limit <n>]`;

export const QUOTE_HELP = `vibe-accounting quote — add | convert | rm

Usage:
  vibe-accounting quote add --contact-id <id> --item "Text | Menge | Nettopreis | Steuer" ...
                            [--valid-until <iso>] [--notes <v>]
  vibe-accounting quote convert --id <id>   (Angebot → Rechnung)
  vibe-accounting quote rm --id <id>`;

export async function cmdQuoteConvert(args, ctx) {
  if (wantsHelp(args)) {
    console.log(QUOTE_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting quote convert needs --id <id>");
  const data = await request(url, { method: "POST", path: `/v1/invoices/${encodeURIComponent(id)}/convert`, token: key });
  const inv = data?.invoice ?? data;
  emit(ctx, `✓ Angebot ${id} → Rechnung ${inv.number ?? inv.id ?? ""}`, data);
}

// ------------------------------------------------------------------- reminders

export const REMINDERS_HELP = `vibe-accounting reminders — list reminders (Mahnwesen)

Usage: vibe-accounting reminders [--due-within-days <n>]`;

export async function cmdReminders(args, ctx) {
  if (wantsHelp(args)) {
    console.log(REMINDERS_HELP);
    return;
  }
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

export const REMINDER_HELP = `vibe-accounting reminder — add

Usage: vibe-accounting reminder add --invoice-id <id> --level 1|2|3 [--notes <v>]`;

export async function cmdReminderAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(REMINDER_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const invoiceId = need(args, "invoice-id", "vibe-accounting reminder add needs --invoice-id <id>");
  const level = need(args, "level", "vibe-accounting reminder add needs --level 1|2|3");
  const body = { invoice_id: invoiceId, level: Number(level) };
  const notes = flag(args, "notes");
  if (notes !== undefined) body.notes = notes;
  const data = await request(url, { method: "POST", path: "/v1/reminders", body, token: key });
  const r = data?.reminder ?? data;
  emit(ctx, `Mahnung (Stufe ${level}) angelegt ${r.id ?? ""}`, data);
}

// ------------------------------------------------------------------- assets

export const ASSETS_HELP = `vibe-accounting assets — list assets (Anlagevermögen)

Usage: vibe-accounting assets [--method linear|declining|gwg] [--limit <n>]`;

export async function cmdAssets(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ASSETS_HELP);
    return;
  }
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

export const ASSET_HELP = `vibe-accounting asset — add | update | rm | schedule

Usage:
  vibe-accounting asset add --name <v> --acquired-at <iso> --cost <eur>
                            --method linear|declining|gwg --movable-asset true|false
                            --fixed-asset-coa-id <id> --depreciation-coa-id <id>
                            [--category-id <id>] [--useful-life <years>] [--notes <v>]
  Kategorien: vibe-accounting asset-categories
  vibe-accounting asset depreciate --id <id> --year <yyyy>
  vibe-accounting asset dispose <id> --disposed-at YYYY-MM-DD
      --kind scrapping|invoiced-sale --reason <grund> --document-id <uuid>
      --residual-coa-id <uuid>
      [--sale-invoice-id <uuid> --sale-revenue-booking-id <uuid>]
  Beide Verkaufsverknüpfungen sind nur bei invoiced-sale erforderlich und erlaubt.
  Ein Abgangsjahr genügt nicht. Kein Verkaufserlös, keine Steuer oder Bankbewegung
  wird erneut angelegt. Sonderfälle wie Privatentnahme und freie Barverkäufe
  sind nicht unterstützt und werden als Fehler abgelehnt.
  vibe-accounting asset update --id <id> [--name <v> ...]
  vibe-accounting asset rm --id <id>
  vibe-accounting asset schedule --id <id>   (AfA-Plan live gerechnet)`;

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
  if (wantsHelp(args)) {
    console.log(ASSET_HELP);
    return;
  }
  checkUnknownFlags("asset add", args);
  const { url, key } = connect(args.instance);
  const categoryId = flag(args, "category-id") ?? flag(args, "category");
  const body = {
    name: need(args, "name", "vibe-accounting asset add needs --name <v>"),
    category_id: categoryId,
    acquired_at: need(args, "acquired-at", "vibe-accounting asset add needs --acquired-at <iso>"),
    cost_eur: need(args, "cost", "vibe-accounting asset add needs --cost <eur> (z. B. 1299.00)"),
    method: need(args, "method", "vibe-accounting asset add needs --method linear|declining|gwg")
  };
  copyOpts(args, body, [...ASSET_FIELDS, ["movable-asset", "movable_asset"], ["independently-usable", "independently_usable"], ["fixed-asset-coa-id", "fixed_asset_coa_id"], ["depreciation-coa-id", "depreciation_coa_id"]]);
  const data = await request(url, { method: "POST", path: "/v1/assets", body, token: key });
  const a = data?.asset ?? data;
  emit(ctx, `Anlage angelegt ${a.inventory_number ?? a.id ?? ""} („${a.name ?? body.name}")`, data);
}

export async function cmdAssetUpdate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ASSET_HELP);
    return;
  }
  checkUnknownFlags("asset update", args);
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting asset update needs --id <id>");
  const body = {};
  copyOpts(args, body, [...ASSET_FIELDS, ["category", "category_id"]]);
  if (Object.keys(body).length === 0) throw new UsageError("vibe-accounting asset update needs at least one field to change");
  const data = await request(url, { method: "PUT", path: `/v1/assets/${encodeURIComponent(id)}`, body, token: key });
  const a = data?.asset ?? data;
  emit(ctx, `✓ Anlage aktualisiert ${a.id ?? id}`, data);
}

export async function cmdAssetRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ASSET_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting asset rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/assets/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Anlage gelöscht ${id}`, data);
}

export async function cmdAssetSchedule(args, ctx) {
  if (wantsHelp(args)) {
    console.log(ASSET_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting asset schedule needs --id <id>");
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

// ------------------------------------------------------------------- worktime

export const WORKTIME_HELP = `vibe-accounting worktime — list | add | rm | pdf

Usage:
  vibe-accounting worktime [--person <name>] [--from <iso>] [--to <iso>] [--kind work|vacation|sick|holiday]
  vibe-accounting worktime add --person-name <v> --date <iso> --kind <kind>
                              [--start <HH:MM>] [--end <HH:MM>] [--break-minutes <n>]
                              [--location <v>] [--notes <v>]
  vibe-accounting worktime rm --id <id>
  vibe-accounting worktime pdf --id <id> --out <file>   (Stundenzettel)`;

export async function cmdWorktime(args, ctx, sub) {
  if (wantsHelp(args)) {
    console.log(WORKTIME_HELP);
    return;
  }
  if (!sub) {
    const { url, key } = connect(args.instance);
    const data = await request(url, {
      path: "/v1/worktime",
      query: { ...listQuery(args),
        person: flag(args, "person"),
        from: flag(args, "from"),
        to: flag(args, "to"),
        kind: flag(args, "kind"),
        page: flag(args, "page"),
        limit: flag(args, "limit")
      },
      token: key
    });
    const { rows, total } = asList(data, "worktime", "entries");
    if (ctx.json) return emit(ctx, "", data);
    if (rows.length === 0) return console.log("Keine Arbeitszeiten gefunden.");
    console.log(
      table(
        rows.map((w) => ({
          id: short(w.id),
          person: w.person_name ?? "",
          date: w.date ?? "",
          kind: w.kind ?? "",
          time: `${w.start ?? ""}–${w.end ?? ""}`,
          notes: (w.notes ?? "").slice(0, 30)
        })),
        ["id", "person", "date", "kind", "time", "notes"]
      )
    );
    console.log(`\n${rows.length}/${total} Einträge auf ${url}`);
    return;
  }
}

export async function cmdWorktimeAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(WORKTIME_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const body = {
    person_name: need(args, "person-name", "vibe-accounting worktime add needs --person-name <v>"),
    date: need(args, "date", "vibe-accounting worktime add needs --date <iso>"),
    kind: need(args, "kind", "vibe-accounting worktime add needs --kind work|vacation|sick|holiday")
  };
  copyOpts(args, body, [
    ["start", "start"],
    ["end", "end"],
    ["break-minutes", "break_minutes"],
    ["location", "location"],
    ["contact-id", "contact_id"],
    ["notes", "notes"]
  ]);
  const data = await request(url, { method: "POST", path: "/v1/worktime", body, token: key });
  const w = data?.worktime ?? data?.entry ?? data;
  emit(ctx, `Arbeitszeit angelegt ${w.id ?? ""} (${body.person_name}, ${body.date})`, data);
}

export async function cmdWorktimeRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(WORKTIME_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting worktime rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/worktime/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Arbeitszeit gelöscht ${id}`, data);
}

export async function cmdWorktimePdf(args, ctx) {
  if (wantsHelp(args)) {
    console.log(WORKTIME_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = positionalId(args, "vibe-accounting worktime pdf needs --id <id> --out <file>");
  const out = need(args, "out", "vibe-accounting worktime pdf needs --out <file>");
  const result = await download(url, { path: `/v1/worktime/${encodeURIComponent(id)}/pdf`, token: key, out });
  emit(ctx, `✓ Stundenzettel gespeichert: ${out} (${result.bytes} Bytes)`, { instance: url, ...result });
}

// ------------------------------------------------------------------- trips

export const TRIPS_HELP = `vibe-accounting trips — list | last

Usage:
  vibe-accounting trips [--driver <name>] [--from <iso>] [--to <iso>] [--limit <n>]
  vibe-accounting trips last --driver <name>   (km-Vorbelegung)`;

export async function cmdTrips(args, ctx, sub) {
  if (wantsHelp(args)) {
    console.log(TRIPS_HELP);
    return;
  }
  if (sub === "last") {
    const { url, key } = connect(args.instance);
    const data = await request(url, {
      path: "/v1/trips/last",
      query: { driver: need(args, "driver", "vibe-accounting trips last needs --driver <name>") },
      token: key
    });
    const t = data?.trip ?? data;
    if (ctx.json) return emit(ctx, "", data);
    if (!t || !t.id) return console.log("Keine letzte Fahrt gefunden.");
    console.log(`Letzte Fahrt ${t.driver ?? ""}: ${t.start_location ?? ""} → ${t.destination ?? ""} (km ${t.odometer_start ?? "?"}–${t.odometer_end ?? "?"})`);
    return;
  }
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/trips",
    query: { ...listQuery(args),
      driver: flag(args, "driver"),
      from: flag(args, "from"),
      to: flag(args, "to"),
      page: flag(args, "page"),
      limit: flag(args, "limit")
    },
    token: key
  });
  const { rows, total } = asList(data, "trips");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine Fahrten gefunden.");
  console.log(
    table(
      rows.map((t) => ({
        id: short(t.id),
        driver: t.driver ?? "",
        date: t.date ?? "",
        route: `${t.start_location ?? ""} → ${t.destination ?? ""}`,
        km: `${t.odometer_start ?? "?"}–${t.odometer_end ?? "?"}`
      })),
      ["id", "driver", "date", "route", "km"]
    )
  );
  console.log(`\n${rows.length}/${total} Fahrt(en) auf ${url}`);
}

export const TRIP_HELP = `vibe-accounting trip — add | rm

Usage:
  vibe-accounting trip add --driver <name> --date <iso> --start-location <v> --destination <v>
                           --odometer-start <km> --odometer-end <km> [--notes <v>]
  vibe-accounting trip rm --id <id>`;

export async function cmdTripAdd(args, ctx) {
  if (wantsHelp(args)) {
    console.log(TRIP_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const body = {
    driver: need(args, "driver", "vibe-accounting trip add needs --driver <name>"),
    date: need(args, "date", "vibe-accounting trip add needs --date <iso>"),
    start_location: need(args, "start-location", "vibe-accounting trip add needs --start-location <v>"),
    destination: need(args, "destination", "vibe-accounting trip add needs --destination <v>"),
    odometer_start: Number(need(args, "odometer-start", "vibe-accounting trip add needs --odometer-start <km>")),
    odometer_end: Number(need(args, "odometer-end", "vibe-accounting trip add needs --odometer-end <km>"))
  };
  copyOpts(args, body, [
    ["document-id", "document_id"],
    ["notes", "notes"]
  ]);
  const data = await request(url, { method: "POST", path: "/v1/trips", body, token: key });
  const t = data?.trip ?? data;
  emit(ctx, `Fahrt angelegt ${t.id ?? ""} (${body.start_location} → ${body.destination})`, data);
}

export async function cmdTripRm(args, ctx) {
  if (wantsHelp(args)) {
    console.log(TRIP_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting trip rm needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/trips/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Fahrt gelöscht ${id}`, data);
}

// ------------------------------------------------------------------- dashboard / euer / open-items

export const DASHBOARD_HELP = `vibe-accounting dashboard — Finanz-Statistiken, Monatsverlauf, Jahresübersicht

Usage: vibe-accounting dashboard [--year <yyyy>] [--account-id <id>]`;

export async function cmdDashboard(args, ctx) {
  if (wantsHelp(args)) {
    console.log(DASHBOARD_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const data = await request(url, {
    path: "/v1/dashboard",
    query: { year: flag(args, "year"), account_id: flag(args, "account-id", "accountId") },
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

export const EUER_HELP = `vibe-accounting euer — EÜR-Blöcke (Betriebseinnahmen, Betriebsausgaben, Sonstige)

Usage: vibe-accounting euer [--year <yyyy>]`;

export async function cmdEuer(args, ctx) {
  if (wantsHelp(args)) {
    console.log(EUER_HELP);
    return;
  }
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

export const OPEN_ITEMS_HELP = `vibe-accounting open-items — offene Posten (sent|partial, mit Restbetrag)

Usage: vibe-accounting open-items`;

export async function cmdOpenItems(args, ctx) {
  if (wantsHelp(args)) {
    console.log(OPEN_ITEMS_HELP);
    return;
  }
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
        rest: eurCell(o, "remaining_eur", "remaining")
      })),
      ["id", "number", "buyer", "due", "rest"]
    )
  );
  console.log(`\n${rows.length}/${total} offene Posten auf ${url}`);
}

// ------------------------------------------------------------------- import / export

export const IMPORT_HELP = `vibe-accounting import — WISO-Import (Preview vor Commit)

Usage: vibe-accounting import wiso <file> [--commit]`;

export async function cmdImportWiso(args, ctx) {
  if (wantsHelp(args)) {
    console.log(IMPORT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const file = (args._positional ?? [])[0] ?? flag(args, "file");
  if (!file) throw new UsageError("vibe-accounting import wiso needs a file: import wiso <file> [--commit]");
  const commit = args.commit === true;
  const data = await upload(url, {
    path: "/v1/import/wiso",
    query: commit ? { commit: "true" } : {},
    token: key,
    filePath: file
  });
  if (ctx.json) return emit(ctx, "", data);
  const preview = data?.preview ?? [];
  const errors = data?.errors ?? [];
  if (commit) {
    console.log(`✓ WISO-Import committed (${data?.written ?? preview.length ?? "?"} Buchungen aus ${file})`);
  } else {
    console.log(`Vorschau ${file}: ${preview.length} Zeile(n), ${errors.length} Fehler — mit --commit schreiben.`);
  }
  if (Array.isArray(preview) && preview.length && !commit) {
    console.log(
      table(
        preview.slice(0, 20).map((p) => ({
          date: p.date ?? p.booking_date ?? "",
          amount: p.amount_eur ?? p.amount ?? "",
          text: String(p.text ?? p.notes ?? p.booking_text ?? "").slice(0, 40)
        })),
        ["date", "amount", "text"]
      )
    );
    if (preview.length > 20) console.log(`… +${preview.length - 20} weitere (siehe --json)`);
  }
  if (Array.isArray(errors) && errors.length) {
    console.log("Fehler:");
    for (const e of errors.slice(0, 10)) console.log(`  ✗ ${typeof e === "string" ? e : JSON.stringify(e)}`);
  }
}

export const EXPORT_HELP = `vibe-accounting export — DATEV-CSV | Fachbackup | Z3 (Download)

Usage:
  vibe-accounting export datev --from <iso> --to <iso> --out <file>
  vibe-accounting export backup --out <file>   (vollständiges JSON-Bundle)
  vibe-accounting export z3 --out <file>       (vollständiges JSON-Bundle)
  vibe-accounting export db --out <file>       (dauerhaft deaktiviert, HTTP 410)`;

export async function cmdExportDatev(args, ctx) {
  if (wantsHelp(args)) {
    console.log(EXPORT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const out = need(args, "out", "vibe-accounting export datev needs --out <file>");
  const result = await download(url, {
    path: "/v1/export/datev",
    query: { from: need(args, "from", "export datev benötigt --from"), to: need(args, "to", "export datev benötigt --to") },
    token: key,
    out
  });
  emit(ctx, `✓ DATEV-CSV gespeichert: ${out} (${result.bytes} Bytes)`, { instance: url, ...result });
}

export async function cmdExportDb(args, ctx) {
  if (wantsHelp(args)) {
    console.log(EXPORT_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const out = need(args, "out", "vibe-accounting export db needs --out <file>");
  const result = await download(url, { path: "/v1/export/db", token: key, out });
  emit(ctx, `✓ DB-Dump gespeichert: ${out} (${result.bytes} Bytes)`, { instance: url, ...result });
}

// ------------------------------------------------------------------- tokens

export const TOKENS_HELP = `vibe-accounting tokens — API-Token verwalten. Neuanlage erfordert eine Web-Session; die Token-CLI meldet session_required

Usage:
  vibe-accounting tokens create --name <label>   (prints the va_… secret ONCE)
  vibe-accounting tokens ls
  vibe-accounting tokens revoke --id <id>`;

export async function cmdTokensCreate(args, ctx) {
  if (wantsHelp(args)) {
    console.log(TOKENS_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const name = need(args, "name", "vibe-accounting tokens create needs --name <label>");
  const body = { name };
  if (args.scopes !== undefined) body.scopes = jsonFlag(args.scopes, "scopes");
  if (args["no-expiry"] === true && args["expires-in-days"] !== undefined) throw new UsageError("--no-expiry und --expires-in-days dürfen nicht kombiniert werden");
  if (args["no-expiry"] === true) body.expiresInDays = null;
  else if (args["expires-in-days"] !== undefined) {
    body.expiresInDays = integerFlag(args["expires-in-days"], "expires-in-days");
    if (body.expiresInDays < 1 || body.expiresInDays > 90) throw new UsageError("--expires-in-days erwartet 1 bis 90 Tage; unbegrenzt ausdrücklich mit --no-expiry wählen");
  }
  const data = await request(url, { method: "POST", path: "/v1/tokens", body, token: key });
  const token = data?.token ?? data?.secret ?? data?.apiKey;
  if (ctx.json) return emit(ctx, "", data);
  console.log(`✓ Token „${name}" angelegt (Prefix ${data?.prefix ?? ""}).`);
  if (token) console.log(`\n  ${token}\n\nDiesen Key SOFORT speichern — er wird nicht erneut angezeigt.`);
}

export async function cmdTokensLs(args, ctx) {
  if (wantsHelp(args)) {
    console.log(TOKENS_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/tokens", token: key });
  const { rows, total } = asList(data, "tokens");
  if (ctx.json) return emit(ctx, "", data);
  if (rows.length === 0) return console.log("Keine API-Tokens.");
  console.log(
    table(
      rows.map((t) => ({
        id: short(t.id),
        name: t.name ?? "",
        prefix: t.prefix ?? "",
        owner: t.ownerEmail ?? t.owner_email ?? "",
        last: t.lastUsedAt ?? t.last_used_at ?? "",
        expiry: t.expiresAt === null ? "Unbegrenzt" : t.expiresAt ?? "Unbekannt"
      })),
      ["id", "name", "prefix", "owner", "last", "expiry"]
    )
  );
  console.log(`\n${rows.length}/${total} Token(s) auf ${url}`);
}

export async function cmdTokensRevoke(args, ctx) {
  if (wantsHelp(args)) {
    console.log(TOKENS_HELP);
    return;
  }
  const { url, key } = connect(args.instance);
  const id = need(args, "id", "vibe-accounting tokens revoke needs --id <id>");
  const data = await request(url, { method: "DELETE", path: `/v1/tokens/${encodeURIComponent(id)}`, token: key });
  emit(ctx, `✓ Token widerrufen ${id}`, data);
}

// --------------------------------------------------------------- number-ranges (P1-21)

export const NUMBER_RANGES_HELP = `vibe-accounting number-ranges — Nummernkreise (receipt/invoice/quote)

Usage:
  vibe-accounting number-ranges list
  vibe-accounting number-ranges ensure --kind receipt|invoice|quote [--prefix <v>] [--letter <v>] [--year <yyyy>] [--current <n>]

ensure legt den Nummernkreis an, falls er fehlt; existiert er schon, wird er nur gemeldet.`;

export async function cmdNumberRanges(args, ctx, sub) {
  if (wantsHelp(args)) { console.log(NUMBER_RANGES_HELP); return; }
  const { url, key } = connect(args.instance);
  const data = await request(url, { path: "/v1/number-ranges", token: key });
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

export const SETUP_HELP = `vibe-accounting setup — frische Instanz einrichten (non-interaktiv, idempotent)

Usage: vibe-accounting setup [--instance <url>] [options]

Legt an (falls noch nicht vorhanden):
  1. Own-Contact (--display-name <v>; Firmen-/Personen-Flags wie bei contact add)
  2. Kategorien: Gründungskosten, Software & SaaS, App Stores / Plattformumsätze,
     Steuern & Abgaben  (--skip-categories zum Überspringen)
  3. Bankkonto (--bank-name <v> oder Standard "Bankkonto"; optional --iban/--bic/--holder)
  4. Getrennte Nummernkreise receipt, invoice und quote
     (--receipt-prefix, --invoice-prefix, --quote-prefix sowie jeweils -letter)

Examples:
  vibe-accounting setup --instance http://localhost:3120 --display-name "Max Mustermann" \\
      --entity-type person --first-name Max --last-name Mustermann \\
      --iban DE02120300000000202051 --receipt-prefix R
  vibe-accounting setup --display-name "Meine Firma UG" --legal-name "Meine Firma UG" --tax-id DE123...`;

export function setupCategoryNames() {
  return ["Gründungskosten", "Software & SaaS", "App Stores / Plattformumsätze", "Steuern & Abgaben"];
}

export async function cmdSetup(args, ctx) {
  if (wantsHelp(args)) {
    console.log(SETUP_HELP);
    return;
  }
  checkUnknownFlags("setup", args);
  const { url, key } = connect(args.instance);
  const summary = { instance: url, contact: null, categories_created: [], bank_account: null, number_range: null, number_ranges: [] };
  const createdNames = [];

  // ---- 1. own contact
  const displayName = need(args, "display-name", "vibe-accounting setup needs --display-name <v> (own contact)");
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
        if (v !== undefined) body[api] = ["active", "is_default", "show_in_menu", "movable_asset", "independently_usable"].includes(api) ? booleanFlag(v, opt) : v;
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
