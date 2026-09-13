"use client";

import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { invoiceCountries } from "@/lib/invoice-countries";
import type { FieldIssue } from "@/lib/invoices";
import { fieldErrors } from "./invoice-fields";

export function InvoiceCountryField({
  value,
  onValue,
  issues,
  disabled,
}: {
  value: string;
  onValue: (value: string) => void;
  issues: FieldIssue[];
  disabled: boolean;
}) {
  const path = "recipient.country";
  const errors = fieldErrors(issues, path);
  const selected = invoiceCountries.find((country) => country.value === value)
    ?? (value ? { value, label: `${value}, gespeicherter Wert` } : null);
  return (
    <Field data-invalid={!!errors.length} data-disabled={disabled} className="min-w-0">
      <FieldLabel htmlFor={`invoice-${path}`}>Land</FieldLabel>
      <Combobox
        items={invoiceCountries}
        value={selected}
        onValueChange={(country) => onValue(country?.value ?? "")}
        itemToStringLabel={(country) => country.label}
        itemToStringValue={(country) => country.value}
        isItemEqualToValue={(a, b) => a.value === b.value}
        filter={(country, query) => `${country.label} ${country.value}`
          .toLocaleLowerCase("de").includes(query.toLocaleLowerCase("de"))}
        disabled={disabled}
      >
        <ComboboxInput
          id={`invoice-${path}`}
          placeholder="Land suchen …"
          className="w-full min-w-0"
          showClear
          disabled={disabled}
          aria-invalid={!!errors.length}
          aria-describedby={errors.length ? `error-${path}` : undefined}
        />
        <ComboboxContent>
          <ComboboxEmpty>Kein passendes Land.</ComboboxEmpty>
          <ComboboxList>
            {(country) => (
              <ComboboxItem key={country.value} value={country}>
                <span className="min-w-0 break-words">{country.label}</span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      {errors.length > 0 && <FieldError id={`error-${path}`} errors={errors} />}
    </Field>
  );
}
