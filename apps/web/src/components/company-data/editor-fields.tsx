"use client"

import { useId, type ComponentProps } from "react"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Badge } from "@/components/ui/badge"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field"
import { invoiceCountries } from "@/lib/invoice-countries"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"

type EditorInputProps = {
  label: string; value: string; onChange: (value: string) => void; issue?: string; description?: string; multiline?: boolean
  /** Unit shown inside the field, e.g. "€" or "%". */
  addon?: string
} & Omit<ComponentProps<typeof Input>, "value" | "onChange">
export function EditorInput({ label, value, onChange, issue, description, multiline, addon, ...props }: EditorInputProps) {
  const generatedId = useId()
  const id = props.id ?? generatedId
  const descriptionId = description ? `${id}-description` : undefined
  const errorId = issue ? `${id}-error` : undefined
  const describedBy = [descriptionId, errorId].filter(Boolean).join(" ") || undefined
  const control = { ...props, id, value, onChange: (event: { target: { value: string } }) => onChange(event.target.value), "aria-invalid": !!issue, "aria-describedby": describedBy }
  return <Field className="min-w-0" data-invalid={!!issue} data-disabled={!!props.disabled}>
    <FieldLabel htmlFor={id}>{label}{props.required ? " *" : ""}</FieldLabel>
    {multiline
      ? <Textarea id={id} disabled={props.disabled} value={value} onChange={(event) => onChange(event.target.value)} aria-invalid={!!issue} aria-describedby={describedBy} rows={3} />
      : addon ? <InputGroup>
        <InputGroupInput {...control} />
        <InputGroupAddon align="inline-end"><InputGroupText>{addon}</InputGroupText></InputGroupAddon>
      </InputGroup>
      : <Input {...control} />}
    {description && <FieldDescription id={descriptionId}>{description}</FieldDescription>}
    {issue && <FieldError id={errorId}>{issue}</FieldError>}
  </Field>
}
export function EditorSelect({ label, value, items, onChange, disabled, description }: {
  label: string; value: string; items: { value: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean; description?: string
}) {
  const id = useId()
  return <Field className="min-w-0" data-disabled={!!disabled}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Select value={value} items={items} disabled={disabled} onValueChange={(next) => { if (next !== null) onChange(next) }}>
      <SelectTrigger id={id} className="w-full" aria-describedby={description ? `${id}-description` : undefined}><SelectValue /></SelectTrigger>
      <SelectContent><SelectGroup>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectGroup></SelectContent>
    </Select>
    {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
  </Field>
}
/** Few options that each need one sentence. */
export function EditorChoice<T extends string>({ label, value, items, onChange, disabled, issue }: {
  label: string; value: T | undefined; onChange: (value: T) => void; disabled?: boolean; issue?: string
  items: { value: T; label: string; description?: string; badge?: string }[]
}) {
  const id = useId()
  return <FieldSet disabled={disabled}>
    <FieldLegend variant="label">{label}</FieldLegend>
    <RadioGroup aria-label={label} aria-invalid={!!issue} value={value ?? null} disabled={disabled} onValueChange={(next) => onChange(next as T)}>
      {items.map((item) => <FieldLabel key={item.value} htmlFor={`${id}-${item.value}`}>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>{item.label}{item.badge && <Badge variant="secondary">{item.badge}</Badge>}</FieldTitle>
            {item.description && <FieldDescription>{item.description}</FieldDescription>}
          </FieldContent>
          <RadioGroupItem id={`${id}-${item.value}`} value={item.value} />
        </Field>
      </FieldLabel>)}
    </RadioGroup>
    {issue && <FieldError>{issue}</FieldError>}
  </FieldSet>
}
export function EditorSwitch({ label, description, checked, onChange, disabled }: {
  label: string; description?: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean
}) {
  const id = useId()
  return <Field orientation="horizontal" data-disabled={!!disabled}>
    <FieldContent>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {description && <FieldDescription id={`${id}-description`}>{description}</FieldDescription>}
    </FieldContent>
    <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-describedby={description ? `${id}-description` : undefined} />
  </Field>
}
/** Country by name; stores the ISO code. Unknown stored codes stay visible. */
export function EditorCountry({ value, onChange, disabled, issue }: { value: string; onChange: (value: string) => void; disabled?: boolean; issue?: string }) {
  const id = useId()
  const selected = invoiceCountries.find((country) => country.value === value)
    ?? (value ? { value, label: value } : null)
  return <Field className="min-w-0" data-invalid={!!issue} data-disabled={!!disabled}>
    <FieldLabel htmlFor={id}>Land *</FieldLabel>
    <Combobox items={invoiceCountries} value={selected} disabled={disabled}
      onValueChange={(country) => onChange(country?.value ?? "")}
      itemToStringLabel={(country) => country.label} itemToStringValue={(country) => country.value}
      isItemEqualToValue={(a, b) => a.value === b.value}
      filter={(country, query) => `${country.label} ${country.value}`.toLocaleLowerCase("de").includes(query.toLocaleLowerCase("de"))}>
      <ComboboxInput id={id} placeholder="Land suchen …" className="w-full min-w-0" disabled={disabled}
        aria-invalid={!!issue} aria-describedby={issue ? `${id}-error` : undefined} />
      <ComboboxContent>
        <ComboboxEmpty>Kein passendes Land.</ComboboxEmpty>
        <ComboboxList>{(country) => <ComboboxItem key={country.value} value={country}><span className="min-w-0 break-words">{country.label}</span></ComboboxItem>}</ComboboxList>
      </ComboboxContent>
    </Combobox>
    {issue && <FieldError id={`${id}-error`}>{issue}</FieldError>}
  </Field>
}
