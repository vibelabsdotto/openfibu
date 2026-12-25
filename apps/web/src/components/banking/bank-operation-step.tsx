import { useId, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { BankPrompt } from "@/lib/banking-api"

export type BankAnswer = { tan_method_id: number } | { tan_media_name: string } | { tan: string }

/** What a waiting bank needs from the owner, while connecting and while fetching. */
export function BankOperationStep({
  prompt,
  busy,
  onAnswer,
}: {
  prompt: BankPrompt
  busy: boolean
  onAnswer: (answer: BankAnswer) => void
}) {
  if (prompt.state === "approval_pending")
    return (
      <Alert role="status">
        <AlertTitle>Bitte in deiner Banking-App freigeben</AlertTitle>
        <AlertDescription>
          {prompt.challenge?.text && (
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{prompt.challenge.text}</p>
          )}
          <p>Du gibst nur das Lesen frei. Danach geht es hier von selbst weiter.</p>
        </AlertDescription>
      </Alert>
    )
  if (prompt.state === "select_tan_method")
    return (
      <Choice
        key="method"
        label="TAN-Verfahren"
        hint="Damit bestätigst du Abrufe bei deiner Bank."
        empty="Die Bank bietet kein Verfahren an, das hier geht. Brich ab."
        options={(prompt.tan_methods ?? []).map((item) => ({
          value: String(item.id),
          label: item.decoupled ? `${item.name}, Freigabe in der App` : item.name,
        }))}
        busy={busy}
        onChoose={(value) => onAnswer({ tan_method_id: Number(value) })}
      />
    )
  if (prompt.state === "select_tan_media")
    return (
      <Choice
        key="media"
        label="Gerät für die Freigabe"
        empty="Die Bank hat kein Gerät gemeldet. Brich ab und prüfe deine TAN-Geräte im Online-Banking."
        options={(prompt.tan_media ?? []).map((item) => ({ value: item, label: item || "Ohne Bezeichnung" }))}
        busy={busy}
        onChoose={(value) => onAnswer({ tan_media_name: value })}
      />
    )
  return prompt.state === "tan_required" ? (
    <TanForm key={prompt.challenge?.text} prompt={prompt} busy={busy} onAnswer={onAnswer} />
  ) : null
}

function Choice({
  label,
  hint,
  empty,
  options,
  busy,
  onChoose,
}: {
  label: string
  hint?: string
  empty: string
  options: { value: string; label: string }[]
  busy: boolean
  onChoose: (value: string) => void
}) {
  const id = useId()
  const [value, setValue] = useState<string | null>(null)
  if (!options.length) return <p className="text-sm">{empty}</p>
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Select items={options} value={value} onValueChange={setValue} disabled={busy}>
          <SelectTrigger id={id} className="w-full min-w-0">
            <SelectValue placeholder="Bitte wählen" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {options.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {hint && <FieldDescription>{hint}</FieldDescription>}
      </Field>
      <Button className="w-fit" disabled={busy || value === null} onClick={() => onChoose(value!)}>
        Weiter
      </Button>
    </FieldGroup>
  )
}

function TanForm({
  prompt,
  busy,
  onAnswer,
}: {
  prompt: BankPrompt
  busy: boolean
  onAnswer: (answer: BankAnswer) => void
}) {
  const [tan, setTan] = useState("")
  const id = useId()
  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault()
        if (!tan || busy) return
        setTan("")
        onAnswer({ tan })
      }}
    >
      <FieldGroup>
        {prompt.challenge && (
          <Alert role="status">
            <AlertTitle>Hinweis deiner Bank</AlertTitle>
            <AlertDescription>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{prompt.challenge.text}</p>
              <p>Braucht dein Verfahren einen QR-Code oder eine Grafik, brich ab und wähle ein anderes TAN-Verfahren.</p>
            </AlertDescription>
          </Alert>
        )}
        <Field>
          <FieldLabel htmlFor={id}>TAN</FieldLabel>
          <Input
            id={id}
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={tan}
            maxLength={128}
            disabled={busy}
            onChange={(event) => setTan(event.target.value)}
          />
        </Field>
        <Button type="submit" className="w-fit" disabled={busy || !tan}>
          TAN senden
        </Button>
      </FieldGroup>
    </form>
  )
}
