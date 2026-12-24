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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import {
  bankCode,
  BankingApiError,
  bankingError,
  bankingInvalidationEvent,
  bankingRequest,
  currentBankingOwner,
  endpointHost,
  loadBankConnections,
  validateBankConnection,
  type BankConnection,
  type BankingOwner,
} from "@/lib/banking-api"
import { Input } from "@/components/ui/input"
import { BankProgress } from "./bank-progress"
import { readConnection } from "./connection-read"

export function NewBankConnection({
  userId,
  owner,
  connections,
  onClose,
  onCreated,
}: {
  userId: string
  owner: BankingOwner
  connections: BankConnection[]
  onClose: () => void
  onCreated: (value: BankConnection) => void
}) {
  const [number, setNumber] = useState("")
  const [name, setName] = useState("")
  const [url, setUrl] = useState("")
  const [login, setLogin] = useState("")
  const [step, setStep] = useState(0)
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [unconfirmed, setUnconfirmed] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  const lock = useRef(false)
  useEffect(() => {
    const current = new AbortController()
    controller.current = current
    const invalidate = () => {
      current.abort()
      setLogin("")
      setNumber("")
      setUrl("")
      setName("")
    }
    window.addEventListener(bankingInvalidationEvent, invalidate)
    return () => {
      current.abort()
      window.removeEventListener(bankingInvalidationEvent, invalidate)
    }
  }, [])
  const code = bankCode(number)
  const host = endpointHost(url)
  const form = {
    bank_id: code,
    bank_url: host ? new URL(url).href : url,
    name: name.trim() || host || "",
    user_id: login.trim(),
  }
  const issues = validateBankConnection(form)
  function identify(value: string) {
    setNumber(value)
    const next = bankCode(value)
    if (code === next) return
    const addresses = new Set(
      connections
        .filter((item) => item.bank_id === next && item.status === "connected" && endpointHost(item.bank_url))
        .map((item) => item.bank_url),
    )
    setUrl(addresses.size === 1 ? [...addresses][0] : "")
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (lock.current || !controller.current) return
    setSubmitted(true)
    if (!code || !host) return
    if (!step) {
      setStep(1)
      setSubmitted(false)
      return
    }
    if (Object.keys(issues).length) return
    const signal = controller.current.signal
    lock.current = true
    setBusy(true)
    setError("")
    let id = unconfirmed
    try {
      if (id === null) {
        await currentBankingOwner(userId, owner, signal)
        signal.throwIfAborted()
        id = ""
        const result = await bankingRequest<BankConnection>("/v1/banking/connections", {
          method: "POST",
          body: form,
          signal,
        })
        id = result.id
      }
      if (!id) {
        const current = await loadBankConnections(signal, () => currentBankingOwner(userId, owner, signal))
        const candidates = current.filter(
          (item) =>
            !connections.some((old) => old.id === item.id) &&
            item.bank_id === code &&
            item.bank_url === form.bank_url &&
            item.name === form.name &&
            item.user_id_hint === "••••" + (form.user_id.length > 4 ? form.user_id.slice(-2) : "") &&
            item.status === "draft",
        )
        if (candidates.length !== 1)
          throw Error("Kein eindeutiger neuer Zugang gefunden. Prüfe den Stand gleich noch einmal.")
        id = candidates[0].id
      }
      const saved = await readConnection(id, owner, signal)
      if (
        saved.bank_id !== code ||
        saved.bank_url !== form.bank_url ||
        saved.name !== form.name ||
        saved.status !== "draft"
      )
        throw Error("Der gespeicherte Zugang passt nicht zu den Eingaben. Prüfe die Bankzugänge.")
      onCreated(saved)
    } catch (cause) {
      if (signal.aborted) return
      setError(bankingError(cause))
      setUnconfirmed(
        id === "" && cause instanceof BankingApiError && cause.status < 500 && cause.status !== 408 ? null : id,
      )
    } finally {
      lock.current = false
      if (!signal.aborted) setBusy(false)
    }
  }
  const locked = busy || unconfirmed !== null
  function close() {
    controller.current?.abort()
    onClose()
  }
  return (
    <Drawer
      open
      swipeDirection="right"
      onOpenChange={(open, details) => {
        if (!open) {
          details.cancel()
          close()
        }
      }}
    >
      <DrawerContent className="h-dvh w-full max-w-full sm:w-[min(40rem,calc(100vw-3rem))]">
        <DrawerHeader className="border-b p-4 sm:p-6">
          <DrawerTitle>Bank hinzufügen</DrawerTitle>
          <DrawerDescription>Du gibst nur den Lesezugriff frei.</DrawerDescription>
          <BankProgress step={step} />
        </DrawerHeader>
        <form
          className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
          id="new-bank-connection"
          onSubmit={submit}
          noValidate
          autoComplete="off"
        >
          <FieldGroup>
            {error && (
              <Alert variant="destructive">
                <AlertTitle>Bankzugang nicht bestätigt</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {!step ? (
              <>
                <Field>
                  <FieldLabel htmlFor="connection-blz">Deutsche IBAN oder BLZ</FieldLabel>
                  <Input
                    id="connection-blz"
                    placeholder="DE… oder 8 Ziffern"
                    value={number}
                    maxLength={32}
                    onChange={(event) => identify(event.target.value)}
                  />
                  {submitted && !code && (
                    <FieldError>Prüfe die IBAN oder gib die achtstellige Bankleitzahl ein.</FieldError>
                  )}
                </Field>
                <Field>
                  <FieldLabel htmlFor="connection-url">FinTS-Adresse</FieldLabel>
                  <Input
                    id="connection-url"
                    type="url"
                    value={url}
                    placeholder="https://"
                    onChange={(event) => setUrl(event.target.value.trim())}
                    maxLength={2048}
                    autoCapitalize="none"
                    spellCheck={false}
                  />
                  <FieldDescription>
                    {url && connections.some((item) => item.bank_url === url && item.bank_id === code)
                      ? "Vorschlag aus deinen Bankzugängen. Prüfe die Adresse bei deiner Bank."
                      : "Suche in der Hilfe deiner Bank nach „FinTS PIN/TAN“ oder „HBCI-Server“. Die Login-Seite ist dafür ungeeignet."}
                  </FieldDescription>
                  {submitted && issues.bank_url && <FieldError>{issues.bank_url}</FieldError>}
                </Field>
                <Field>
                  <FieldLabel htmlFor="connection-name">Name des Zugangs (optional)</FieldLabel>
                  <Input
                    id="connection-name"
                    placeholder={host ?? "z. B. Geschäftskonto"}
                    value={name}
                    maxLength={200}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
              </>
            ) : (
              <>
                <Alert>
                  <AlertTitle className="break-all">{host}</AlertTitle>
                  <AlertDescription className="break-all">
                    {form.bank_url} · BLZ {code}
                  </AlertDescription>
                </Alert>
                <Field>
                  <FieldLabel htmlFor="connection-user">Onlinebanking-Kennung</FieldLabel>
                  <Input
                    id="connection-user"
                    autoFocus
                    autoCapitalize="none"
                    autoComplete="off"
                    disabled={locked}
                    value={login}
                    maxLength={128}
                    onChange={(event) => setLogin(event.target.value)}
                  />
                  {submitted && issues.user_id && <FieldError>{issues.user_id}</FieldError>}
                  <FieldDescription>
                    Bestätige die Adresse nur, wenn sie von deiner Bank stammt. Danach gibst du deine PIN ein.
                  </FieldDescription>
                </Field>
              </>
            )}
          </FieldGroup>
        </form>
        <DrawerFooter className="flex-row flex-wrap justify-end border-t p-4">
          <Button
            variant="outline"
            onClick={() => {
              if (step && !locked) {
                setStep(0)
                setError("")
                setSubmitted(false)
              } else close()
            }}
          >
            {step && !locked ? "Zurück" : "Schließen"}
          </Button>
          <Button form="new-bank-connection" type="submit" disabled={busy}>
            {busy
              ? "Bitte warten …"
              : unconfirmed !== null
                ? "Stand prüfen"
                : step
                  ? "Adresse bestätigen und weiter"
                  : "Weiter"}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  )
}
