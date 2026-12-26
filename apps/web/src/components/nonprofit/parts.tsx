import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon } from "lucide-react"
import { BookkeepingDrawer, BookkeepingSelect } from "@/components/bookkeeping/bookkeeping-shared"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button, buttonVariants } from "@/components/ui/button"
import { ButtonGroup, ButtonGroupText } from "@/components/ui/button-group"
import { Checkbox } from "@/components/ui/checkbox"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { toast } from "@/components/ui/toast"
import { contactsQuery } from "@/lib/queries"
import { useResourceQuery } from "@/lib/resources"
import type { InvoiceContact } from "@/lib/invoices"
import { bookkeepingError, bookkeepingRequest, type BookkeepingOwner } from "@/lib/bookkeeping-api"

/** One write at a time; the message of the API is shown where the button is. */
export function useWrite(owner: BookkeepingOwner) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  async function write<T>(method: string, path: string, body?: object, done?: { title: string; description?: string }): Promise<T | null> {
    if (active.current) return null
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError(null)
    try {
      const result = await bookkeepingRequest<T>(owner, path, AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]), method, body)
      if (done) toast.add({ ...done, type: "success" })
      return result
    } catch (cause) {
      if (!controller.signal.aborted) setError(bookkeepingError(cause))
      return null
    } finally {
      active.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }
  return { busy, error, setError, write }
}
/** Whether a form differs from how it was opened. */
export function useDirty(values: unknown) {
  const now = JSON.stringify(values)
  const [opened] = useState(now)
  return now !== opened
}
export const INPUT_LOST = "Deine Eingaben sind noch nicht gespeichert."
export function WriteError({ error }: { error: string | null }) {
  return error ? <Alert variant="destructive"><AlertTitle>Nicht gespeichert</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null
}
export function SaveButton({ busy, disabled, onClick, children }: { busy: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <Button disabled={busy || disabled} onClick={onClick}>{busy && <Spinner data-icon="inline-start" />}{children}</Button>
}
export function YearPicker({ year, onYear }: { year: number; onYear: (year: number) => void }) {
  return <ButtonGroup aria-label="Jahr">
    <Button variant="outline" size="icon" aria-label="Vorjahr" onClick={() => onYear(year - 1)}><ChevronLeftIcon /></Button>
    <ButtonGroupText className="w-16 justify-center bg-background tabular-nums" aria-live="polite">{year}</ButtonGroupText>
    <Button variant="outline" size="icon" aria-label="Folgejahr" onClick={() => onYear(year + 1)}><ChevronRightIcon /></Button>
  </ButtonGroup>
}
export function DownloadLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} download className={buttonVariants({ variant: "outline" })}><DownloadIcon data-icon="inline-start" />{children}</a>
}
export function TextField({ label, hideLabel, value, onChange, hint, type = "text", multiline, invalid, disabled, inputMode, placeholder }: {
  label: string; hideLabel?: boolean; value: string; onChange: (value: string) => void; hint?: ReactNode; type?: "text" | "date"
  multiline?: boolean; invalid?: boolean; disabled?: boolean; inputMode?: "decimal" | "numeric"; placeholder?: string
}) {
  const id = useId()
  return <Field data-invalid={invalid || undefined}>
    <FieldLabel htmlFor={id} className={hideLabel ? "sr-only" : undefined}>{label}</FieldLabel>
    {multiline
      ? <Textarea id={id} rows={2} value={value} disabled={disabled} placeholder={placeholder} aria-invalid={invalid} onChange={(event) => onChange(event.target.value)} />
      : <Input id={id} type={type} value={value} disabled={disabled} inputMode={inputMode} placeholder={placeholder} aria-invalid={invalid} onChange={(event) => onChange(event.target.value)} />}
    {hint && <FieldDescription>{hint}</FieldDescription>}
  </Field>
}
/** Asks for a reason before something is taken back. */
export function ReasonDrawer({ owner, title, text, action, path, opener, onClosed, onDone }: {
  owner: BookkeepingOwner; title: string; text: string; action: string; path: string; opener: HTMLElement; onClosed: () => void; onDone?: () => void
}) {
  const [reason, setReason] = useState("")
  const [closed, setClosed] = useState(false)
  const { busy, error, write } = useWrite(owner)
  return <BookkeepingDrawer title={title} description={text} opener={opener} onClosed={onClosed} busy={busy} closed={closed} dirty={!closed && !!reason} size="sm"
    footer={<SaveButton busy={busy} disabled={reason.trim().length < 10} onClick={() => void write("POST", path, { reason: reason.trim() }, { title: "Erledigt" }).then((result) => { if (result) { setClosed(true); onDone?.() } })}>{action}</SaveButton>}>
    <WriteError error={error} />
    <p className="text-sm text-muted-foreground">{text}</p>
    <TextField label="Grund" value={reason} onChange={setReason} multiline hint="Mindestens 10 Zeichen" />
  </BookkeepingDrawer>
}

export function SelectField({ label, value, options, onChange, disabled, hint }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void; disabled?: boolean; hint?: ReactNode }) {
  return <Field><FieldLabel>{label}</FieldLabel><BookkeepingSelect label={label} value={value} options={options} onChange={onChange} disabled={disabled} />{hint && <FieldDescription>{hint}</FieldDescription>}</Field>
}
export function CheckField({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  const id = useId()
  return <Field orientation="horizontal"><Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} /><FieldLabel htmlFor={id} className="font-normal">{label}</FieldLabel></Field>
}
/** Existing contact; the chosen one is handed over whole, so name and address can be prefilled. */
export function ContactField({ owner, label, value, onChange, hint }: { owner: BookkeepingOwner; label: string; value: string | null; onChange: (contact: InvoiceContact | null) => void; hint?: ReactNode }) {
  const id = useId()
  const contacts = useResourceQuery(contactsQuery(owner), bookkeepingError)
  const items = contacts.data ?? []
  return <Field data-invalid={!!contacts.error || undefined}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Combobox items={items} value={items.find((item) => item.id === value) ?? null} onValueChange={onChange} disabled={contacts.loading}
      itemToStringLabel={(item) => item.display_name} itemToStringValue={(item) => item.id} isItemEqualToValue={(a, b) => a.id === b.id}
      filter={(item, query) => item.display_name.toLocaleLowerCase("de").includes(query.toLocaleLowerCase("de"))}>
      <ComboboxInput id={id} placeholder={contacts.loading ? "Kontakte werden geladen" : "Kontakt suchen …"} className="w-full min-w-0" showClear />
      <ComboboxContent><ComboboxEmpty>Kein passender Kontakt.</ComboboxEmpty>
        <ComboboxList>{(item: InvoiceContact) => <ComboboxItem key={item.id} value={item}><span className="min-w-0 break-words">{item.display_name}</span></ComboboxItem>}</ComboboxList>
      </ComboboxContent>
    </Combobox>
    {(contacts.error || hint) && <FieldDescription>{contacts.error ?? hint}</FieldDescription>}
  </Field>
}
/** "12 Rue X\n12345 Ort" from the first address of a contact. */
export function contactAddress(contact: InvoiceContact) {
  const address = contact.addresses?.find((item) => item.street) ?? contact.addresses?.[0]
  return address ? [address.street, [address.zip, address.city].filter(Boolean).join(" ")].filter(Boolean).join("\n") : ""
}
