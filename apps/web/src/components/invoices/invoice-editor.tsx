"use client";

import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CheckIcon, SaveIcon, SendIcon } from "lucide-react";
import { useRemovalPending } from "@/components/removal/removal-workflow";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DrawerFooter } from "@/components/ui/drawer";
import { FieldGroup, FieldSet } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { PillTabsContent } from "@/components/ui/pill-tabs";
import { InvoiceItemsFields } from "./invoice-fields";
import { InvoiceRecipientFields } from "./invoice-recipient-fields";
import { InvoiceAttachments } from "./invoice-attachments";
import {
  InvoiceDocumentOptions,
  InvoiceFooterFields,
  InvoiceHeaderFields,
  InvoiceInformationFields,
} from "./invoice-document-fields";
import {
  draftForm,
  draftPayload,
  formatMoney,
  InvoiceFieldError,
  previewTotals,
  type DraftForm,
  type FieldIssue,
  type Invoice,
  type InvoiceContact,
} from "@/lib/invoices";
import {
  currentInvoiceOwner,
  intentKey,
  InvoiceApiError,
  invoiceError,
  invoiceRequest,
  loadContacts,
  readAttempt,
  readConfirmedDraft,
  type DraftAttempt,
  type InvoiceOwner,
} from "@/lib/invoice-api";

export type EditorGuard = { dirty: boolean; locked: boolean };
export type InvoiceEditorView = "data" | "preview";
export function InvoiceEditor({
  initial,
  userId,
  owner,
  onGuard,
  onClose,
  onSaved,
  view = "data",
  renderPreview,
  onShowData,
  onViewChange,
  footerActions,
  onSendRequested,
}: {
  initial?: Invoice;
  userId: string;
  owner: InvoiceOwner;
  onGuard: (guard: EditorGuard) => void;
  onClose: () => void;
  onSaved: (invoice: Invoice) => void;
  view?: InvoiceEditorView;
  onViewChange?: (view: InvoiceEditorView) => void;
  renderPreview?: (form: DraftForm, contacts: InvoiceContact[]) => ReactNode;
  onShowData?: () => void;
  footerActions?: ReactNode;
  onSendRequested?: (invoice: Invoice) => void;
}) {
  const key = intentKey(userId, initial?.id);
  const removalPending = useRemovalPending("invoices", owner);
  // „Abschicken“ speichert zuerst; der Drawer behält danach dieselbe
  // Rechnung offen und öffnet den Versand-Dialog.
  const sendAfterSave = useRef(false);
  const [recovery] = useState(() => {
    try {
      return { attempt: readAttempt(key), error: null };
    } catch (error) {
      return { attempt: null, error: invoiceError(error) };
    }
  });
  const [original] = useState(() => draftForm(initial));
  const [form, setForm] = useState(recovery.attempt?.form ?? original);
  const [attempt, setAttempt] = useState(recovery.attempt);
  const [error, setError] = useState<string | null>(recovery.error);
  // Saved completeness notices concern finalization, not draft editing.
  const [issues, setIssues] = useState<FieldIssue[]>([]);
  const [busy, setBusy] = useState(false);
  const [attachmentsBusy, setAttachmentsBusy] = useState(false);
  const attachmentLock = useRef(false);
  const onAttachmentsBusy = useCallback((value: boolean) => {
    attachmentLock.current = value;
    setAttachmentsBusy(value);
  }, []);
  const [contacts, setContacts] = useState<InvoiceContact[] | null>(null);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const lock = useRef(false);
  const feedback = useRef<HTMLDivElement>(null);
  const dirty = JSON.stringify(form) !== JSON.stringify(original);
  const uncertain = !!attempt || !!recovery.error;
  const disabled = busy || uncertain || removalPending || !!initial?.archived;
  const settings = form.document_settings ?? {};
  const currency = settings.currency ?? "EUR";
  const totals = previewTotals(form.items, settings);
  // Keep the shared calculator's full discount allocation, but isolate one tax rate for display.
  const taxGroups = totals
    ? [...new Set(form.items.map((item) => item.tax_rate))]
        .sort((a, b) => Number(a) - Number(b))
        .map((rate) => ({
          rate,
          tax:
            previewTotals(
              form.items.map((item) => ({
                ...item,
                tax_rate: item.tax_rate === rate ? rate : "0",
              })),
              { ...settings, tax_regime: "domestic" },
            )?.tax ?? BigInt(0),
        }))
    : [];
  const buyers =
    contacts?.filter((contact) => contact.types.includes("customer")) ?? [];
  const sellers =
    contacts?.filter(
      (contact) =>
        contact.types.includes("own") && contact.entity_type === "company",
    ) ?? [];
  const effectiveForm = !form.seller_contact_id && sellers.length === 1
    ? { ...form, seller_contact_id: sellers[0].id }
    : form;

  useEffect(() => {
    onGuard({ dirty, locked: busy || uncertain || attachmentsBusy });
  }, [dirty, busy, uncertain, attachmentsBusy, onGuard]);
  useEffect(() => {
    if (!dirty && !uncertain && !busy && !attachmentsBusy) return;
    const prevent = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty, uncertain, busy, attachmentsBusy]);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let active = true;
    loadContacts(controller.signal)
      .then((value) => {
        if (active) {
          setContacts(value);
          setContactsError(null);
        }
      })
      .catch((error) => {
        if (active) setContactsError(invoiceError(error));
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [revision]);
  useEffect(() => {
    if (error) feedback.current?.focus();
  }, [error]);

  function remember(value: DraftAttempt | null) {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
    setAttempt(value);
  }
  async function confirm(value: DraftAttempt) {
    const saved = await readConfirmedDraft(value, userId);
    remember(null);
    if (sendAfterSave.current && onSendRequested) {
      sendAfterSave.current = false;
      onSendRequested(saved);
      return;
    }
    onSaved(saved);
  }
  async function save(retry = false, repeatUpdate = false) {
    if (
      initial?.archived ||
      lock.current ||
      attachmentLock.current ||
      recovery.error ||
      (uncertain && !retry) ||
      (retry && !attempt)
    )
      return;
    lock.current = true;
    setBusy(true);
    setError(null);
    setIssues([]);
    let sent = false,
      responded = false;
    try {
      let value = attempt;
      if (!value) {
        const body = draftPayload(effectiveForm);
        if (
          initial &&
          (!Number.isSafeInteger(initial.draft_version) ||
            initial.archived || initial.status !== "draft")
        )
          throw new Error(
            "Aktuelle Entwurfsversion fehlt. Bitte den Drawer schließen und die Rechnung neu öffnen.",
          );
        await currentInvoiceOwner(userId, owner);
        value = {
          owner,
          form: effectiveForm,
          method: initial ? "PUT" : "POST",
          ...(initial ? { id: initial.id } : {}),
          body: {
            ...body,
            ...(initial
              ? { expected_version: initial.draft_version }
              : {
                  document_type: "invoice",
                  idempotency_key: crypto.randomUUID(),
                }),
          },
        };
        remember(value);
      }
      await currentInvoiceOwner(userId, value.owner);
      if (retry && value.id && !repeatUpdate) {
        await confirm(value);
        return;
      }
      if (repeatUpdate) {
        if (value.method !== "PUT" || !value.id) return;
        const current = await invoiceRequest<Invoice>(
          `/v1/invoices/${encodeURIComponent(value.id)}`,
        );
        if (
          current.draft_version !== value.body.expected_version ||
          current.archived || current.status !== "draft"
        ) {
          await confirm(value);
          return;
        }
      }
      sent = true;
      const result = await invoiceRequest<Invoice>(
        initial
          ? `/v1/invoices/${encodeURIComponent(initial.id)}`
          : "/v1/invoices",
        { method: value.method, body: value.body },
      );
      responded = true;
      if (typeof result.id !== "string" || !result.id)
        throw new Error(
          "Die Antwort enthält keine Rechnungs-ID. Bitte denselben Auftrag prüfen.",
        );
      value = { ...value, id: initial?.id ?? result.id };
      remember(value);
      await confirm(value);
    } catch (error) {
      sendAfterSave.current = false;
      onViewChange?.("data");
      onShowData?.();
      if (
        error instanceof InvoiceApiError ||
        error instanceof InvoiceFieldError
      )
        setIssues(error.fields);
      if (
        !retry &&
        sent &&
        !responded &&
        error instanceof InvoiceApiError &&
        [400, 401, 403, 404, 409, 422].includes(error.status)
      ) {
        try {
          await currentInvoiceOwner(userId, owner);
          remember(null);
        } catch {
          /* Keep the original account-bound request for recovery. */
        }
      }
      setError(invoiceError(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      noValidate
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 sm:px-6">
        <FieldGroup className={view === "preview" ? "h-full gap-0" : undefined}>
          <div ref={feedback} tabIndex={-1} className="outline-none">
            {error && (
              <Alert variant="destructive">
                <AlertTitle>Entwurf noch nicht bestätigt</AlertTitle>
                <AlertDescription>
                  {error}
                  {issues.length > 0 && (
                    <ul className="list-disc pl-4">
                      {issues.map((issue, i) => (
                        <li key={`${issue.path}:${i}`}>
                          {issue.path.startsWith("items.")
                            ? `Position ${Number(issue.path.split(".")[1]) + 1}: `
                            : ""}
                          {issue.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </AlertDescription>
              </Alert>
            )}
          </div>
          {uncertain && (
            <Alert>
              <AlertTitle>Offenen Speicherauftrag prüfen</AlertTitle>
              <AlertDescription>
                <p>
                  Eingaben bleiben bis zur Bestätigung gesperrt. Der
                  unveränderte Auftrag ist in diesem Browser-Tab gesichert. Es
                  wird kein neuer Entwurf angelegt.
                </p>
                {attempt && (
                  <Button
                    type="button"
                    variant="outline"
                    className="mt-2 h-auto whitespace-normal"
                    disabled={busy}
                    onClick={() => void save(true)}
                  >
                    <CheckIcon data-icon="inline-start" />
                    {attempt.id
                      ? "Gespeicherten Entwurf erneut lesen"
                      : "Anlage mit demselben Schlüssel prüfen"}
                  </Button>
                )}
                {attempt?.method === "PUT" && (
                  <Button
                    type="button"
                    variant="outline"
                    className="mt-2 h-auto whitespace-normal"
                    disabled={busy}
                    onClick={() => void save(true, true)}
                  >
                    Unveränderten Speicherauftrag erneut senden
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {contactsError && (
            <Alert variant="destructive">
              <AlertTitle>Kontakte nicht geladen</AlertTitle>
              <AlertDescription>
                {contactsError}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setRevision((value) => value + 1)}
                >
                  Erneut laden
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {contacts && !sellers.length && (
            <Alert>
              <AlertTitle>Eigene Firma noch nicht eingerichtet</AlertTitle>
              <AlertDescription>
                Du kannst den Entwurf speichern. Vor dem Ausstellen muss die
                eigene Firma vollständig eingerichtet sein.
              </AlertDescription>
            </Alert>
          )}
          <PillTabsContent value="data" keepMounted hidden={view === "preview"}>
            <FieldSet
              disabled={disabled || attachmentsBusy}
              className="min-w-0 gap-7"
            >
              <InvoiceRecipientFields
                form={form}
                onChange={setForm}
                contacts={buyers}
                issues={issues}
                disabled={disabled}
                loading={!contacts}
              />
              <Separator />
              <InvoiceInformationFields
                form={form}
                onChange={setForm}
                issues={issues}
                disabled={disabled}
                number={
                  initial?.status === "draft" ? undefined : initial?.number
                }
              />
              <Separator />
              <InvoiceHeaderFields
                form={form}
                onChange={setForm}
                issues={issues}
                disabled={disabled}
              />
              <Separator />
              <InvoiceItemsFields
                items={form.items}
                onChange={(items) => setForm({ ...form, items })}
                issues={issues}
                disabled={disabled}
                settings={settings}
                discount={settings.discount}
                onDiscountChange={(discount) =>
                  setForm({
                    ...form,
                    document_settings: { ...settings, discount },
                  })
                }
              />
              <dl
                aria-label="Summenvorschau"
                className="ml-auto grid w-full max-w-sm grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 text-sm tabular-nums"
              >
                <dt className="text-muted-foreground">Zwischensumme netto</dt>
                <dd className="text-right">
                  {totals
                    ? formatMoney(totals.subtotal, currency)
                    : "Noch unvollständig"}
                </dd>
                {totals && totals.discount > BigInt(0) && (
                  <>
                    <dt className="text-muted-foreground">Gesamtrabatt</dt>
                    <dd className="text-right">
                      −{formatMoney(totals.discount, currency)}
                    </dd>
                  </>
                )}
                <dt className="text-muted-foreground">Nettobetrag</dt>
                <dd className="text-right">
                  {totals
                    ? formatMoney(totals.net, currency)
                    : "Noch unvollständig"}
                </dd>
                {totals ? (
                  taxGroups.map((group) => (
                    <Fragment key={group.rate}>
                      <dt className="text-muted-foreground">
                        Umsatzsteuer {group.rate} %
                      </dt>
                      <dd className="text-right">
                        {formatMoney(group.tax, currency)}
                      </dd>
                    </Fragment>
                  ))
                ) : (
                  <>
                    <dt className="text-muted-foreground">Umsatzsteuer</dt>
                    <dd className="text-right">Noch unvollständig</dd>
                  </>
                )}
                <dt className="font-medium">Gesamtbetrag</dt>
                <dd className="text-right font-semibold">
                  {totals
                    ? formatMoney(totals.gross, currency)
                    : "Noch unvollständig"}
                </dd>
              </dl>
              <Separator />
              <InvoiceFooterFields
                form={form}
                onChange={setForm}
                issues={issues}
                disabled={disabled}
              />
              <Separator />
              <InvoiceDocumentOptions
                form={form}
                onChange={setForm}
                issues={issues}
                disabled={disabled}
                sellers={sellers}
                loading={!contacts}
              />
              <Separator />
              <InvoiceAttachments
                value={form.document_ids ?? []}
                onChange={(document_ids) =>
                  setForm((current) => ({ ...current, document_ids }))
                }
                userId={userId}
                owner={owner}
                disabled={disabled}
                onBusyChange={onAttachmentsBusy}
              />
            </FieldSet>
          </PillTabsContent>
          <PillTabsContent
            value="preview"
            hidden={view !== "preview"}
            className="flex min-h-0 flex-1 flex-col"
          >
            {renderPreview ? (
              renderPreview(effectiveForm, contacts ?? [])
            ) : (
              <p className="text-sm text-muted-foreground">
                Vorschau nicht verfügbar.
              </p>
            )}
          </PillTabsContent>
        </FieldGroup>
      </div>
      <Separator />
      <DrawerFooter className="gap-3 p-4 sm:px-6">
        <p className="text-sm text-muted-foreground">
          {onSendRequested ? "Beim Ausstellen wählst du PDF, XRechnung oder für unterstützte Inlandsfälle ZUGFeRD mit eingebettetem XML." : "Zuerst den Entwurf speichern. Beim anschließenden Ausstellen wählst du PDF, XRechnung oder für unterstützte Inlandsfälle ZUGFeRD mit eingebettetem XML."}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          {footerActions}
          <Button
            type="button"
            variant="outline"
            disabled={disabled || attachmentsBusy}
            onClick={onClose}
          >
            Abbrechen
          </Button>
          {onSendRequested && (
            <Button
              type="button"
              disabled={disabled || attachmentsBusy || busy}
              onClick={() => {
                sendAfterSave.current = true;
                void save();
              }}
            >
              {busy ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
              Ausstellen / senden
            </Button>
          )}
          <Button
            type="submit"
            disabled={disabled || attachmentsBusy}
          >
            {busy ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SaveIcon data-icon="inline-start" />
            )}
            Entwurf speichern
          </Button>
        </div>
      </DrawerFooter>
    </form>
  );
}
