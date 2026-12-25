import { useId } from "react"
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { accountText, type BookkeepingAccount } from "@/lib/bookkeeping-api"

export function AccountField({ label, description, accounts, value, disabled, onChange }: { label: string; description?: string; accounts: BookkeepingAccount[]; value: string; disabled: boolean; onChange: (id: string) => void }) {
  const id = useId()
  return <Field>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Combobox items={accounts} value={accounts.find((account) => account.id === value) ?? null} disabled={disabled} onValueChange={(next) => onChange(next?.id ?? "")}
      itemToStringValue={(account) => account?.id ?? ""} itemToStringLabel={accountText} isItemEqualToValue={(a, b) => a?.id === b?.id}
      filter={(account, query) => accountText(account).toLocaleLowerCase("de-DE").includes(query.trim().toLocaleLowerCase("de-DE"))}>
      <ComboboxInput id={id} placeholder="Name oder Nummer suchen" disabled={disabled} showClear />
      <ComboboxContent><ComboboxEmpty>Kein Konto gefunden.</ComboboxEmpty><ComboboxList>{(account: BookkeepingAccount) => <ComboboxItem key={account.id} value={account}><span className="min-w-0 whitespace-normal break-words">{accountText(account)}</span></ComboboxItem>}</ComboboxList></ComboboxContent>
    </Combobox>
    {description && <FieldDescription>{description}</FieldDescription>}
  </Field>
}
