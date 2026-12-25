import { useRef, useState } from "react"
import { UploadIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { BankingApiError, bankingError, bankingRequest, currentBankingOwner, type BankingOwner } from "@/lib/banking-api"

const maxBytes = 10 * 1024 * 1024

export function StatementUpload({ owner, onPreview }: { owner: BankingOwner; onPreview: (id: string, opener: HTMLElement) => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [newAccount, setNewAccount] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (!file) return setError("Wähle zuerst eine Datei aus.")
    if (file.size > maxBytes) return setError("Die Datei ist größer als 10 MB. Exportiere einen kürzeren Zeitraum.")
    if (newAccount !== null && !newAccount.trim()) return setError("Gib dem neuen Bankkonto einen Namen.")
    setBusy(true)
    setError(null)
    try {
      await currentBankingOwner(owner.userId, owner)
      const body = new FormData()
      body.append("file", file)
      if (newAccount !== null) body.append("account_name", newAccount.trim())
      const result = await bankingRequest<{ id?: string }>("/v1/banking/imports/file", { method: "POST", body })
      setFile(null)
      setNewAccount(null)
      if (input.current) input.current.value = ""
      if (result.id && button.current) onPreview(result.id, button.current)
      else toast.add({ title: "Keine Umsätze in dieser Datei", description: "Der Auszug ist lesbar, enthält aber keine Umsätze.", type: "info" })
    } catch (cause) {
      if (cause instanceof BankingApiError && cause.code === "statement_account_unknown") setNewAccount("")
      setError(bankingError(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="min-w-0">
      <CardHeader><CardTitle>Kontoauszug hochladen</CardTitle><CardDescription>Für Konten ohne Bankzugang: Lade den Auszug aus deinem Online-Banking als Datei hoch.</CardDescription></CardHeader>
      <CardContent>
        <form id="statement-upload-form" onSubmit={upload} noValidate>
          <FieldGroup><Field data-invalid={!!error}>
            <FieldLabel htmlFor="statement-file">Auszug im Format CAMT (XML)</FieldLabel>
            <Input ref={input} id="statement-file" type="file" accept=".xml,application/xml,text/xml" className="sm:max-w-md" disabled={busy} aria-invalid={!!error} aria-describedby={error ? "statement-file-hint statement-file-error" : "statement-file-hint"} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setNewAccount(null); setError(null) }} />
            <FieldDescription id="statement-file-hint">Im Online-Banking heißt der Export meist CAMT.053 oder CAMT.052. Das Bankkonto wird an der IBAN im Auszug erkannt.</FieldDescription>
            {error && <FieldError id="statement-file-error">{error}</FieldError>}
          </Field>
          {newAccount !== null && <Field>
            <FieldLabel htmlFor="statement-account-name">Name des neuen Bankkontos</FieldLabel>
            <Input id="statement-account-name" className="sm:max-w-md" maxLength={200} placeholder="z. B. Geschäftskonto" value={newAccount} disabled={busy} onChange={(event) => { setNewAccount(event.target.value); setError(null) }} />
          </Field>}</FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">Schon übernommene Umsätze erkennt OpenFibu und legt sie nicht noch einmal an.</p>
        <Button ref={button} type="submit" form="statement-upload-form" variant="outline" className="w-fit shrink-0" disabled={busy}>{busy ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}{newAccount === null ? "Auszug prüfen" : "Konto anlegen und prüfen"}</Button>
      </CardFooter>
    </Card>
  )
}
