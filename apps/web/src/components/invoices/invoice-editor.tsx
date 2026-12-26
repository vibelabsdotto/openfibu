"use client";

import { EMPTY, formatDate, formatMinor } from "@/lib/format";
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import Link from "@/lib/navigation";
import { ArrowRightIcon, CheckIcon, CopyIcon, SaveIcon } from "lucide-react";
import { useRemovalPending } from "@/components/removal/removal-workflow";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DrawerFooter } from "@/components/ui/drawer";
import { FieldGroup, FieldSet } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { useCompanyVat } from "@/lib/use-company-vat";
import { RelatedHints } from "@/components/bookkeeping/related-hints";
import { PillTabsContent } from "@/components/ui/pill-tabs";
import { InvoiceItemsFields } from "./invoice-fields";
import { contactRecipient, InvoiceRecipientFields } from "./invoice-recipient-fields";
import { InvoiceAttachments } from "./invoice-attachments";
import {
  InvoiceDocumentOptions,
  InvoiceFooterFields,
  InvoiceHeaderFields,
  InvoiceInformationFields,
} from "./invoice-document-fields";
import {
  changeTaxRegime,
  draftForm,
  draftPayload,
  isZeroTaxRegime,
  InvoiceFieldError,
  minorInput,
  duePreview,
  previewTotals,
  type DraftForm,
  type ItemForm,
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
  readAttempt,
  readConfirmedDraft,
  type DraftAttempt,
  type InvoiceOwner,
} from "@/lib/invoice-api";

import { contactsQuery, invoiceList, invoicesPath } from "@/lib/queries";
import { useResourceQuery } from "@/lib/resources";
import { invoiceDraftAhead, useAhead } from "@/lib/ahead";
import { claim, inOrder } from "@/lib/in-order";

/** `aside`: the draft is being saved and already shows in the list. */
export type EditorGuard = { dirty: boolean; locked: boolean; aside?: boolean };
export type InvoiceEditorView = "data" | "preview";
/** A new invoice starts with the VAT rule of the company; saved ones keep theirs. */
export function InvoiceEditor(props: Omit<Parameters<typeof InvoiceForm>[0], "smallBusiness">) {
  const { loading, smallBusiness } = useCompanyVat();
  if (!props.initial && loading)
    return <div role="status" aria-label="Rechnung wird vorbereitet" className="flex flex-col gap-4 p-4 sm:p-6"><Skeleton className="h-10 w-full" /><Skeleton className="h-40 w-full" /></div>;
  return <InvoiceForm {...props} smallBusiness={smallBusiness} />;
}

function InvoiceForm({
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
  smallBusiness,
}: {
  smallBusiness: boolean;
  initial?: Invoice;
  userId: string;
  owner: InvoiceOwner;
  onGuard: (guard: EditorGuard) => void;
  onClose: () => void;
  onSaved: (invoice: Invoice, stepped: boolean) => void;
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
  const [sendIntent, setSendIntent] = useState(false);
  const [recovery] = useState(() => {
    try {
      return { attempt: readAttempt(key), error: null };
    } catch (error) {
      return { attempt: null, error: invoiceError(error) };
    }
  });
  const [original] = useState(() =>
    !initial && smallBusiness ? changeTaxRegime(draftForm(), "small_business") : draftForm(initial));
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
  const contactList = useResourceQuery(contactsQuery(owner), invoiceError);
  const { data: contacts, error: contactsError } = contactList;
  // Newest issued invoice of the chosen customer, for "Positionen übernehmen".
  const issued = useResourceQuery(invoiceList(invoicesPath("invoice"), owner), invoiceError, {
    enabled: !!form.contact_id && (!initial?.status || initial.status === "draft"),
  });
  const { aside, start, done, failed, active, gone } = useAhead();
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
  const seller = sellers.find((contact) => contact.id === effectiveForm.seller_contact_id);
  const profileGaps = sellerProfileGaps(seller, sellers.length);
  // Only a suggestion; without it the editor works as before.
  const lastInvoice = issued.data?.find((row) => row.contact_id === form.contact_id && row.status !== "draft") ?? null;
  const showLastInvoice =
    !!lastInvoice && !disabled && form.items.every(isUntouchedItem);

  useEffect(() => {
    onGuard({ dirty, locked: busy || uncertain || attachmentsBusy, aside });
  }, [dirty, busy, uncertain, attachmentsBusy, aside, onGuard]);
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
    if (error) feedback.current?.focus();
  }, [error]);

  function remember(value: DraftAttempt | null) {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
    setAttempt(value);
  }
  async function confirm(value: DraftAttempt) {
    const saved = await readConfirmedDraft(value, userId);
    const stepped = active();
    done();
    remember(null);
    if (sendAfterSave.current && onSendRequested) {
      sendAfterSave.current = false;
      onSendRequested(saved);
      return;
    }
    onSaved(saved, stepped && !gone());
  }
  /** The row of the list with what is typed. */
  function draftRow(): Partial<Invoice> {
    const buyer = contacts?.find((contact) => contact.id === effectiveForm.contact_id);
    return {
      contact_id: effectiveForm.contact_id || null, recipient: effectiveForm.recipient, document_settings: settings,
      ...(buyer ? { buyer_name: buyer.display_name } : {}),
      issue_date: effectiveForm.issue_date || null, due_date: duePreview(effectiveForm), notes: effectiveForm.notes,
      ...(totals ? { net_total: Number(totals.net), tax_total: Number(totals.tax), gross_total: Number(totals.gross), remaining: Number(totals.gross) } : {}),
    };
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
    await inOrder(key, () => write(retry, repeatUpdate));
  }
  async function write(retry: boolean, repeatUpdate: boolean) {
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
        // The list shows the draft with the click; whatever fails from here on takes it back.
        if (!sendAfterSave.current)
          start(new AbortController(), [invoiceDraftAhead(owner, draftRow(), initial?.id)]);
        if (sessionStorage.getItem(key) !== null)
          throw new Error(
            "Der vorige Entwurf ist noch nicht bestätigt. Bitte schließen, neu öffnen und ihn zuerst prüfen.",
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
        claim(key);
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
          "Ob der Entwurf gespeichert wurde, ist unklar. Bitte den gespeicherten Stand prüfen.",
        );
      value = { ...value, id: initial?.id ?? result.id };
      remember(value);
      await confirm(value);
    } catch (error) {
      failed(invoiceError(error));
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
          // Without the form nobody could correct the input, so the request stays for the next opening.
          if (!gone()) remember(null);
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
        setSendIntent(false);
        void save();
      }}
      noValidate
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 sm:px-6">
        <FieldGroup className={view === "preview" ? "h-full gap-0" : undefined}>
          <div ref={feedback} tabIndex={-1} className="outline-none">
            {error && (
              <Alert variant="destructive">
                <AlertTitle>Entwurf nicht gespeichert</AlertTitle>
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
              <AlertTitle>Unklar, ob gespeichert wurde</AlertTitle>
              <AlertDescription>
                <p>
                  Prüf den gespeicherten Stand, bevor du weiterarbeitest. Bis
                  dahin bleiben die Eingaben gesperrt, ein zweiter Entwurf
                  entsteht nicht.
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
                    Gespeicherten Stand prüfen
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
                    Noch einmal speichern
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          )}
          {contactsError && (
            <Alert variant="destructive">
              <AlertTitle>Kontakte nicht geladen</AlertTitle>
              <AlertDescription className="flex flex-col items-start gap-2">
                <p>{contactsError}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={contactList.reload}
                >
                  Erneut laden
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {contacts && profileGaps.length > 0 && (
            <Alert role="note">
              <AlertTitle>
                {sellers.length ? "Firmenprofil unvollständig" : "Firmenprofil fehlt"}
              </AlertTitle>
              <AlertDescription>
                <p>
                  Speichern geht schon. Zum Ausstellen fehlen:{" "}
                  {profileGaps.join(", ")}.
                </p>
                <Link href="/settings/company" className="underline underline-offset-4">
                  Firmenprofil ergänzen
                </Link>
              </AlertDescription>
            </Alert>
          )}
          <RelatedHints owner={owner} issues={initial?.warning_issues} title="Vielleicht schon gebucht" />
          {!!initial?.letterhead_missing?.length && (
            <Alert role="note">
              <AlertTitle>Angaben für die Fußzeile fehlen</AlertTitle>
              <AlertDescription>
                <ul>{initial.letterhead_missing.map((entry) => <li key={entry.field}>{entry.message}</li>)}</ul>
                <Link href="/settings/company" className="underline underline-offset-4">
                  Unternehmen ergänzen
                </Link>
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
                homeCountry={contactRecipient(seller).country}
              />
              {showLastInvoice && lastInvoice && (
                <Alert role="note">
                  <CopyIcon />
                  <AlertTitle>
                    Letzte Rechnung {lastInvoice.number} vom {formatDate(lastInvoice.issue_date)}
                  </AlertTitle>
                  <AlertDescription className="flex flex-col items-start gap-2">
                    <p>
                      {lastInvoice.items.length === 1
                        ? "1 Position"
                        : `${lastInvoice.items.length} Positionen`}
                      {lastInvoice.net_total != null
                        ? `, ${formatMinor(lastInvoice.net_total, lastInvoice.document_settings?.currency ?? "EUR")} netto`
                        : ""}
                      {lastInvoice.document_settings?.discount || lastInvoice.items.some((item) => item.discount)
                        ? ", Rabatte werden mit übernommen"
                        : ""}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setForm((current) => ({
                          ...current,
                          items: lastInvoice.items.map((item) => ({
                            ...copyItem(item),
                            ...(isZeroTaxRegime(current.document_settings) ? { tax_rate: "0" } : {}),
                          })),
                          // Same totals as the last invoice: its total discount comes along.
                          document_settings: lastInvoice.document_settings?.discount
                            ? { ...current.document_settings, discount: structuredClone(lastInvoice.document_settings.discount) }
                            : current.document_settings,
                        }))
                      }
                    >
                      Positionen übernehmen
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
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
                    ? formatMinor(totals.subtotal, currency)
                    : EMPTY}
                </dd>
                {totals && totals.discount > BigInt(0) && (
                  <>
                    <dt className="text-muted-foreground">Gesamtrabatt</dt>
                    <dd className="text-right">
                      −{formatMinor(totals.discount, currency)}
                    </dd>
                  </>
                )}
                <dt className="text-muted-foreground">Nettobetrag</dt>
                <dd className="text-right">
                  {totals
                    ? formatMinor(totals.net, currency)
                    : EMPTY}
                </dd>
                {totals ? (
                  taxGroups.map((group) => (
                    <Fragment key={group.rate}>
                      <dt className="text-muted-foreground">
                        Umsatzsteuer {group.rate} %
                      </dt>
                      <dd className="text-right">
                        {formatMinor(group.tax, currency)}
                      </dd>
                    </Fragment>
                  ))
                ) : (
                  <>
                    <dt className="text-muted-foreground">Umsatzsteuer</dt>
                    <dd className="text-right">–</dd>
                  </>
                )}
                <dt className="font-medium">Gesamtbetrag</dt>
                <dd className="text-right font-semibold">
                  {totals
                    ? formatMinor(totals.gross, currency)
                    : EMPTY}
                </dd>
              </dl>
              <Separator />
              <InvoiceHeaderFields
                form={form}
                onChange={setForm}
                issues={issues}
                disabled={disabled}
              />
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
                buyerCountry={(form.recipient ?? contactRecipient(buyers.find((buyer) => buyer.id === form.contact_id))).country}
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
      <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
        {footerActions}
        <Button
          type="button"
          variant="outline"
          disabled={disabled || attachmentsBusy}
          onClick={onClose}
        >
          Abbrechen
        </Button>
        <Button
          type="submit"
          variant={onSendRequested ? "outline" : "default"}
          disabled={disabled || attachmentsBusy}
        >
          {busy && !sendIntent ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SaveIcon data-icon="inline-start" />
          )}
          Entwurf speichern
        </Button>
        {onSendRequested && (
          <Button
            type="button"
            disabled={disabled || attachmentsBusy || busy}
            onClick={() => {
              sendAfterSave.current = true;
              setSendIntent(true);
              void save();
            }}
          >
            Weiter zum Ausstellen
            {busy && sendIntent ? (
              <Spinner data-icon="inline-end" />
            ) : (
              <ArrowRightIcon data-icon="inline-end" />
            )}
          </Button>
        )}
      </DrawerFooter>
    </form>
  );
}

/** A new, untouched item: no text and no price yet (suggested quantity/rate may be set). */
function isUntouchedItem(item: ItemForm) {
  return !item.name?.trim() && !item.description.trim() && !item.price.trim() &&
    !item.article_id && !item.discount;
}

/** Copy the item content of an issued invoice, including its discount; periods stay behind. */
function copyItem(item: Invoice["items"][number]): ItemForm {
  return {
    key: crypto.randomUUID(),
    article_id: item.article_id,
    name: item.name ?? "",
    discount: item.discount == null ? null : structuredClone(item.discount),
    description: item.description ?? "",
    quantity: item.quantity == null ? "1" : String(item.quantity),
    unit: item.unit ?? "",
    price: minorInput(item.net_price),
    tax_rate: item.tax_rate == null ? "19" : String(Number(item.tax_rate)),
    service_period_start: "",
    service_period_end: "",
    tax_exemption_reason: "",
  };
}

/** Required seller fields (same list the API checks on issuing). */
function sellerProfileGaps(seller: InvoiceContact | undefined, count: number) {
  if (!count) return ["Firmenprofil mit Name, Anschrift und Steuernummer"];
  if (!seller) return [];
  const details = seller.company_details ?? {};
  const address =
    seller.addresses?.find((entry) => entry.kind === "billing") ?? seller.addresses?.[0];
  const text = (value: unknown) => typeof value === "string" && value.trim() !== "";
  return [
    !text(details.legal_name) && !text(seller.display_name) ? "Name" : null,
    !text(address?.street) ? "Straße" : null,
    !text(address?.zip) ? "PLZ" : null,
    !text(address?.city) ? "Ort" : null,
    !text(address?.country) ? "Land" : null,
    !text(details.tax_number) && !text(details.tax_id) ? "Steuernummer oder USt-IdNr." : null,
  ].filter((gap): gap is string => !!gap);
}
