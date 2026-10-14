"use client"

import { useId, type ComponentProps } from "react"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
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
