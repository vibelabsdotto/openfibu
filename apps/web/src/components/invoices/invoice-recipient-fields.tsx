"use client";

import { Button } from "@/components/ui/button";
import {
  FieldDescription,
  FieldGroup,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { ContactPicker, InvoiceInput } from "./invoice-fields";
import { InvoiceCountryField } from "./invoice-country-field";
import { previewTotals } from "@/lib/invoices";
import type {
  DraftForm,
  FieldIssue,
  InvoiceContact,
  InvoiceRecipient,
} from "@/lib/invoices";

/** A document-only copy. Editing the address never updates the contact. */
function contactRecipient(
  contact: InvoiceContact | undefined,
): InvoiceRecipient {
  const address =
    contact?.addresses?.find((address) => address.kind === "billing") ??
    contact?.addresses?.[0];
  return {
    name: contact?.company_details?.legal_name || contact?.display_name || "",
    street: address?.street ?? "",
    zip: address?.zip ?? "",
    city: address?.city ?? "",
    country: address?.country ?? "",
    address_extra: address?.address_extra ?? "",
  };
}

export function InvoiceRecipientFields({
  form,
  onChange,
  contacts,
  issues,
  disabled,
  loading,
}: {
  form: DraftForm;
  onChange: (form: DraftForm) => void;
  contacts: InvoiceContact[];
  issues: FieldIssue[];
  disabled: boolean;
  loading: boolean;
}) {
  const selected = contacts.find((contact) => contact.id === form.contact_id);
  const recipient = form.recipient ?? contactRecipient(selected);
  const addressDisabled = disabled;
  const totals = previewTotals(form.items, form.document_settings);
  const smallInvoice = (form.document_settings.currency ?? "EUR") === "EUR"
    && (form.document_settings.tax_regime ?? "domestic") === "domestic"
    && totals !== null && totals.gross <= BigInt(250) * BigInt(10000);
  function update(key: keyof InvoiceRecipient, value: string) {
    onChange({ ...form, recipient: { ...recipient, [key]: value } });
  }
  return (
    <FieldSet disabled={disabled} className="min-w-0">
      <FieldLegend>Empfänger</FieldLegend>
      <ContactPicker
        path="contact_id"
        label="Kontakt übernehmen, optional"
        contacts={contacts}
        value={form.contact_id}
        onValue={(contact_id) =>
          onChange({ ...form, contact_id, recipient: contact_id ? null : { ...recipient } })
        }
        issues={issues}
        disabled={disabled || loading}
      />
      <FieldDescription>
        {smallInvoice
          ? "Bei dieser Kleinbetragsrechnung ist der Empfänger optional."
          : "Empfänger direkt erfassen oder einen Kontakt übernehmen. Ein unvollständiger Entwurf lässt sich jederzeit speichern."}
      </FieldDescription>
      <FieldGroup className="gap-3">
        <InvoiceInput
          path="recipient.name"
          label="Anschrift"
          value={recipient.name}
          onValue={(value) => update("name", value)}
          issues={issues}
          disabled={addressDisabled}
          placeholder="Firma oder Name"
          maxLength={300}
        />
        <InvoiceInput
          path="recipient.street"
          label="Straße und Hausnummer"
          value={recipient.street}
          onValue={(value) => update("street", value)}
          issues={issues}
          disabled={addressDisabled}
          maxLength={300}
        />
        <FieldGroup className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
          <InvoiceInput
            path="recipient.zip"
            label="Postleitzahl"
            value={recipient.zip}
            onValue={(value) => update("zip", value)}
            issues={issues}
            disabled={addressDisabled}
            maxLength={32}
          />
          <InvoiceInput
            path="recipient.city"
            label="Ort"
            value={recipient.city}
            onValue={(value) => update("city", value)}
            issues={issues}
            disabled={addressDisabled}
            maxLength={200}
          />
        </FieldGroup>
        <FieldGroup className="grid gap-3 sm:grid-cols-2">
          <InvoiceCountryField
            value={recipient.country}
            onValue={(value) => update("country", value)}
            issues={issues}
            disabled={addressDisabled}
          />
          <InvoiceInput
            path="recipient.address_extra"
            label="Adresszusatz"
            value={recipient.address_extra ?? ""}
            onValue={(value) => update("address_extra", value)}
            issues={issues}
            disabled={addressDisabled}
            maxLength={300}
          />
        </FieldGroup>
      </FieldGroup>
      {form.recipient ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldDescription>
            Diese Anschrift gilt nur für diese Rechnung.
          </FieldDescription>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled || !selected}
            onClick={() => onChange({ ...form, recipient: null })}
          >
            Kontaktanschrift übernehmen
          </Button>
        </div>
      ) : (
        <FieldDescription>
          Änderungen an der Anschrift gelten nur für diese Rechnung.
        </FieldDescription>
      )}
    </FieldSet>
  );
}
