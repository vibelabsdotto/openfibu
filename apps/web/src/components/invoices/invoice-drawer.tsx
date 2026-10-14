"use client";

import { useEffect, useRef, useState } from "react";
import { BellRingIcon, ChevronDownIcon, DownloadIcon, FileIcon, PencilIcon, SendIcon, Trash2Icon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { RemovalDeleteAction } from "@/components/removal/removal-workflow";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "@/components/ui/toast";
import { InvoiceOptionalSection } from "./invoice-document-fields";
import { Skeleton } from "@/components/ui/skeleton";
import { hasTaxMetadata, taxRateText } from "@/lib/tax-model";
import { TaxCatalogState, TaxDetails } from "@/components/taxes/tax-details";
import { useTaxCaseCatalog } from "@/components/taxes/use-tax-case-catalog";
import {
  PillTabs,
  PillTabsList,
  PillTabsTrigger,
  PillTabsContent,
} from "@/components/ui/pill-tabs";
import {
  InvoiceEditor,
  type EditorGuard,
  type InvoiceEditorView,
} from "./invoice-editor";
import { InvoicePreview, InvoiceOriginalPreview } from "./invoice-preview";
import { InvoiceRetainedDetails } from "./invoice-retained-details";
import { InvoiceSendDialog } from "./invoice-send-dialog";
import { TaxSupplementPanel } from "./tax-supplement-panel";
import { QuoteEditor } from "./quote-editor";
import {
  convertQuote,
  isConvertible,
  quoteError,
  setQuoteStatus,
  type QuoteStatus,
} from "@/lib/quotes";
import {
  buyerName,
  formatDate,
  formatMoney,
  isOverdue,
  openAmount,
  statusLabels,
  type Invoice,
} from "@/lib/invoices";
import {
  currentInvoiceOwner,
  invoiceError,
  invoiceRequest,
  type InvoiceOwner,
} from "@/lib/invoice-api";

export function InvoiceDrawer({
  invoiceId,
  userId,
  today,
  opener,
  onClosed,
  onSaved,
  onRemoved,
  finalFocus,
}: {
  invoiceId?: string;
  userId: string;
  today: string;
  opener: HTMLElement;
  onClosed: () => void;
  onSaved: (invoice: Invoice) => void;
  onRemoved: (id: string) => void;
  finalFocus: () => HTMLElement | null | false;
}) {
  const [open, setOpen] = useState(true);
  const removed = useRef(false);
  const [view, setView] = useState<InvoiceEditorView>("data");
  const [guard, setGuard] = useState<EditorGuard>({
    dirty: false,
    locked: false,
  });
  const [discard, setDiscard] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editingQuote, setEditingQuote] = useState(false);
  const [convertArmed, setConvertArmed] = useState(false);
  const [convertBusy, setConvertBusy] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);
  const [converted, setConverted] = useState<{
    id: string;
    number: string;
    gross: string;
  } | null>(null);
  // Einmalige Nonce pro Drawer-Öffnung, damit „Mahnung anlegen" auch bei
  // wiederholtem Klick auf dieselbe Rechnung neu vorbelegt.
  const [reminderNonce] = useState(() => Date.now());
  const [sendOpen, setSendOpen] = useState(false);
  const [statusBusy, setStatusBusy] = useState<QuoteStatus | null>(null);
  const [quoteActionError, setQuoteActionError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{
    owner: InvoiceOwner;
    invoice?: Invoice;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // „Speichern und ausstellen“ bei einer neuen Rechnung: Der Drawer bleibt
  // offen und lädt den gerade gespeicherten Entwurf.
  const [savedId, setSavedId] = useState<string | undefined>(undefined);
  const currentId = invoiceId ?? savedId;
  const catalog = useTaxCaseCatalog(userId, loaded?.owner, revision);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let active = true;
    (async () => {
      const owner = await currentInvoiceOwner(userId);
      controller.signal.throwIfAborted();
      const invoice = currentId ? await invoiceRequest<Invoice>(
        `/v1/invoices/${encodeURIComponent(currentId)}`, { signal: controller.signal },
      ) : undefined;
      return { owner, invoice };
    })()
      .then(async ({ owner, invoice }) => {
        await currentInvoiceOwner(userId, owner);
        controller.signal.throwIfAborted();
        if (
          invoice &&
          (invoice.id !== currentId ||
            !["invoice", "quote"].includes(invoice.document_type) ||
            !Array.isArray(invoice.items))
        )
          throw new Error("Die Rechnungsdaten konnten nicht bestätigt werden.");
        if (active) {
          setLoaded({ owner, invoice });
          setError(null);
        }
      })
      .catch((error) => {
        if (active) setError(invoiceError(error));
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [currentId, userId, revision]);
  function close() {
    if (guard.locked) return;
    if (guard.dirty) setDiscard(true);
    else setOpen(false);
  }
  async function convertToInvoice() {
    if (!invoice || convertBusy) return;
    setConvertBusy(true);
    setConvertError(null);
    setQuoteActionError(null);
    try {
      const result = await convertQuote(invoice.id);
      setConverted({
        id: result.id,
        number: result.number ?? "Entwurf ohne Nummer",
        gross: formatMoney(result.gross_total, result.document_settings?.currency ?? "EUR"),
      });
      setConvertArmed(false);
      setRevision((value) => value + 1);
      onSaved(result);
      toast.add({ title: "In Rechnung umgewandelt", description: `Entwurf über ${formatMoney(result.gross_total, result.document_settings?.currency ?? "EUR")} angelegt.`, type: "success", timeout: 5000 });
    } catch (cause) {
      setConvertError(quoteError(cause));
    } finally {
      setConvertBusy(false);
    }
  }
  async function changeQuoteStatus(status: QuoteStatus) {
    if (!invoice || statusBusy) return;
    setStatusBusy(status);
    setQuoteActionError(null);
    try {
      const saved = await setQuoteStatus(invoice.id, status);
      setRevision((value) => value + 1);
      onSaved(saved);
    } catch (cause) {
      setQuoteActionError(quoteError(cause));
    } finally {
      setStatusBusy(null);
    }
  }
  const invoice = loaded?.invoice;
  const isQuote = invoice?.document_type === "quote";
  const editable = !invoice || (!invoice.archived && invoice.document_type === "invoice" && invoice.status === "draft");
  const quoteEditable = !!invoice && !invoice.archived && isQuote && invoice.status === "draft" && editingQuote;
  const quoteStatus = invoice?.document_type === "quote" ? (invoice.status as QuoteStatus) : null;
  const convertible = !!invoice && !invoice.archived && isQuote && !!quoteStatus && isConvertible(quoteStatus);
  const label = isQuote ? "Angebot" : "Rechnung";
  const sendable =
    !!invoice &&
    !invoice.archived &&
    !!invoice.pdf_sha256 &&
    ["final", "sent", "partial", "paid", "overdue", "accepted"].includes(
      invoice.status,
    );
  const lastSendAttempt = invoice?.pending_tax
    ? (invoice.delivery_attempt ?? null)
    : (invoice?.send_attempts?.length
      ? invoice.send_attempts[invoice.send_attempts.length - 1]
      : null);
  const alreadySent = !!lastSendAttempt;
  const sendStatusLabel = !lastSendAttempt
    ? null
    : lastSendAttempt.status === "provider_accepted"
      ? "vom Versanddienst angenommen"
      : lastSendAttempt.status === "failed"
        ? "fehlgeschlagen"
        : lastSendAttempt.status === "sending"
          ? "läuft noch"
          : "Status unklar";
  const quoteTransitions: Array<{ status: QuoteStatus; label: string }> =
    !invoice || invoice.archived || !isQuote
      ? []
      : invoice.status === "draft"
        ? [
            { status: "sent", label: "Als versandt markieren" },
            { status: "declined", label: "Als abgelehnt markieren" },
            { status: "expired", label: "Als abgelaufen markieren" },
          ]
        : invoice.status === "sent"
          ? [
              { status: "accepted", label: "Als angenommen markieren" },
              { status: "declined", label: "Als abgelehnt markieren" },
              { status: "expired", label: "Als abgelaufen markieren" },
            ]
          : [];
  const currency = invoice?.document_settings?.currency ?? "EUR";
  const deleteAction = invoice && loaded && !error && !invoice.archived && invoice.status === "draft" && !invoice.pdf_sha256 && !invoice.xml_sha256 ? (
    <div className="mr-auto">
      <RemovalDeleteAction
        resource="invoices" record={invoice} owner={loaded.owner}
        label={`${label} ${invoice.number || "Entwurf ohne Nummer"}`}
        disabled={guard.dirty || guard.locked}
        onDeleted={(id: string) => { removed.current = true; setOpen(false); onRemoved(id); }}
        renderTrigger={(openDelete, deleteDisabled) => (
          <Tooltip>
            <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" aria-label={`${label} löschen`} disabled={deleteDisabled} onClick={openDelete} />}>
              <Trash2Icon />
            </TooltipTrigger>
            <TooltipContent>{guard.dirty ? "Erst speichern oder verwerfen" : `${isQuote ? "Angebot" : "Entwurf"} löschen`}</TooltipContent>
          </Tooltip>
        )}
      />
    </div>
  ) : null;
  const statusLabel = invoice
    ? isOverdue(invoice, today)
      ? "Überfällig"
      : (statusLabels[invoice.status] ?? invoice.status)
    : null;
  const downloads = invoice ? [
    ...(invoice.pdf_sha256 ? [{ href: `/v1/invoices/${encodeURIComponent(invoice.id)}/pdf`, label: "Original-PDF" }] : []),
    ...(invoice.invoice_format !== "pdf" && invoice.xml_sha256 ? [{
      href: `/v1/invoices/${encodeURIComponent(invoice.id)}/${invoice.invoice_format === "zugferd" ? "zugferd-xml" : "xrechnung"}`,
      label: invoice.invoice_format === "zugferd" ? "ZUGFeRD-XML" : "XRechnung-XML",
    }] : []),
  ] : [];
  const sellerName = invoice ? String(
    invoice.seller_snapshot.display_name ||
      invoice.seller_snapshot.legal_name || invoice.seller_snapshot.name || invoice.seller_snapshot.company ||
      "Nicht angegeben",
  ) : "";
  return (
    <Drawer
      open={open}
      swipeDirection="right"
      onOpenChange={(next, details) => {
        if (!next) {
          details.cancel();
          close();
        }
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    >
      <DrawerContent
        className="h-dvh w-full max-w-full sm:w-[min(54rem,calc(100vw-3rem))] motion-reduce:transition-none"
        finalFocus={() =>
          removed.current ? finalFocus() : opener.isConnected
            ? opener
            : finalFocus()
        }
      >
        <PillTabs
          value={view}
          onValueChange={(value) => {
            if (guard.locked) return;
            if (value === "data" || value === "preview") setView(value);
          }}
          className="flex-1 gap-0 overflow-hidden"
        >
          <DrawerHeader className="gap-3 p-4 sm:p-6">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <DrawerTitle className="text-lg">
                {currentId
                  ? editable
                    ? "Entwurf bearbeiten"
                    : invoice?.status === "draft"
                      ? (isQuote ? "Angebotsentwurf" : "Rechnungsentwurf")
                      : invoice?.number || label
                  : "Rechnung erstellen"}
              </DrawerTitle>
              {invoice && !editable && statusLabel && (
                <Badge variant={statusLabel === "Überfällig" ? "destructive" : invoice.status === "draft" || invoice.status === "cancelled" ? "outline" : "secondary"}>
                  {statusLabel}
                </Badge>
              )}
              {invoice?.archived && <Badge variant="outline">Archiviert</Badge>}
            </div>
            <DrawerDescription className={invoice && !editable ? "-mt-2" : "sr-only"}>
              {invoice ? buyerName(invoice) : "Neue Rechnung"}
            </DrawerDescription>
            <PillTabsList
              aria-label="Ansicht"
              className="self-start"
            >
              <PillTabsTrigger value="data">Daten</PillTabsTrigger>
              <PillTabsTrigger value="preview" disabled={!loaded || !!error}>
                {editable ? "Vorschau" : "Original"}
              </PillTabsTrigger>
            </PillTabsList>
          </DrawerHeader>
          <Separator />
          {error ? (
            <div className="p-6">
              <Alert variant="destructive">
                <AlertTitle>{label} nicht geladen</AlertTitle>
                <AlertDescription>
                  {error}
                  <Button
                    variant="outline"
                    onClick={() => setRevision((value) => value + 1)}
                  >
                    Erneut versuchen
                  </Button>
                </AlertDescription>
              </Alert>
            </div>
          ) : !loaded ? (
            <div
              className="flex flex-col gap-6 p-6"
              role="status"
              aria-label="Wird geladen"
            >
              <Skeleton className="h-10 w-2/3" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-64 w-full" />
            </div>
          ) : editable ? (
            <InvoiceEditor
              key={invoice?.id ?? "new"}
              footerActions={deleteAction}
              initial={invoice}
              view={view}
              onViewChange={setView}
              renderPreview={(form) => (
                <InvoicePreview
                  form={form}
                  invoiceId={currentId}
                  userId={userId}
                  owner={loaded.owner}
                />
              )}
              userId={userId}
              owner={loaded.owner}
              onGuard={setGuard}
              onClose={close}
              onSendRequested={(saved: Invoice) => {
                onSaved(saved);
                if (!currentId) setSavedId(saved.id);
                setRevision((value) => value + 1);
                setSendOpen(true);
              }}
              onSaved={(saved) => {
                setOpen(false);
                onSaved(saved);
              }}
            />
          ) : quoteEditable && invoice ? (
            <QuoteEditor
              initial={invoice}
              today={today}
              onSaved={(saved) => {
                setEditingQuote(false);
                setRevision((value) => value + 1);
                onSaved(saved);
              }}
              onCancel={() => setEditingQuote(false)}
            />
          ) : (
            <>
              <PillTabsContent
                value="data"
                keepMounted
                className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6"
              >
                <dl className="grid grid-cols-2 gap-4 text-sm @container sm:grid-cols-4">
                  <div className="col-span-2 flex min-w-0 flex-col gap-1 sm:col-span-1">
                    <dt className="text-muted-foreground">Kunde</dt>
                    <dd className="break-words font-medium">{buyerName(invoice)}</dd>
                  </div>
                  <div className="col-span-2 flex min-w-0 flex-col gap-1 sm:col-span-1">
                    <dt className="text-muted-foreground">Aussteller</dt>
                    <dd className="break-words">{sellerName}</dd>
                  </div>
                  <div className="flex flex-col gap-1">
                    <dt className="text-muted-foreground">{isQuote ? "Angebotsdatum" : "Rechnungsdatum"}</dt>
                    <dd className="tabular-nums">{formatDate(invoice.issue_date)}</dd>
                  </div>
                  <div className="flex flex-col gap-1">
                    <dt className="text-muted-foreground">{isQuote ? "Gültig bis" : "Fällig am"}</dt>
                    <dd className="tabular-nums">{(isQuote ? invoice.valid_until : invoice.due_date) ? formatDate(isQuote ? invoice.valid_until : invoice.due_date) : "–"}</dd>
                  </div>
                </dl>
                {(invoice.source_template_id || invoice.monthly_service || (sendStatusLabel && lastSendAttempt)) && (
                  <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    {invoice.source_template_id && <Badge variant="outline">Aus Vorlage</Badge>}
                    {invoice.monthly_service && <Badge variant="outline">Monatsleistung</Badge>}
                    {sendStatusLabel && lastSendAttempt && (
                      <span className="flex min-w-0 items-center gap-1.5 [overflow-wrap:anywhere]">
                        <SendIcon className="size-3.5 shrink-0" aria-hidden />
                        Zuletzt an {lastSendAttempt.to} gesendet, {sendStatusLabel}.
                      </span>
                    )}
                  </div>
                )}
                {invoice.items.some(hasTaxMetadata) && <TaxCatalogState resource={catalog} />}
                <section aria-label="Positionen" className="min-w-0">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="pl-0">Leistung</TableHead>
                        <TableHead className="text-right max-sm:pr-0">Menge</TableHead>
                        <TableHead className="hidden text-right sm:table-cell">Preis netto</TableHead>
                        <TableHead className="hidden pr-0 text-right sm:table-cell">USt.</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {invoice.items.map((item) => (
                        <TableRow key={item.id} className="align-top hover:bg-transparent">
                          <TableCell className="min-w-0 whitespace-normal pl-0">
                            <div className="flex min-w-0 flex-col gap-1">
                              <span className="whitespace-pre-wrap break-words font-medium">
                                {item.name || item.description}
                              </span>
                              {item.name && item.description && (
                                <span className="whitespace-pre-wrap break-words text-muted-foreground">
                                  {item.description}
                                </span>
                              )}
                              {(item.service_period_start || item.service_period_end) && (
                                <span className="text-muted-foreground">
                                  Leistung {formatDate(item.service_period_start)} bis {formatDate(item.service_period_end)}
                                </span>
                              )}
                              <span className="text-muted-foreground sm:hidden">
                                {formatMoney(item.net_price, currency)} netto, USt. {taxRateText(item.tax_rate, item.tax_rate_status)}
                              </span>
                              {item.tax_exemption_reason && <span className="whitespace-pre-wrap break-words text-muted-foreground">{item.tax_exemption_reason}</span>}
                              {hasTaxMetadata(item) && <TaxDetails value={item} catalog={catalog.data} />}
                            </div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums sm:pr-2 max-sm:pr-0">
                            {formatQuantity(item.quantity)} {item.unit}
                          </TableCell>
                          <TableCell className="hidden text-right tabular-nums sm:table-cell">
                            {formatMoney(item.net_price, currency)}
                          </TableCell>
                          <TableCell className="hidden pr-0 text-right tabular-nums sm:table-cell">
                            {taxRateText(item.tax_rate, item.tax_rate_status)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </section>
                <dl className="ml-auto grid w-full max-w-xs grid-cols-2 gap-2 text-sm tabular-nums">
                  <dt className="text-muted-foreground">Netto</dt>
                  <dd className="text-right">
                    {formatMoney(invoice.net_total, currency)}
                  </dd>
                  <dt className="text-muted-foreground">Umsatzsteuer</dt>
                  <dd className="text-right">
                    {formatMoney(invoice.tax_total, currency)}
                  </dd>
                  <dt className="font-medium">Gesamtbetrag</dt>
                  <dd className="text-right font-semibold">
                    {formatMoney(invoice.gross_total, currency)}
                  </dd>
                  {invoice.document_type === "invoice" && <><dt className="text-muted-foreground">Bezahlt</dt>
                  <dd className="text-right">
                    {formatMoney(invoice.paid_sum, currency)}
                  </dd></>}
                  {invoice.document_type === "invoice" && invoice.status !== "cancelled" && (
                    <>
                      <dt className="font-medium">Offen</dt>
                      <dd className="text-right font-medium">
                        {formatMoney(openAmount(invoice), currency)}
                      </dd>
                    </>
                  )}
                </dl>
                {invoice.monthly_service && (
                  <Alert role="note">
                    <AlertTitle>Monatliche Leistung</AlertTitle>
                    <AlertDescription>
                      Offen bezieht sich auf die Zahlungsanforderung. Davon schon
                      als Forderung gebucht:{" "}
                      {formatMoney(
                        invoice.recognized_receivable_remaining ?? 0,
                        currency,
                      )}
                      .
                    </AlertDescription>
                  </Alert>
                )}
                {invoice.notes && (
                  <section className="flex flex-col gap-2 text-sm">
                    <h3 className="font-medium">{isQuote ? "Notiz" : "Zusatztext"}</h3>
                    <p className="whitespace-pre-wrap break-words text-muted-foreground">
                      {invoice.notes}
                    </p>
                  </section>
                )}
                {!!invoice.attachments?.length && <section className="flex flex-col gap-3" aria-label="Anhänge">
                  <h3 className="text-sm font-medium">Anhänge</h3>
                  <ItemGroup className="gap-2">
                    {invoice.attachments.map((attachment) => (
                      <Item key={attachment.document_id} variant="outline" size="sm">
                        <ItemMedia variant="icon"><FileIcon /></ItemMedia>
                        <ItemContent className="min-w-0">
                          <ItemTitle className="max-w-full break-all">{attachment.filename}</ItemTitle>
                          {attachment.integrity !== "verified" && <ItemDescription className="text-destructive">Unversehrtheit nicht bestätigt. Der Download prüft die Datei erneut.</ItemDescription>}
                        </ItemContent>
                        <ItemActions>
                          <a className={buttonVariants({ variant: "ghost", size: "icon-sm" })} aria-label={`${attachment.filename} herunterladen`} href={`/v1/invoices/${encodeURIComponent(invoice.id)}/attachments/${encodeURIComponent(attachment.document_id)}/file`} download>
                            <DownloadIcon />
                          </a>
                        </ItemActions>
                      </Item>
                    ))}
                  </ItemGroup>
                </section>}
                <Separator />
                <InvoiceOptionalSection title="Gespeicherte Angaben" summary="Anschriften, Steuernummern, Zahlungsziel und Texte wie im Original" forceOpen={false}>
                  <InvoiceRetainedDetails invoice={invoice} />
                </InvoiceOptionalSection>
                {invoice.document_type === "invoice" && invoice.status !== "draft" && <>
                  <Separator />
                  <TaxSupplementPanel
                    invoice={invoice}
                    owner={loaded.owner}
                    onGuard={setGuard}
                    onSaved={(saved) => {
                      setLoaded({ owner: loaded.owner, invoice: saved });
                      onSaved(saved);
                    }}
                  />
                </>}
              </PillTabsContent>
              <PillTabsContent
                value="preview"
                className="flex min-h-0 flex-1 flex-col overflow-y-auto"
              >
                {view === "preview" &&
                  (!invoice.pdf_sha256 ? (
                    <div className="p-4 sm:p-6">
                      <Alert role="note">
                        <AlertTitle>Noch kein Original</AlertTitle>
                        <AlertDescription>
                          {isQuote ? "Ein PDF entsteht, sobald das Angebot versandt wird." : "Das PDF entsteht beim Ausstellen."}
                        </AlertDescription>
                      </Alert>
                    </div>
                  ) : (
                    <InvoiceOriginalPreview
                      invoiceId={invoice.id}
                      userId={userId}
                      owner={loaded.owner}
                    />
                  ))}
              </PillTabsContent>
              <Separator />
              {quoteActionError && (
                <div className="px-4 pt-4 sm:px-6">
                  <Alert variant="destructive">
                    <AlertTitle>Status nicht geändert</AlertTitle>
                    <AlertDescription>{quoteActionError}</AlertDescription>
                  </Alert>
                </div>
              )}
              {converted && (
                <div className="px-4 pt-4 sm:px-6">
                  <Alert role="status">
                    <AlertTitle>In Rechnung umgewandelt</AlertTitle>
                    <AlertDescription>
                      Entwurf über {converted.gross} angelegt.{" "}
                      <a className="underline underline-offset-4" href={`/invoices?invoice_id=${encodeURIComponent(converted.id)}`}>
                        Rechnung öffnen
                      </a>
                    </AlertDescription>
                  </Alert>
                </div>
              )}
              <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
                {deleteAction}
                <Button variant="outline" disabled={guard.locked} onClick={close}>
                  Schließen
                </Button>
                {downloads.length === 1 && (
                  <a className={buttonVariants({ variant: "outline" })} href={downloads[0].href} download>
                    <DownloadIcon data-icon="inline-start" />{downloads[0].label}
                  </a>
                )}
                {downloads.length > 1 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="outline" />}>
                      <DownloadIcon data-icon="inline-start" />Herunterladen
                      <ChevronDownIcon data-icon="inline-end" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuGroup>
                        {downloads.map((download) => (
                          <DropdownMenuItem key={download.href} render={<a href={download.href} download />}>
                            <DownloadIcon />{download.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {invoice.document_type === "invoice" && !invoice.archived &&
                  ["sent", "partial", "overdue"].includes(invoice.status) && (
                    <a
                      className={buttonVariants({ variant: "outline" })}
                      href={`/invoices?tab=reminders&invoice_id=${encodeURIComponent(invoice.id)}&nonce=${reminderNonce}`}
                    >
                      <BellRingIcon data-icon="inline-start" />Mahnung anlegen
                    </a>
                  )}
                {isQuote && !invoice.archived && invoice.status === "draft" && !editingQuote && (
                  <Button variant="outline" onClick={() => setEditingQuote(true)}>
                    <PencilIcon data-icon="inline-start" />Bearbeiten
                  </Button>
                )}
                {quoteTransitions.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="outline" disabled={statusBusy !== null} />}>
                      {statusBusy ? <Spinner data-icon="inline-start" /> : null}
                      Status ändern
                      <ChevronDownIcon data-icon="inline-end" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuGroup>
                        {quoteTransitions.map((transition) => (
                          <DropdownMenuItem key={transition.status} onClick={() => void changeQuoteStatus(transition.status)}>
                            {transition.label}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {convertible && !converted && (
                  <Button variant={sendable ? "outline" : "default"} onClick={() => { setConvertError(null); setConvertArmed(true); }}>
                    In Rechnung umwandeln
                  </Button>
                )}
                {sendable && (
                  <Button disabled={guard.dirty || guard.locked} onClick={() => setSendOpen(true)}>
                    <SendIcon data-icon="inline-start" />
                    {alreadySent ? "Erneut senden" : "Senden"}
                  </Button>
                )}
              </DrawerFooter>
            </>
          )}
          {(!loaded || error) && <DrawerFooter className="flex-row justify-end p-4 sm:px-6">
            <Button variant="outline" onClick={close}>Schließen</Button>
          </DrawerFooter>}
        </PillTabs>
        {invoice && loaded && sendOpen && (
          <InvoiceSendDialog
            invoice={invoice}
            owner={loaded.owner}
            open={sendOpen}
            onOpenChange={setSendOpen}
            onSent={() => setRevision((value) => value + 1)}
          />
        )}
        <AlertDialog
          open={convertArmed}
          onOpenChange={(next, details) => {
            if (!next && convertBusy) details.cancel();
            else if (!next) setConvertArmed(false);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>In Rechnung umwandeln?</AlertDialogTitle>
              <AlertDialogDescription>
                Es entsteht ein Rechnungsentwurf mit Kunde und Positionen dieses
                Angebots. Das Angebot bleibt erhalten.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {convertError && (
              <Alert variant="destructive">
                <AlertTitle>Nicht umgewandelt</AlertTitle>
                <AlertDescription>{convertError}</AlertDescription>
              </Alert>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={convertBusy}>Abbrechen</AlertDialogCancel>
              <Button disabled={convertBusy} onClick={() => void convertToInvoice()}>
                {convertBusy && <Spinner data-icon="inline-start" />}
                In Rechnung umwandeln
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AlertDialog open={discard} onOpenChange={setDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Änderungen verwerfen?</AlertDialogTitle>
              <AlertDialogDescription>
                Deine ungespeicherten Eingaben gehen verloren. Der gespeicherte
                Stand bleibt unverändert.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Weiter bearbeiten</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  setDiscard(false);
                  setOpen(false);
                }}
              >
                Verwerfen
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DrawerContent>
    </Drawer>
  );
}

function formatQuantity(value: string | number | null | undefined) {
  const number = Number(value);
  return Number.isFinite(number)
    ? new Intl.NumberFormat("de-DE", { maximumFractionDigits: 4 }).format(number)
    : String(value ?? "");
}
