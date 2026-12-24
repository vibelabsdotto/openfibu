"use client"

import { useEffect, useMemo, useState } from "react"
import { SaveIcon } from "lucide-react"
import { formatMinor, EMPTY } from "@/lib/format"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { DrawerFooter } from "@/components/ui/drawer"
import {
  FieldDescription,
  FieldGroup,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { PillTabsContent } from "@/components/ui/pill-tabs"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useCompanyVat } from "@/lib/use-company-vat"
import { useSession } from "@/lib/use-session"
import { clearlyRejected, loadContacts, useInvoiceOwner } from "@/lib/invoice-api"
import {
  previewTotals,
  type DraftForm,
  type FieldIssue,
  type InvoiceContact,
} from "@/lib/invoices"
import {
  confirmQuoteUpdate,
  createQuote,
  loadQuote,
  QuoteApiError,
  quoteError,
  quoteForm,
  quoteInputFromForm,
  quotePayload,
  quoteReadbackIssues,
  updateQuote,
  type Quote,
  type QuoteForm,
  type QuoteInput,
} from "@/lib/quotes"
import {
  ContactPicker,
  InvoiceInput,
  InvoiceItemsFields,
  InvoiceTextarea,
  PaymentFields,
} from "./invoice-fields"
import { InvoiceFooterFields, InvoiceHeaderFields } from "./invoice-document-fields"
import { QuotePreview } from "./invoice-preview"

function formSnapshot(form: QuoteForm) {
  return JSON.stringify(form, (key, value) => (key === "key" ? undefined : value))
}

/**
 * Quote editor on the shared invoice fields. With `initial` it renders inside
 * the invoice drawer's PillTabs root and fills its "data" and "preview" panels;
 * without `initial` (new quote) it renders the form only.
 */
export function QuoteEditor(props: Omit<Parameters<typeof QuoteFields>[0], "smallBusiness">) {
  const { loading, smallBusiness } = useCompanyVat()
  if (!props.initial && loading)
    return <div role="status" aria-label="Angebot wird vorbereitet" className="flex flex-col gap-4 p-4 sm:p-6"><Skeleton className="h-10 w-full" /><Skeleton className="h-40 w-full" /></div>
  return <QuoteFields {...props} smallBusiness={smallBusiness} />
}

function QuoteFields({
  smallBusiness,
  initial,
  today,
  onSaved,
  onCancel,
}: {
  smallBusiness: boolean
  initial?: Quote
  today: string
  onSaved: (quote: Quote) => void
  onCancel: () => void
}) {
  const [contacts, setContacts] = useState<InvoiceContact[] | null>(null)
  const [contactsError, setContactsError] = useState<string | null>(null)
  const [contactsRevision, setContactsRevision] = useState(0)
  const [start, setStart] = useState(() => quoteForm(initial, today, smallBusiness))
  const [form, setForm] = useState<QuoteForm>(start)
  const [issues, setIssues] = useState<FieldIssue[]>([])
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // After a first create, further saves update the same quote instead of creating another.
  const [savedId, setSavedId] = useState<string | null>(initial?.id ?? null)
  // Content edits name the draft_version they were based on.
  const [version, setVersion] = useState<number | null>(initial?.draft_version ?? null)
  // One retry key per opening; renewed only after a confirmed or clearly rejected create.
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID())
  // Unclear outcome: the sent request stays frozen, so a retry cannot create a second quote.
  const [pending, setPending] = useState<{ input: QuoteInput; version: number | null } | null>(null)
  const [conflict, setConflict] = useState(false)
  const [reloading, setReloading] = useState(false)
  const locked = saving || reloading || pending !== null
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const dirty = useMemo(() => formSnapshot(form) !== formSnapshot(start), [form, start])

  const session = useSession()
  const sessionUserId = (session.data?.user as { id?: string } | undefined)?.id ?? ""
  const { owner } = useInvoiceOwner(sessionUserId)

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    loadContacts(controller.signal)
      .then((loaded) => {
        if (!active) return
        setContacts(loaded)
        setContactsError(null)
      })
      .catch((error: unknown) => {
        if (!active) return
        setContactsError(
          error instanceof Error
            ? error.message
            : "Die Kontaktliste konnte nicht geladen werden.",
        )
      })
      .finally(() => clearTimeout(timeout))
    return () => {
      active = false
      controller.abort()
      clearTimeout(timeout)
    }
  }, [contactsRevision])

  useEffect(() => {
    if (!dirty && !saving) return
    const guard = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [dirty, saving])

  const settings = form.document_settings
  const totals = useMemo(
    () => previewTotals(form.items, form.document_settings),
    [form.items, form.document_settings],
  )
  // Live preview body; null while the form has errors (they are listed instead).
  const preview = useMemo(() => {
    const { input, issues: found } = quoteInputFromForm(form)
    return {
      body: input
        ? JSON.stringify({ ...quotePayload(input), ...(savedId ? { invoice_id: savedId } : {}) })
        : null,
      fields: found,
    }
  }, [form, savedId])

  function update(next: QuoteForm) {
    setForm(next)
    // After a failed save, errors clear live as soon as a field is valid.
    if (issues.length) setIssues(quoteInputFromForm(next).issues)
  }
  // The shared document fields return a DraftForm; keep the quote-only date.
  const updateDraft = (next: DraftForm) => update({ ...next, valid_until: form.valid_until })

  function requestCancel() {
    if (saving) return
    if (dirty) setConfirmDiscard(true)
    else onCancel()
  }

  async function save() {
    if (saving || reloading) return
    let input: QuoteInput
    if (pending) input = pending.input
    else {
      const checked = quoteInputFromForm(form)
      setIssues(checked.issues)
      if (!checked.input) {
        setFormError("Korrigiere die markierten Felder und speichere erneut.")
        return
      }
      input = checked.input
    }
    const id = savedId
    const base = pending ? pending.version : version
    if (id && base == null) {
      setFormError("Die Version des Angebots fehlt. Schließe den Editor und öffne das Angebot neu.")
      return
    }
    setSaving(true)
    setFormError(null)
    setConflict(false)
    try {
      const saved = !id
        ? await createQuote(input, requestKey)
        : pending
          ? await confirmQuoteUpdate(id, input, base!)
          : await updateQuote(id, input, base!)
      setPending(null)
      setSavedId(saved.id)
      setVersion(saved.draft_version ?? null)
      setRequestKey(crypto.randomUUID())
      const differs = quoteReadbackIssues(saved, input)
      if (differs.length) {
        setFormError(
          `Gespeichert, aber diese Angaben weichen vom Gesendeten ab: ${differs.join(", ")}. Prüf sie und speichere erneut.`,
        )
        return
      }
      onSaved(saved)
    } catch (error) {
      if (clearlyRejected(error)) {
        // The server wrote nothing; the inputs stay for a corrected save.
        const code = error instanceof QuoteApiError ? error.code : ""
        setPending(null)
        if (!id && code !== "idempotency_conflict") setRequestKey(crypto.randomUUID())
        setConflict(code === "draft_version_conflict")
        setFormError(quoteError(error))
      } else {
        // Lost answer, timeout or 5xx: keep key and body, settle by retry or re-read.
        setPending({ input, version: base })
      }
    } finally {
      setSaving(false)
    }
  }

  function reload() {
    if (!savedId || saving || reloading) return
    setReloading(true)
    loadQuote(savedId)
      .then((fresh) => {
        if (fresh.status !== "draft") {
          setFormError("Das Angebot ist kein Entwurf mehr und kann hier nicht bearbeitet werden.")
          return
        }
        const next = quoteForm(fresh, today)
        setStart(next)
        setForm(next)
        setVersion(fresh.draft_version ?? null)
        setIssues([])
        setConflict(false)
        setFormError(null)
      })
      .catch((error: unknown) => setFormError(quoteError(error)))
      .finally(() => setReloading(false))
  }

  const fields = (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6">
      <FieldSet disabled={locked} className="@container/quote min-w-0">
        <FieldLegend>Angebotsdaten</FieldLegend>
        <FieldGroup>
          {contactsError ? (
            <Alert variant="destructive">
              <AlertTitle>Kontakte nicht geladen</AlertTitle>
              <AlertDescription>
                {contactsError}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setContactsError(null)
                    setContacts(null)
                    setContactsRevision((value) => value + 1)
                  }}
                >
                  Erneut laden
                </Button>
              </AlertDescription>
            </Alert>
          ) : contacts == null ? (
            <div role="status" aria-label="Kontakte werden geladen">
              <Skeleton className="h-14 w-full" />
            </div>
          ) : (
            <ContactPicker
              path="contact_id"
              label="Kunde, optional"
              contacts={contacts}
              value={form.contact_id}
              onValue={(contact_id) => update({ ...form, contact_id })}
              issues={issues}
              disabled={locked}
            />
          )}
          <div className="grid items-start gap-4 @lg/quote:grid-cols-2">
            <InvoiceInput
              path="issue_date"
              label="Angebotsdatum"
              type="date"
              max="9999-12-31"
              value={form.issue_date}
              onValue={(issue_date) => update({ ...form, issue_date })}
              issues={issues}
              disabled={locked}
            />
            <InvoiceInput
              path="valid_until"
              label="Gültig bis, optional"
              type="date"
              max="9999-12-31"
              min={form.issue_date || undefined}
              value={form.valid_until}
              onValue={(valid_until) => update({ ...form, valid_until })}
              issues={issues}
              disabled={locked}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <InvoiceInput
              path="delivery_date"
              label="Leistungsdatum, optional"
              type="date"
              max="9999-12-31"
              value={form.delivery_date}
              onValue={(delivery_date) => update({ ...form, delivery_date })}
              issues={issues}
              disabled={locked}
            />
            <FieldDescription>
              Gilt für alle Positionen ohne eigenen Leistungszeitraum.
            </FieldDescription>
          </div>
          {/* The due date follows from the later invoice date, so no preview here. */}
          <PaymentFields
            form={form}
            showDuePreview={false}
            onChange={(next) =>
              update({
                ...form,
                terms_kind: next.terms_kind,
                terms_days: next.terms_days,
                terms_due: next.terms_due,
                terms_text: next.terms_text,
              })
            }
            issues={issues}
            disabled={locked}
          />
        </FieldGroup>
      </FieldSet>
      <InvoiceHeaderFields form={form} onChange={updateDraft} issues={issues} disabled={locked} />
      <InvoiceItemsFields
        items={form.items}
        onChange={(items) => update({ ...form, items })}
        issues={issues}
        disabled={locked}
        settings={settings}
        discount={settings.discount}
        onDiscountChange={(discount) =>
          update({ ...form, document_settings: { ...settings, discount } })
        }
      />
      <dl
        aria-label="Summenvorschau"
        className="ml-auto grid w-full max-w-sm grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 text-sm tabular-nums"
      >
        {totals && totals.discount > BigInt(0) && (
          <>
            <dt className="text-muted-foreground">Zwischensumme netto</dt>
            <dd className="text-right">{formatMinor(totals.subtotal)}</dd>
            <dt className="text-muted-foreground">Gesamtrabatt</dt>
            <dd className="text-right">−{formatMinor(totals.discount)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Nettobetrag</dt>
        <dd className="text-right">{totals ? formatMinor(totals.net) : EMPTY}</dd>
        <dt className="text-muted-foreground">Umsatzsteuer</dt>
        <dd className="text-right">{totals ? formatMinor(totals.tax) : EMPTY}</dd>
        <dt className="font-medium">Gesamtbetrag</dt>
        <dd className="text-right font-semibold">
          {totals ? formatMinor(totals.gross) : EMPTY}
        </dd>
      </dl>
      <FieldGroup className="gap-2">
        <InvoiceTextarea
          path="notes"
          label="Zusatztext, optional"
          rows={3}
          maxLength={4000}
          value={form.notes}
          onValue={(notes) => update({ ...form, notes })}
          issues={issues}
          disabled={locked}
        />
        <FieldDescription>Erscheint im PDF unter den Positionen.</FieldDescription>
      </FieldGroup>
      <InvoiceFooterFields form={form} onChange={updateDraft} issues={issues} disabled={locked} />
      {pending && (
        <Alert>
          <AlertTitle>Ergebnis unklar</AlertTitle>
          <AlertDescription>
            Die Antwort ist nicht angekommen. Ob das Angebot gespeichert wurde, ist nicht bestätigt.
            „Erneut prüfen“ sendet denselben Stand noch einmal und legt kein zweites Angebot an.
          </AlertDescription>
        </Alert>
      )}
      {formError && (
        <Alert variant="destructive">
          <AlertTitle>Angebot nicht gespeichert</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2 [&_p:not(:last-child)]:mb-0">
            <p>{formError}</p>
            {conflict && savedId && (
              <>
                <p>Neu laden ersetzt deine Eingaben durch die gespeicherte Fassung.</p>
                <Button type="button" variant="outline" size="sm" disabled={reloading} onClick={reload}>
                  {reloading && <Spinner data-icon="inline-start" />}
                  Neu laden
                </Button>
              </>
            )}
          </AlertDescription>
        </Alert>
      )}
    </div>
  )

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {initial ? (
        <>
          <PillTabsContent value="data" keepMounted className="flex flex-col">
            {fields}
          </PillTabsContent>
          <PillTabsContent value="preview" className="flex flex-col overflow-y-auto">
            {owner ? (
              <QuotePreview
                body={preview.body}
                fields={preview.fields}
                userId={owner.userId}
                owner={owner}
              />
            ) : (
              <div role="status" aria-label="Vorschau wird geladen" className="p-4 sm:p-6">
                <Skeleton className="h-96 w-full" />
              </div>
            )}
          </PillTabsContent>
        </>
      ) : (
        fields
      )}
      <Separator />
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
        <Button type="button" variant="outline" disabled={saving} onClick={requestCancel}>
          Abbrechen
        </Button>
        <Button type="submit" disabled={saving || reloading}>
          {saving ? <Spinner data-icon="inline-start" /> : <SaveIcon data-icon="inline-start" />}
          {pending ? "Erneut prüfen" : "Angebot speichern"}
        </Button>
      </DrawerFooter>
      <AlertDialog
        open={confirmDiscard}
        onOpenChange={(next) => {
          if (!next) setConfirmDiscard(false)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Änderungen verwerfen?</AlertDialogTitle>
            <AlertDialogDescription>
              {initial
                ? "Deine Änderungen am Angebot gehen verloren."
                : "Das neue Angebot wird nicht angelegt."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setConfirmDiscard(false)
                onCancel()
              }}
            >
              Verwerfen
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  )
}
