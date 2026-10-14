"use client";

import { useState, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  FieldDescription,
  FieldGroup,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import {
  ContactPicker,
  InvoiceInput,
  InvoiceSelect,
  InvoiceTextarea,
  PaymentFields,
} from "./invoice-fields";
import {
  changeTaxRegime,
  changeServiceTiming,
  serviceTimingMode,
  formatDate,
  type ServiceTiming,
  type DocumentSettings,
  type DraftForm,
  type FieldIssue,
  type InvoiceContact,
} from "@/lib/invoices";

type DocumentProps = {
  form: DraftForm;
  onChange: (form: DraftForm) => void;
  issues: FieldIssue[];
  disabled: boolean;
};

/** Optional block that opens itself when it holds content or a field error. */
export function InvoiceOptionalSection({
  title,
  summary,
  forceOpen,
  defaultOpen = false,
  children,
}: {
  title: string;
  summary?: string;
  forceOpen: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const shown = open || forceOpen;
  return (
    <Collapsible open={shown} onOpenChange={(next) => setOpen(next)} className="flex min-w-0 flex-col gap-4">
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            className="h-auto min-h-8 w-full justify-between gap-3 px-0 text-left hover:bg-transparent"
          />
        }
      >
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <span className="text-base font-medium">{title}</span>
          {!shown && summary && (
            <span className="max-w-full truncate text-sm font-normal text-muted-foreground">{summary}</span>
          )}
        </span>
        <ChevronDownIcon data-icon="inline-end" className={cn("transition-transform", shown && "rotate-180")} />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted className="min-w-0 data-closed:hidden">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

function hasIssue(issues: FieldIssue[], paths: string[]) {
  return issues.some((issue) =>
    paths.some((path) => issue.path === path || issue.path.startsWith(`${path}.`)),
  );
}

export function InvoiceInformationFields({
  form, onChange, issues, disabled,
}: DocumentProps & { number?: string | null }) {
  const mode = serviceTimingMode(form);
  const timing = form.document_settings.service_timing;
  return (
    <FieldSet disabled={disabled} className="@container/info min-w-0">
      <FieldLegend>Rechnungsdaten</FieldLegend>
      <FieldGroup className="grid items-start gap-4 @lg/info:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <InvoiceInput path="issue_date" label="Rechnungsdatum" type="date"
            value={form.issue_date} onValue={(issue_date) => onChange({ ...form, issue_date })}
            issues={issues} disabled={disabled} />
          <FieldDescription>Die Nummer wird beim Ausstellen vergeben.</FieldDescription>
        </div>
        <InvoiceInput path="buyer_reference" label="Referenz oder Leitweg-ID, optional"
          value={form.buyer_reference} onValue={(buyer_reference) => onChange({ ...form, buyer_reference })}
          issues={issues} disabled={disabled} maxLength={200} />
      </FieldGroup>
      <FieldGroup className="grid items-start gap-4 @lg/info:grid-cols-2">
        <InvoiceSelect id="document_settings.service_timing.mode" label="Leistung" value={mode}
          onValue={(value) => {
            if (["date", "range", "month", "issue_date"].includes(value))
              onChange(changeServiceTiming(form, value as ServiceTiming["mode"]));
          }} issues={issues} disabled={disabled}
          options={[
            { value: "issue_date", label: "Am Rechnungsdatum" },
            { value: "date", label: "An einem Datum" },
            { value: "range", label: "Im Zeitraum" },
            { value: "month", label: "Im Monat" },
          ]} />
        {mode === "date" && <InvoiceInput path="delivery_date" label="Leistungsdatum" type="date"
          value={form.delivery_date} onValue={(delivery_date) => onChange({ ...form, delivery_date })}
          issues={issues} disabled={disabled} />}
        {mode === "month" && <InvoiceInput path="document_settings.service_timing.month" label="Leistungsmonat" type="month"
          value={timing?.month ?? ""}
          onValue={(month) => onChange({ ...form, document_settings: { ...form.document_settings, service_timing: { mode: "month", month: month || null } } })}
          issues={issues} disabled={disabled} />}
      </FieldGroup>
      {mode === "range" && <FieldGroup className="grid gap-4 @lg/info:grid-cols-2">
        <InvoiceInput path="service_period_start" label="Leistung von" type="date"
          value={form.service_period_start ?? ""} onValue={(service_period_start) => onChange({ ...form, service_period_start })}
          issues={issues} disabled={disabled} />
        <InvoiceInput path="service_period_end" label="Leistung bis" type="date"
          value={form.service_period_end ?? ""} onValue={(service_period_end) => onChange({ ...form, service_period_end })}
          issues={issues} disabled={disabled} min={form.service_period_start || undefined} />
      </FieldGroup>}
      <FieldDescription className="-mt-2">
        {mode === "issue_date" ? `Leistungsdatum ${formatDate(form.issue_date)}. ` : ""}
        Gilt für alle Positionen ohne eigenen Zeitraum.
      </FieldDescription>
      <PaymentFields form={form} onChange={onChange} issues={issues} disabled={disabled} />
    </FieldSet>
  );
}

export function InvoiceHeaderFields({
  form,
  onChange,
  issues,
  disabled,
}: DocumentProps) {
  const settings = form.document_settings ?? {};
  return (
    <InvoiceOptionalSection
      title="Betreff und Einleitung"
      summary={settings.subject || "Optional, erscheint über den Positionen"}
      defaultOpen={!!(settings.subject || settings.header_text)}
      forceOpen={hasIssue(issues, ["document_settings.subject", "document_settings.header_text"])}
    >
      <FieldSet disabled={disabled}>
        <FieldLegend className="sr-only">Betreff und Einleitung</FieldLegend>
        <InvoiceInput
          path="document_settings.subject"
          label="Betreff"
          value={settings.subject ?? ""}
          onValue={(subject) =>
            onChange({ ...form, document_settings: { ...settings, subject } })
          }
          issues={issues}
          disabled={disabled}
          maxLength={500}
        />
        <InvoiceTextarea
          path="document_settings.header_text"
          label="Einleitung"
          value={settings.header_text ?? ""}
          onValue={(header_text) =>
            onChange({ ...form, document_settings: { ...settings, header_text } })
          }
          issues={issues}
          disabled={disabled}
          rows={3}
          maxLength={10000}
        />
      </FieldSet>
    </InvoiceOptionalSection>
  );
}

export function InvoiceFooterFields({
  form,
  onChange,
  issues,
  disabled,
}: DocumentProps) {
  const settings = form.document_settings ?? {};
  return (
    <InvoiceOptionalSection
      title="Schlusstext"
      summary={settings.footer_text ? settings.footer_text.split("\n")[0] : "Optional, erscheint unter den Positionen"}
      defaultOpen={!!settings.footer_text}
      forceOpen={hasIssue(issues, ["document_settings.footer_text"])}
    >
      <FieldSet disabled={disabled}>
        <FieldLegend className="sr-only">Schlusstext</FieldLegend>
        <InvoiceTextarea
          path="document_settings.footer_text"
          label="Schlusstext"
          value={settings.footer_text ?? ""}
          onValue={(footer_text) =>
            onChange({ ...form, document_settings: { ...settings, footer_text } })
          }
          issues={issues}
          disabled={disabled}
          rows={3}
          maxLength={10000}
        />
      </FieldSet>
    </InvoiceOptionalSection>
  );
}

const taxOptions = [
  {
    group: "In Deutschland",
    value: "domestic",
    label: "Umsatzsteuer ausweisen",
  },
  {
    group: "In Deutschland",
    value: "domestic_exempt",
    label: "Steuerbefreite Umsätze",
  },
  {
    group: "In Deutschland",
    value: "small_business",
    label: "Kleinunternehmer, § 19 UStG",
  },
  {
    group: "In Deutschland",
    value: "reverse_charge",
    label: "Reverse Charge, § 13b UStG",
  },
  {
    group: "Im EU-Ausland",
    value: "intra_community",
    label: "Innergemeinschaftliche Lieferung",
  },
  {
    group: "Im EU-Ausland",
    value: "reverse_charge_eu",
    label: "Reverse Charge gem. § 18b UStG",
  },
  {
    group: "Im EU-Ausland",
    value: "oss",
    label: "OSS, noch nicht unterstützt",
    disabled: true,
  },
  { group: "Außerhalb der EU", value: "export", label: "Ausfuhrlieferung" },
  {
    group: "Außerhalb der EU",
    value: "non_taxable_abroad",
    label: "Nicht im Inland steuerbare Leistung",
  },
];

export function InvoiceDocumentOptions({
  form,
  onChange,
  issues,
  disabled,
  sellers,
  loading,
}: DocumentProps & {
  sellers: InvoiceContact[];
  loading: boolean;
}) {
  const settings = form.document_settings ?? {};
  const cash = settings.cash_discount;
  const [showExistingNotes] = useState(!!form.notes);
  const singleSeller = sellers.length === 1 &&
    (!form.seller_contact_id || form.seller_contact_id === sellers[0].id);
  function update<K extends keyof DocumentSettings>(
    key: K,
    value: DocumentSettings[K],
  ) {
    onChange({ ...form, document_settings: { ...settings, [key]: value } });
  }
  const regimeLabel = taxOptions.find((option) => option.value === (settings.tax_regime ?? "domestic"))?.label
  const summary = [
    settings.currency ?? "EUR",
    settings.language === "en" ? "Englisch" : "Deutsch",
    regimeLabel,
    !singleSeller && sellers.length > 1 ? "Aussteller wählen" : null,
  ].filter(Boolean).join(", ")
  const customized = !!(
    (settings.currency && settings.currency !== "EUR") || settings.language === "en" ||
    (settings.payment_method && settings.payment_method !== "bank_transfer") ||
    settings.contact_person || settings.cost_center || settings.cash_discount ||
    (settings.tax_regime && settings.tax_regime !== "domestic") || settings.tax_exemption_reason ||
    showExistingNotes || (!loading && !singleSeller && !form.seller_contact_id)
  )
  return (
    <InvoiceOptionalSection
      title="Weitere Optionen"
      summary={summary}
      defaultOpen={customized}
      forceOpen={hasIssue(issues, ["document_settings.currency", "document_settings.language",
        "document_settings.payment_method", "document_settings.contact_person", "document_settings.cost_center",
        "document_settings.cash_discount", "document_settings.tax_regime", "document_settings.tax_exemption_reason",
        "seller_contact_id", "notes"])}
    >
    <FieldSet disabled={disabled} className="@container/options min-w-0">
      <FieldLegend className="sr-only">Weitere Optionen</FieldLegend>
      <FieldGroup className="grid items-start gap-4 @lg/options:grid-cols-2">
        <FieldGroup className="min-w-0 gap-4">
          <InvoiceSelect
            id="document_settings.currency"
            label="Währung"
            value={settings.currency ?? ""}
            onValue={(value) =>
              update("currency", value as DocumentSettings["currency"])
            }
            issues={issues}
            disabled={disabled}
            placeholder="EUR, Standard"
            options={[
              { value: "EUR", label: "EUR, Euro" },
              { value: "USD", label: "USD, US-Dollar" },
              { value: "GBP", label: "GBP, Britisches Pfund" },
              { value: "CHF", label: "CHF, Schweizer Franken" },
            ]}
          />
          {settings.currency && settings.currency !== "EUR" && (
            <FieldDescription>
              Preise werden nicht umgerechnet.
            </FieldDescription>
          )}
          <InvoiceSelect
            id="document_settings.language"
            label="Sprache"
            value={settings.language ?? ""}
            onValue={(value) =>
              update("language", value as DocumentSettings["language"])
            }
            issues={issues}
            disabled={disabled}
            placeholder="Deutsch, Standard"
            options={[
              { value: "de", label: "Deutsch" },
              { value: "en", label: "Englisch" },
            ]}
          />
          <InvoiceSelect
            id="document_settings.payment_method"
            label="Zahlungsmethode"
            value={settings.payment_method ?? ""}
            onValue={(value) =>
              update(
                "payment_method",
                value
                  ? (value as DocumentSettings["payment_method"])
                  : undefined,
              )
            }
            issues={issues}
            disabled={disabled}
            options={[
              { value: "bank_transfer", label: "Überweisung" },
              { value: "cash", label: "Barzahlung" },
              { value: "direct_debit", label: "Lastschrift" },
              { value: "netting", label: "Verrechnung" },
              { value: "cheque", label: "Scheck" },
              { value: "paypal", label: "Online-Zahlung" },
              ...(settings.payment_method === "credit_card"
                ? [
                    {
                      value: "credit_card",
                      label: "Kreditkarte, gespeichert",
                      disabled: true,
                    },
                  ]
                : []),
            ]}
          />
        </FieldGroup>
        <FieldGroup className="min-w-0 gap-4">
          <InvoiceInput
            path="document_settings.contact_person"
            label="Ansprechperson"
            value={settings.contact_person ?? ""}
            onValue={(value) => update("contact_person", value)}
            issues={issues}
            disabled={disabled}
            maxLength={300}
          />
          <InvoiceInput
            path="document_settings.cost_center"
            label="Kostenstelle"
            value={settings.cost_center ?? ""}
            onValue={(value) => update("cost_center", value)}
            issues={issues}
            disabled={disabled}
            maxLength={200}
          />
          <FieldSet className="min-w-0 gap-3">
            <FieldLegend variant="label">Skonto</FieldLegend>
            {cash ? (
              <>
                <FieldGroup className="grid grid-cols-2 gap-3">
                  <InvoiceInput
                    path="document_settings.cash_discount.days"
                    label="Tage"
                    inputMode="numeric"
                    value={Number.isFinite(cash.days) ? String(cash.days) : ""}
                    onValue={(value) =>
                      update("cash_discount", {
                        ...cash,
                        days: /^\d+$/.test(value) ? Number(value) : Number.NaN,
                      })
                    }
                    issues={issues}
                    disabled={disabled}
                  />
                  <InvoiceInput
                    path="document_settings.cash_discount.percent"
                    label="Skonto, %"
                    inputMode="decimal"
                    value={cash.percent}
                    onValue={(percent) =>
                      update("cash_discount", { ...cash, percent })
                    }
                    issues={issues}
                    disabled={disabled}
                  />
                </FieldGroup>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-fit"
                  disabled={disabled}
                  onClick={() => update("cash_discount", null)}
                >
                  Skonto entfernen
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit"
                disabled={disabled}
                onClick={() =>
                  update("cash_discount", { days: Number.NaN, percent: "" })
                }
              >
                Skonto hinzufügen
              </Button>
            )}
          </FieldSet>
        </FieldGroup>
      </FieldGroup>
      <InvoiceSelect
        id="document_settings.tax_regime"
        label="Umsatzsteuerregelung"
        value={settings.tax_regime ?? ""}
        onValue={(value) =>
          onChange(changeTaxRegime(form, value as NonNullable<DocumentSettings["tax_regime"]>))
        }
        issues={issues}
        disabled={disabled}
        placeholder="Inland, Standard"
        options={taxOptions}
      />
      {((settings.tax_regime && settings.tax_regime !== "domestic") ||
        settings.tax_exemption_reason) && (
        <InvoiceTextarea
          path="document_settings.tax_exemption_reason"
          label="Hinweis zur Steuerbefreiung"
          rows={2}
          maxLength={2000}
          value={settings.tax_exemption_reason ?? ""}
          onValue={(value) => update("tax_exemption_reason", value)}
          issues={issues}
          disabled={disabled}
        />
      )}
      {settings.tax_regime && settings.tax_regime !== "domestic" && (
        <FieldDescription>
          Alle Positionen werden mit 0 % berechnet. Der Hinweis erscheint auf der Rechnung.
        </FieldDescription>
      )}
      {singleSeller ? (
        <FieldDescription>Rechnungsaussteller: {sellers[0].display_name}</FieldDescription>
      ) : (
        <ContactPicker
          path="seller_contact_id"
          label="Rechnungsaussteller"
          contacts={sellers}
          value={form.seller_contact_id}
          onValue={(seller_contact_id) => onChange({ ...form, seller_contact_id })}
          issues={issues}
          disabled={disabled || loading}
        />
      )}
      {showExistingNotes && (
        <FieldGroup className="gap-2">
          <InvoiceTextarea
            path="notes"
            label="Zusatztext"
            rows={3}
            value={form.notes}
            maxLength={10000}
            onValue={(notes) => onChange({ ...form, notes })}
            issues={issues}
            disabled={disabled}
          />
          <FieldDescription>Erscheint im PDF, ist also keine interne Notiz.</FieldDescription>
        </FieldGroup>
      )}
    </FieldSet>
    </InvoiceOptionalSection>
  );
}
