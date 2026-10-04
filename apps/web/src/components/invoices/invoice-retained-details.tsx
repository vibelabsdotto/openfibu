import { Separator } from "@/components/ui/separator"
import { formatDate, type Invoice } from "@/lib/invoices"

const snapshotLabels: Record<string, string> = {
  name: "Name", display_name: "Anzeigename", legal_name: "Firmierung", company: "Unternehmen",
  street: "Straße", zip: "Postleitzahl", postal_code: "Postleitzahl", city: "Ort", country: "Land",
  address_extra: "Adresszusatz", email: "E-Mail", phone: "Telefon", tax_id: "USt-IdNr.",
  tax_number: "Steuernummer", commercial_register: "Handelsregister", registered_office: "Satzungssitz",
  managing_director: "Geschäftsführung", iban: "IBAN", bic: "BIC", buyer_reference: "Käuferreferenz",
}
function TextValue({ label, value }: { label: string; value: unknown }) {
  if (typeof value !== "string" || !value.trim()) return null
  return <div className="flex min-w-0 flex-col gap-1">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{value}</dd>
  </div>
}
function Snapshot({ title, value }: { title: string; value: Record<string, unknown> }) {
  return <section className="flex min-w-0 flex-col gap-3">
    <h3 className="text-sm font-medium">{title}</h3>
    <dl className="flex min-w-0 flex-col gap-3 text-sm">
      {Object.entries(snapshotLabels).map(([key, label]) => <TextValue key={key} label={label} value={value[key]} />)}
    </dl>
  </section>
}
/** Render saved values only, never live contact data or a recalculated draft. */
export function InvoiceRetainedDetails({ invoice }: { invoice: Invoice }) {
  const settings = invoice.document_settings
  const terms = invoice.payment_terms
  const timing = settings?.service_timing
  return <div className="flex flex-col gap-6">
    <div className="grid gap-6 sm:grid-cols-2">
      <Snapshot title="Gespeicherter Empfänger" value={invoice.buyer_snapshot} />
      <Snapshot title="Gespeicherter Aussteller" value={invoice.seller_snapshot} />
    </div>
    {invoice.recipient && <Snapshot title="Abweichende Empfängerangaben" value={invoice.recipient} />}
    <Separator />
    <dl className="flex flex-col gap-4 text-sm">
      {invoice.document_type === "invoice" && <TextValue label="Rechnungsformat" value={invoice.invoice_format === "pdf" ? "PDF-Rechnung, ohne XRechnung" : invoice.invoice_format === "xrechnung" ? "XRechnung mit PDF und XML" : invoice.invoice_format === "zugferd" ? "ZUGFeRD, PDF mit eingebettetem XML" : "Nicht ausgewiesen"} />}
      <TextValue label="Betreff" value={settings?.subject} />
      <TextValue label="Einleitung" value={settings?.header_text} />
      <TextValue label="Schlusstext" value={settings?.footer_text} />
      <TextValue label="Ansprechperson" value={settings?.contact_person} />
      <TextValue label="Kostenstelle" value={settings?.cost_center} />
      <TextValue label="Steuerhinweis" value={settings?.tax_exemption_reason} />
      <TextValue label="Zahlungsvereinbarung" value={terms?.text} />
      {terms?.kind === "relative" && terms.days != null && <div><dt className="text-muted-foreground">Zahlungsziel</dt><dd>{terms.days} Tage ab Dokumentdatum</dd></div>}
      {terms?.kind === "fixed" && <div><dt className="text-muted-foreground">Zahlungsziel</dt><dd>{formatDate(terms.due_date)}</dd></div>}
      <div><dt className="text-muted-foreground">Leistungsangabe</dt><dd>
        {timing?.mode === "month" ? `Leistungsmonat: ${timing.month || "Nicht festgelegt"}`
          : timing?.mode === "issue_date" ? `Leistungsdatum entspricht Rechnungsdatum: ${formatDate(invoice.issue_date)}`
          : timing?.mode === "range" || (!timing && (invoice.service_period_start || invoice.service_period_end))
            ? `${formatDate(invoice.service_period_start)} bis ${formatDate(invoice.service_period_end)}`
            : formatDate(invoice.delivery_date)}
      </dd></div>
      {settings?.discount && <div><dt className="text-muted-foreground">Gesamtrabatt</dt><dd>{settings.discount.value} {settings.discount.kind === "percent" ? "%" : settings.currency ?? "EUR"}</dd></div>}
      {settings?.cash_discount && <div><dt className="text-muted-foreground">Skonto</dt><dd>{settings.cash_discount.percent} % innerhalb von {settings.cash_discount.days} Tagen</dd></div>}
    </dl>
  </div>
}
