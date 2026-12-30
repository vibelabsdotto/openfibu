import { type Invoice } from "@/lib/invoices"
import { HighlightedText } from "./highlighted-text"
import { EMPTY, formatDate, formatMonth } from "@/lib/format"

const regionNames = new Intl.DisplayNames(["de"], { type: "region" })
/** "DE" → "Deutschland"; unknown or free text stays as saved. */
function countryName(value: unknown) {
  const code = typeof value === "string" ? value.trim() : ""
  if (!/^[A-Za-z]{2}$/.test(code)) return code || null
  try { return regionNames.of(code.toUpperCase()) ?? code } catch { return code }
}
/** Service as saved on the document; falls back to the item periods. */
function serviceText(invoice: Invoice) {
  const timing = invoice.document_settings?.service_timing
  if (timing?.mode === "month") return timing.month ? `Im ${formatMonth(timing.month)}` : EMPTY
  if (timing?.mode === "issue_date") return `Am Rechnungsdatum, ${formatDate(invoice.issue_date)}`
  if (timing?.mode === "range" || invoice.service_period_start || invoice.service_period_end)
    return `${formatDate(invoice.service_period_start)} bis ${formatDate(invoice.service_period_end)}`
  if (invoice.delivery_date) return formatDate(invoice.delivery_date)
  const periods = [...new Set(invoice.items
    .filter((item) => item.service_period_start || item.service_period_end)
    .map((item) => `${formatDate(item.service_period_start)} bis ${formatDate(item.service_period_end)}`))]
  if (periods.length === 1) return periods[0]
  if (periods.length > 1) return "Je Position angegeben"
  return EMPTY
}

const detailLabels: Record<string, string> = {
  email: "E-Mail", phone: "Telefon", tax_id: "USt-IdNr.", tax_number: "Steuernummer",
  commercial_register: "Handelsregister", registered_office: "Satzungssitz",
  managing_director: "Geschäftsführung", iban: "IBAN", bic: "BIC", buyer_reference: "Käuferreferenz",
}
function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null
}
function TextValue({ label, value, highlight = false }: { label: string; value: unknown; highlight?: boolean }) {
  const shown = text(value)
  if (!shown) return null
  return <div className="flex min-w-0 flex-col gap-0.5">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{highlight ? <HighlightedText text={shown} /> : shown}</dd>
  </div>
}
function Snapshot({ title, value }: { title: string; value: Record<string, unknown> }) {
  const name = text(value.name) ?? text(value.legal_name) ?? text(value.display_name) ?? text(value.company)
  const lines = [
    name,
    ...[value.legal_name, value.company, value.display_name].map(text).filter((line) => line && line !== name),
    text(value.street),
    text(value.address_extra),
    [text(value.zip) ?? text(value.postal_code), text(value.city)].filter(Boolean).join(" ") || null,
    countryName(value.country),
  ].filter((line, index, all): line is string => !!line && all.indexOf(line) === index)
  return <section className="flex min-w-0 flex-col gap-3 text-sm">
    <h3 className="font-medium">{title}</h3>
    {lines.length > 0 && <address className="whitespace-pre-line not-italic [overflow-wrap:anywhere]">{lines.join("\n")}</address>}
    <dl className="flex min-w-0 flex-col gap-2">
      {Object.entries(detailLabels).map(([key, label]) => <TextValue key={key} label={label} value={value[key]} />)}
    </dl>
  </section>
}
/** Render saved values only, never live contact data or a recalculated draft. */
export function InvoiceRetainedDetails({ invoice }: { invoice: Invoice }) {
  const settings = invoice.document_settings
  const terms = invoice.payment_terms
  return <div className="flex flex-col gap-6">
    <div className="grid gap-6 sm:grid-cols-2">
      <Snapshot title="Empfänger" value={invoice.buyer_snapshot} />
      <Snapshot title="Aussteller" value={invoice.seller_snapshot} />
    </div>
    {invoice.recipient && <Snapshot title="Abweichende Anschrift" value={invoice.recipient} />}
    <dl className="grid gap-4 text-sm sm:grid-cols-2">
      {invoice.document_type === "invoice" && <TextValue label="Format" value={invoice.invoice_format === "pdf" ? "PDF" : invoice.invoice_format === "xrechnung" ? "XRechnung mit PDF" : invoice.invoice_format === "zugferd" ? "ZUGFeRD (PDF mit XML)" : "Nicht ausgewiesen"} />}
      <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Leistung</dt><dd>{serviceText(invoice)}</dd></div>
      {terms?.kind === "relative" && terms.days != null && <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Zahlungsziel</dt><dd>{terms.days} Tage ab Rechnungsdatum</dd></div>}
      {terms?.kind === "fixed" && <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Zahlungsziel</dt><dd>{formatDate(terms.due_date)}</dd></div>}
      {terms?.text?.trim() !== invoice.notes?.trim() && <TextValue label="Zahlungshinweis" value={terms?.text} />}
      {settings?.discount && <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Gesamtrabatt</dt><dd>{settings.discount.value} {settings.discount.kind === "percent" ? "%" : settings.currency ?? "EUR"}</dd></div>}
      {settings?.cash_discount && <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Skonto</dt><dd>{settings.cash_discount.percent} % innerhalb von {settings.cash_discount.days} Tagen</dd></div>}
      <TextValue label="Ansprechperson" value={settings?.contact_person} />
      <TextValue label="Kostenstelle des Kunden" value={settings?.cost_center} />
      <TextValue label="Betreff" value={settings?.subject} />
      <TextValue label="Einleitung" value={settings?.header_text} highlight />
      <TextValue label="Schlusstext" value={settings?.footer_text} highlight />
      <TextValue label="Steuerhinweis" value={settings?.tax_exemption_reason} />
    </dl>
  </div>
}
