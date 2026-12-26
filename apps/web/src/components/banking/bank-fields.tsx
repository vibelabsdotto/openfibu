import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { BankField } from "@/lib/banking-api"

/** The inputs one bank asks for. */
export function BankFields({
  id,
  fields,
  values,
  issues = {},
  disabled,
  onChange,
}: {
  id: string
  fields: BankField[]
  values: Record<string, string>
  issues?: Record<string, string>
  disabled: boolean
  onChange: (name: string, value: string) => void
}) {
  return fields.map((field) => {
    const input = `${id}-${field.name}`
    const issue = issues[field.name]
    // The number of the bank is part of every German IBAN, which people know better.
    const iban = field.name === "bank_id"
    return (
      <Field key={field.name} data-invalid={!!issue}>
        <FieldLabel htmlFor={input}>{iban ? "Deine IBAN oder die Bankleitzahl" : field.label}</FieldLabel>
        <Input
          id={input}
          type={field.secret ? "password" : "text"}
          inputMode={field.name === "bank_url" ? "url" : undefined}
          placeholder={iban ? "DE… oder 8 Ziffern" : field.name === "bank_url" ? "https://" : undefined}
          value={values[field.name] ?? ""}
          maxLength={field.name === "bank_url" ? 2048 : 512}
          autoComplete={field.secret ? "new-password" : "off"}
          autoCapitalize="none"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={!!issue}
          onChange={(event) => onChange(field.name, event.target.value)}
        />
        {field.hint && <FieldDescription>{field.hint}</FieldDescription>}
        {issue && <FieldError>{issue}</FieldError>}
      </Field>
    )
  })
}
