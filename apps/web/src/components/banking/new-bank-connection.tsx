import { useEffect, useRef, useState } from "react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import {
  bankCode,
  BankingApiError,
  bankingConfigurationMessage,
  bankingError,
  bankFieldIssues,
  bankFieldValues,
  bankingInvalidationEvent,
  bankingRequest,
  currentBankingOwner,
  endpointHost,
  type BankChoice,
  type BankConnection,
  type BankingOwner,
} from "@/lib/banking-api"
import { BankFields } from "./bank-fields"
import { BankProgress } from "./bank-progress"
import { readConnection } from "./connection-read"

/** One way in for every bank: choose it, then fill in what this bank asks for. */
export function NewBankConnection({
  userId,
  owner,
  banks,
  connections,
  onClose,
  onCreated,
}: {
  userId: string
  owner: BankingOwner
  banks: BankChoice[]
  connections: BankConnection[]
  onClose: () => void
  onCreated: (value: BankConnection) => void
}) {
  const usable = banks.filter((item) => item.available)
  const [bankId, setBankId] = useState(usable.length === 1 ? usable[0].id : null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [name, setName] = useState("")
  const [step, setStep] = useState(0)
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  /** The request may have arrived. Sending it again could create the bank twice. */
  const [unknown, setUnknown] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const lock = useRef(false)
  useEffect(() => {
    const current = new AbortController()
    controller.current = current
    const invalidate = () => {
      current.abort()
      setValues({})
    }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    return () => {
      current.abort()
      window.removeEventListener(bankingInvalidationEvent, invalidate)
    }
  }, [])
  const bank = usable.find((item) => item.id === bankId)
  const fields = (step ? bank?.credentials : bank?.address) ?? []
  const issues = bankFieldIssues(fields, values)
  const host = endpointHost(values.bank_url ?? "")
  const fallbackName = host ?? bank?.name ?? ""

  function change(field: string, value: string) {
    const next = { ...values, [field]: value }
    if (field === "bank_id" && bankCode(value) !== bankCode(values.bank_id ?? "")) {
      const known = new Set(
        connections
          .filter((item) => item.status === "connected" && item.bank_id === bankCode(value))
          .map((item) => item.bank_url),
      )
      next.bank_url = known.size === 1 ? [...known][0] : ""
    }
    setValues(next)
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (lock.current || unknown || !controller.current) return
    setSubmitted(true)
    if (!bank || Object.keys(issues).length) return
    if (!step) {
      setStep(1)
      setSubmitted(false)
      return
    }
    const signal = controller.current.signal
    lock.current = true
    setBusy(true)
    setError("")
    let sent = false
    try {
      const body = {
        bank: bank.id,
        name: name.trim() || fallbackName,
        ...bankFieldValues([...bank.address, ...bank.credentials], values),
      }
      await currentBankingOwner(userId, owner, signal)
      signal.throwIfAborted()
      sent = true
      const { id } = await bankingRequest<BankConnection>("/v1/banking/connections", { method: "POST", body, signal })
      sent = false
      const saved = await readConnection(id, owner, signal)
      setValues({})
      onCreated(saved)
    } catch (cause) {
      if (signal.aborted) return
      const refused = cause instanceof BankingApiError && cause.status < 500 && cause.status !== 408
      const secrets = new Set(bank.credentials.filter((field) => field.secret).map((field) => field.name))
      setValues((old) => Object.fromEntries(Object.entries(old).filter(([field]) => !secrets.has(field))))
      setSubmitted(false)
      setUnknown(sent && !refused)
      setError(
        sent && !refused
          ? "Die Antwort kam nicht an. Schließe das Fenster und sieh unter Bankzugänge nach, ob die Bank schon dort steht."
          : bankingError(cause),
      )
    } finally {
      lock.current = false
      if (!signal.aborted) setBusy(false)
    }
  }
  return (
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open, details) => {
        if (!open) {
          details.cancel()
          onClose()
        }
      }}
    >
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))]">
        <DrawerHeader className="border-b p-4 sm:p-6">
          <DrawerTitle>Bank verbinden</DrawerTitle>
          <DrawerDescription>OpenFibu liest nur Konten und Umsätze. Überweisen kann es nicht.</DrawerDescription>
          <BankProgress step={step} />
        </DrawerHeader>
        <form
          className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
          id="new-bank-connection"
          onSubmit={(event) => void submit(event)}
          noValidate
          autoComplete="off"
        >
          <FieldGroup>
            {error && (
              <Alert variant="destructive">
                <AlertTitle>Bank nicht verbunden</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {!step ? (
              <>
                <FieldSet>
                  <FieldLegend variant="label">Welche Bank?</FieldLegend>
                  <RadioGroup value={bankId} onValueChange={(value) => {
                    setBankId(value as string)
                    setValues({})
                    setSubmitted(false)
                  }}>
                    {banks.map((item) => (
                      <FieldLabel key={item.id} htmlFor={`bank-${item.id}`}>
                        <Field orientation="horizontal" data-disabled={!item.available}>
                          <FieldContent>
                            <FieldTitle>{item.name}</FieldTitle>
                            <FieldDescription>
                              {item.available ? item.description : bankingConfigurationMessage(item.reason)}
                            </FieldDescription>
                          </FieldContent>
                          <RadioGroupItem id={`bank-${item.id}`} value={item.id} disabled={!item.available} />
                        </Field>
                      </FieldLabel>
                    ))}
                  </RadioGroup>
                </FieldSet>
                <BankFields
                  id="connection"
                  fields={fields}
                  values={values}
                  issues={submitted ? issues : {}}
                  disabled={busy}
                  onChange={change}
                />
              </>
            ) : (
              <>
                {host && (
                  <Alert>
                    <AlertTitle className="[overflow-wrap:anywhere]">{host}</AlertTitle>
                    <AlertDescription>
                      An diese Adresse gehen deine Zugangsdaten. Mach nur weiter, wenn sie von deiner Bank stammt.
                    </AlertDescription>
                  </Alert>
                )}
                <BankFields
                  id="connection"
                  fields={fields}
                  values={values}
                  issues={submitted ? issues : {}}
                  disabled={busy || unknown}
                  onChange={change}
                />
                <Field>
                  <FieldLabel htmlFor="connection-name">Name in OpenFibu (optional)</FieldLabel>
                  <Input
                    id="connection-name"
                    placeholder={fallbackName}
                    value={name}
                    maxLength={200}
                    disabled={busy || unknown}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
                <FieldDescription>
                  Die Zugangsdaten werden verschlüsselt gespeichert und nie wieder angezeigt.
                </FieldDescription>
              </>
            )}
          </FieldGroup>
        </form>
        <DrawerFooter className="flex-row flex-wrap justify-end border-t p-4">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (!step || unknown) return onClose()
              setStep(0)
              setError("")
              setSubmitted(false)
            }}
          >
            {step && !unknown ? "Zurück" : "Schließen"}
          </Button>
          <Button form="new-bank-connection" type="submit" disabled={busy || unknown || !bank}>
            {busy ? "Bitte warten …" : step ? "Verbinden" : "Weiter"}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
