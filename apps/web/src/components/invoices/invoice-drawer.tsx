"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { BanIcon, BellRingIcon, BookmarkPlusIcon, CalendarPlusIcon, ChevronDownIcon, CopyIcon, DownloadIcon, FileIcon, LandmarkIcon, MoreHorizontalIcon, PencilIcon, SendIcon, Trash2Icon } from "lucide-react";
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { HighlightedText } from "./highlighted-text";
import { InvoiceSelect } from "./invoice-fields";
import { invoiceStatusLabel, notSent } from "./invoice-table-columns";
import { formatDate } from "@/lib/format";
import {
  cancelError,
  cancelInvoice,
  copyFailure,
  copyOnce,
  correctPaidInvoice,
  hasMonthlyPeriod,
  loadCorrectionEvidence,
  templateOnce,
  type CopyMode,
  type CorrectionEvidence,
  type PendingCopies,
} from "@/lib/invoice-duplicate";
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
import { InvoiceReminderHistory, ReminderDrawer } from "./reminder-send-dialog";
import { remindActionLabel } from "@/lib/reminders";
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
  formatMoney,
  isOverdue,
  openAmount,
  type Discount,
  type Invoice,
} from "@/lib/invoices";
import {
  clearlyRejected,
  currentInvoiceOwner,
  intentKey,
  invoiceError,
  invoiceRequest,
  useInvoiceOwner,
} from "@/lib/invoice-api";
import { useUnderWay } from "@/lib/in-order";
import { invoiceQuery } from "@/lib/queries";
import { useResourceQuery } from "@/lib/resources";

const nobody = { userId: "", tenantId: "" };

/** "Positionsrabatt 10 %" for percent discounts, the plain label for amounts, as in the PDF. */
function discountLabel(label: string, discount: Discount) {
  if (discount.kind !== "percent") return label;
  const value = discount.value.trim().replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "").replace(".", ",");
  return `${label} ${value} %`;
}

/** Sum of a minor-unit line amount, or null when any line lacks it. */
function sumMinor(values: (number | null | undefined)[]): number | null {
  let sum = 0;
  for (const value of values) {
    if (value == null || !Number.isSafeInteger(value)) return null;
    sum += value;
  }
  return sum;
}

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
  // Erinnern/Mahnen öffnet den Mahn-Drawer über diesem Drawer.
  const [remindOpen, setRemindOpen] = useState(false);
  const [reminderRevision, setReminderRevision] = useState(0);
  const [remindersSent, setRemindersSent] = useState(0);
  const remindButton = useRef<HTMLButtonElement | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  const [statusBusy, setStatusBusy] = useState<QuoteStatus | null>(null);
  const [quoteActionError, setQuoteActionError] = useState<string | null>(null);
  // „Speichern und ausstellen“ bei einer neuen Rechnung: Der Drawer bleibt
  // offen und lädt den gerade gespeicherten Entwurf.
  const [savedId, setSavedId] = useState<string | undefined>(undefined);
  // Duplizieren/Nächste Rechnung open the new draft in this same Drawer.
  const [switchedId, setSwitchedId] = useState<string | undefined>(undefined);
  const currentId = switchedId ?? invoiceId ?? savedId;
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelDate, setCancelDate] = useState(today);
  const [cancelEvidence, setCancelEvidence] = useState("");
  const [evidence, setEvidence] = useState<CorrectionEvidence[] | null>(null);
  const [cancelIssue, setCancelIssue] = useState<string | null>(null);
  // Lost answer to a cancellation: the reloaded invoice decides, not the error.
  const [cancelUnclear, setCancelUnclear] = useState(false);
  // One replay key per opening of the cancel dialog (paid invoices, POST correction).
  const correctionKey = useRef<string>("");
  // One key and body per copy/template action while this Drawer is open.
  const pendingCopies = useRef<PendingCopies>(new Map());
  const actionLock = useRef(false);
  const [cancelledNow, setCancelledNow] = useState(false);
  const client = useQueryClient();
  const { owner } = useInvoiceOwner(userId);
  const detail = useResourceQuery(invoiceQuery(owner ?? nobody, currentId ?? ""), invoiceError, { revision, enabled: !!owner && !!currentId });
  // A later answer replaces the shown invoice only while nothing is typed or running.
  // The editor saves against the version it was opened with, so it starts over with a new one.
  const [shown, setShown] = useState<Invoice | null>(null);
  // Opened again while its save is still running: wait for the saved state.
  const saving = useUnderWay(intentKey(userId, currentId ?? undefined));
  if (detail.data && detail.data !== shown && (shown?.id !== currentId ? !saving : !guard.dirty && !guard.locked && !editingQuote))
    setShown(detail.data);
  function show(saved: Invoice) {
    if (owner) client.setQueryData(invoiceQuery(owner, saved.id).queryKey, saved);
    setShown(saved);
  }
  const ready = !!owner && (!currentId || shown?.id === currentId);
  const loaded = ready ? { owner, invoice: currentId ? shown! : undefined } : null;
  const error = owner ? (guard.dirty ? null : detail.error) : "Die Anmeldung hat sich geändert. Bitte die Seite neu öffnen.";
  const catalog = useTaxCaseCatalog(userId, loaded?.owner, revision);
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
  async function copyInvoice(mode: CopyMode) {
    if (!invoice || !loaded || actionBusy || actionLock.current) return;
    actionLock.current = true;
    setActionBusy(mode);
    try {
      const draft = await copyOnce(pendingCopies.current, invoice, today, mode, loaded.owner);
      toast.add({ title: mode === "next" ? "Nächste Rechnung angelegt" : "Entwurf angelegt", description: "Prüfe die Angaben und stelle sie dann aus.", type: "success", timeout: 5000 });
      onSaved(draft);
      setCancelledNow(false);
      setConverted(null);
      setView("data");
      setSwitchedId(draft.id);
    } catch (cause) {
      toast.add({ ...copyFailure(cause, "draft"), type: "error", timeout: 10000 });
    } finally {
      actionLock.current = false;
      setActionBusy(null);
    }
  }
  async function saveTemplate() {
    if (!invoice || !loaded || actionBusy || actionLock.current) return;
    actionLock.current = true;
    setActionBusy("template");
    try {
      const template = await templateOnce(pendingCopies.current, invoice, loaded.owner);
      toast.add({ title: "Vorlage gespeichert", description: `${template.name}. Du findest sie unter Vorlagen.`, type: "success", timeout: 6000 });
    } catch (cause) {
      toast.add({ ...copyFailure(cause, "template"), type: "error", timeout: 10000 });
    } finally {
      actionLock.current = false;
      setActionBusy(null);
    }
  }
  function openCancel() {
    if (!invoice) return;
    setCancelReason("");
    setCancelDate(today);
    setCancelEvidence("");
    setCancelIssue(null);
    setCancelUnclear(false);
    correctionKey.current = crypto.randomUUID();
    setCancelOpen(true);
    if (invoice.paid_sum > 0 && !evidence) {
      loadCorrectionEvidence(AbortSignal.timeout(15000))
        .then(setEvidence)
        .catch((cause) => setCancelIssue(invoiceError(cause)));
    }
  }
  async function confirmCancel() {
    if (!invoice || !loaded || cancelBusy) return;
    const paid = invoice.paid_sum > 0;
    if (cancelReason.trim().length < 5) { setCancelIssue("Bitte eine Begründung mit mindestens fünf Zeichen angeben."); return; }
    if (paid && !cancelEvidence) { setCancelIssue("Bitte den Beleg zur vereinbarten Rückzahlung auswählen."); return; }
    setCancelBusy(true);
    setCancelIssue(null);
    setCancelUnclear(false);
    const done = () => {
      setCancelOpen(false);
      setCancelledNow(true);
      toast.add({ title: `Rechnung ${invoice.number ?? ""} storniert`.replace("  ", " "), description: "Die Stornorechnung liegt unter Herunterladen.", type: "success", timeout: 6000 });
      setRevision((value) => value + 1);
      onSaved({ ...invoice, status: "cancelled" });
    };
    try {
      if (paid) await correctPaidInvoice(invoice, { issue_date: cancelDate, reason: cancelReason, document_id: cancelEvidence }, loaded.owner, correctionKey.current);
      else await cancelInvoice(invoice, cancelReason, loaded.owner);
      done();
    } catch (cause) {
      if (clearlyRejected(cause)) {
        setCancelIssue(cancelError(cause));
        return;
      }
      // Lost or unclear answer: read the invoice again and take its status.
      setCancelUnclear(true);
      try {
        const current = await invoiceRequest<Invoice>(`/v1/invoices/${encodeURIComponent(invoice.id)}`);
        await currentInvoiceOwner(userId, loaded.owner);
        if (current?.id === invoice.id && current.status === "cancelled") {
          setCancelUnclear(false);
          done();
          return;
        }
        setCancelIssue("Die Antwort kam nicht an. Die neu geladene Rechnung ist nicht storniert. Erneut versuchen sendet dieselben Angaben noch einmal und storniert höchstens einmal.");
      } catch {
        setCancelIssue("Die Antwort kam nicht an, und die Rechnung ließ sich nicht neu laden. Schließe den Dialog und lade die Rechnung neu, bevor du es erneut versuchst.");
      }
      setRevision((value) => value + 1);
    } finally {
      setCancelBusy(false);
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
      toast.add({ title: "Status geändert", type: "success", priority: "low", timeout: 4000 });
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
      ? `Versendet an ${lastSendAttempt.to}`
      : lastSendAttempt.status === "failed"
        ? `Versand an ${lastSendAttempt.to} fehlgeschlagen`
        : lastSendAttempt.status === "sending"
          ? `Versand an ${lastSendAttempt.to} läuft`
          : `Ob die E-Mail an ${lastSendAttempt.to} rausging, ist unklar`;
  // A quote sent from the app is already "sent"; only offer the manual mark
  // when nothing went out through the app.
  const sentViaApp = !!invoice?.send_attempts?.length;
  const quoteTransitions: Array<{ status: QuoteStatus; label: string }> =
    !invoice || invoice.archived || !isQuote
      ? []
      : invoice.status === "draft"
        ? [
            ...(sentViaApp ? [] : [{ status: "sent" as const, label: "Als versendet markieren" }]),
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
  const documentDiscount = invoice?.document_settings?.discount ?? null;
  const documentDiscountTotal = documentDiscount && invoice
    ? sumMinor(invoice.items.map((item) => item.document_discount_amount))
    : null;
  const deleteAction = invoice && loaded && !error && !invoice.archived && invoice.status === "draft" && !invoice.pdf_sha256 && !invoice.xml_sha256 ? (
    <div className="mr-auto">
      <RemovalDeleteAction
        resource="invoices" record={invoice} owner={loaded.owner}
        label={invoice.status === "draft" ? `${isQuote ? "Angebotsentwurf" : "Rechnungsentwurf"} für ${buyerName(invoice)}` : `${label} ${invoice.number}`}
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
  const statusLabel = invoice ? invoiceStatusLabel(invoice, today) : null;
  const isInvoice = !!invoice && invoice.document_type === "invoice" && !invoice.archived;
  const overdue = !!invoice && isOverdue(invoice, today);
  // Same rule as the overdue list: only invoices that went out can be reminded.
  // An issued but unsent invoice offers "Senden" instead.
  const remindable =
    overdue &&
    (["sent", "partial", "overdue"].includes(invoice.status) ||
      invoice.delivery_status === "provider_accepted" ||
      (!!invoice.pending_tax && invoice.tax_completion_status === "provider_accepted"));
  const openInvoice = isInvoice && ["final", "sent", "partial", "overdue"].includes(invoice.status) && (openAmount(invoice) ?? 0) > 0;
  const monthly = !!invoice && isInvoice && hasMonthlyPeriod(invoice);
  const cancellable = isInvoice && !invoice.monthly_service && ["final", "sent", "partial", "paid", "overdue"].includes(invoice.status);
  const copyable = isInvoice;
  const paidCancel = !!invoice && invoice.paid_sum > 0;
  // Primary action per status: issue → send; open → assign payment;
  // paid → next invoice; cancelled → new invoice from this one.
  const primary: "send" | "payment" | "next" | "duplicate" | null = !isInvoice
    ? (sendable ? "send" : null)
    : invoice.status === "final" && sendable ? "send"
      : openInvoice ? "payment"
        : invoice.status === "paid" ? (monthly ? "next" : null)
          : invoice.status === "cancelled" ? "duplicate" : null;
  const downloads = invoice ? [
    ...(invoice.pdf_sha256 ? [{ href: `/v1/invoices/${encodeURIComponent(invoice.id)}/pdf`, label: invoice.status === "cancelled" ? "Rechnung (PDF)" : "PDF" }] : []),
    ...(invoice.document_type === "invoice" && invoice.status === "cancelled" ? [{ href: `/v1/invoices/${encodeURIComponent(invoice.id)}/correction/pdf`, label: "Stornorechnung (PDF)" }] : []),
    ...(invoice.invoice_format !== "pdf" && invoice.xml_sha256 ? [{
      href: `/v1/invoices/${encodeURIComponent(invoice.id)}/${invoice.invoice_format === "zugferd" ? "zugferd-xml" : "xrechnung"}`,
      label: invoice.invoice_format === "zugferd" ? "ZUGFeRD-XML" : "XRechnung-XML",
    }] : []),
  ] : [];
  return (
    <Drawer
      open={open && !guard.aside}
      swipeDirection="right"
      onOpenChange={(next, details) => {
        if (!next) {
          details.cancel();
          close();
        }
      }}
      onOpenChangeComplete={(next) => {
        if (!next && !guard.aside) onClosed();
      }}
    >
      <DrawerContent
        keepMounted={open}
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
                <Badge variant={overdue ? "destructive" : invoice.status === "draft" || invoice.status === "cancelled" ? "outline" : "secondary"}>
                  {statusLabel}
                </Badge>
              )}
              {invoice && !editable && notSent(invoice) && <Badge variant="outline">Nicht versendet</Badge>}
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
                {editable || (isQuote && invoice?.status === "draft") ? "Vorschau" : "Original"}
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
              key={invoice ? `${invoice.id}:${invoice.draft_version}` : "new"}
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
                show(saved);
                setSendOpen(true);
              }}
              onSaved={(saved, stepped) => {
                client.setQueryData(invoiceQuery(loaded.owner, saved.id).queryKey, saved);
                setOpen(false);
                onSaved(saved);
                if (stepped) onClosed();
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
                  <div className="col-span-2 flex min-w-0 flex-col gap-1">
                    <dt className="text-muted-foreground">Kunde</dt>
                    <dd className="break-words font-medium">{buyerName(invoice)}</dd>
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
                        {sendStatusLabel}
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
                        <TableHead className="hidden text-right sm:table-cell">USt.</TableHead>
                        <TableHead className="hidden pr-0 text-right sm:table-cell">Betrag netto</TableHead>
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
                              {item.tax_exemption_reason && <span className="whitespace-pre-wrap break-words text-muted-foreground">{item.tax_exemption_reason}</span>}
                              {item.discount && item.discount_amount != null && (
                                <span className="text-muted-foreground tabular-nums">
                                  {discountLabel("Positionsrabatt", item.discount)}: −{formatMoney(item.discount_amount, currency)}
                                </span>
                              )}
                              {documentDiscount && item.document_discount_amount != null && (
                                <span className="text-muted-foreground tabular-nums">
                                  Rechnungsrabatt anteilig: −{formatMoney(item.document_discount_amount, currency)}
                                </span>
                              )}
                              <span className="text-muted-foreground sm:hidden">
                                {formatMoney(item.net_price, currency)} netto, USt. {taxRateText(item.tax_rate, item.tax_rate_status)}
                                {item.line_net != null && <>, Betrag netto {formatMoney(item.line_net, currency)}</>}
                              </span>
                              {hasTaxMetadata(item) && <TaxDetails value={item} catalog={catalog.data} />}
                            </div>
                          </TableCell>
                          <TableCell className="text-right tabular-nums sm:pr-2 max-sm:pr-0">
                            {formatQuantity(item.quantity)} {item.unit}
                          </TableCell>
                          <TableCell className="hidden text-right tabular-nums sm:table-cell">
                            {formatMoney(item.net_price, currency)}
                          </TableCell>
                          <TableCell className="hidden text-right tabular-nums sm:table-cell">
                            {taxRateText(item.tax_rate, item.tax_rate_status)}
                          </TableCell>
                          <TableCell className="hidden pr-0 text-right tabular-nums sm:table-cell">
                            {formatMoney(item.line_net, currency)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </section>
                <dl className="ml-auto grid w-full max-w-xs grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-2 text-sm tabular-nums">
                  {documentDiscount && documentDiscountTotal != null && invoice.net_total != null && (
                    <>
                      <dt className="text-muted-foreground">Zwischensumme nach Positionsrabatten</dt>
                      <dd className="text-right">
                        {formatMoney(invoice.net_total + documentDiscountTotal, currency)}
                      </dd>
                      <dt className="text-muted-foreground">{discountLabel("Rechnungsrabatt", documentDiscount)}</dt>
                      <dd className="text-right">
                        −{formatMoney(documentDiscountTotal, currency)}
                      </dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Nettobetrag</dt>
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
                    <h3 className="font-medium">Zusatztext</h3>
                    <p className="whitespace-pre-wrap break-words text-muted-foreground">
                      <HighlightedText text={invoice.notes} />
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
                {owner && invoice.document_type === "invoice" && invoice.status !== "draft" && (
                  <InvoiceReminderHistory owner={owner} invoiceId={invoice.id} revision={reminderRevision} onSentCount={setRemindersSent} />
                )}
                {invoice.document_type === "invoice" && invoice.status !== "draft" && <>
                  <TaxSupplementPanel
                    invoice={invoice}
                    owner={loaded.owner}
                    onGuard={setGuard}
                    onSaved={(saved) => {
                      show(saved);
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
                  (!invoice.pdf_sha256 && !(isQuote && invoice.status === "draft") ? (
                    <div className="p-4 sm:p-6">
                      <Alert role="note">
                        <AlertTitle>Noch kein Original</AlertTitle>
                        <AlertDescription>
                          {isQuote ? "Ein PDF entsteht, sobald das Angebot versendet wird." : "Das PDF entsteht beim Ausstellen."}
                        </AlertDescription>
                      </Alert>
                    </div>
                  ) : (
                    <InvoiceOriginalPreview
                      invoiceId={invoice.id}
                      userId={userId}
                      owner={loaded.owner}
                      draft={invoice.status === "draft"}
                      documentType={invoice.document_type}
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
              {cancelledNow && invoice.status === "cancelled" && (
                <div className="px-4 pt-4 sm:px-6">
                  <Alert role="status">
                    <AlertTitle>Storniert</AlertTitle>
                    <AlertDescription>
                      <p>Die Stornorechnung ist angelegt. Die Rechnung bleibt als Original erhalten.</p>
                      <div className="flex flex-wrap gap-2">
                        <a className={buttonVariants({ variant: "outline", size: "sm" })} href={`/v1/invoices/${encodeURIComponent(invoice.id)}/correction/pdf`} download>
                          <DownloadIcon data-icon="inline-start" />Stornorechnung
                        </a>
                        <Button size="sm" disabled={!!actionBusy} onClick={() => void copyInvoice("duplicate")}>
                          {actionBusy === "duplicate" ? <Spinner data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}Neue Rechnung aus dieser
                        </Button>
                      </div>
                    </AlertDescription>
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
                {isInvoice && remindable && (
                    <Button ref={remindButton} variant="outline" disabled={guard.locked} onClick={() => setRemindOpen(true)}>
                      <BellRingIcon data-icon="inline-start" />{remindActionLabel(Math.min(3, remindersSent + 1))}
                    </Button>
                  )}
                {isInvoice && (copyable || cancellable) && (
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<Button variant="outline" disabled={!!actionBusy || guard.locked} />}>
                      {actionBusy ? <Spinner data-icon="inline-start" /> : <MoreHorizontalIcon data-icon="inline-start" />}
                      Weitere Aktionen
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-60">
                      <DropdownMenuGroup>
                        {monthly && primary !== "next" && invoice.status !== "draft" && (
                          <DropdownMenuItem onClick={() => void copyInvoice("next")}><CalendarPlusIcon />Nächste Rechnung</DropdownMenuItem>
                        )}
                        {primary !== "duplicate" && <DropdownMenuItem onClick={() => void copyInvoice("duplicate")}><CopyIcon />Duplizieren</DropdownMenuItem>}
                        <DropdownMenuItem onClick={() => void saveTemplate()}><BookmarkPlusIcon />Als Vorlage speichern</DropdownMenuItem>
                        {sendable && primary !== "send" && (
                          <DropdownMenuItem disabled={guard.dirty || guard.locked} onClick={() => setSendOpen(true)}><SendIcon />{alreadySent ? "Erneut senden" : "Senden"}</DropdownMenuItem>
                        )}
                      </DropdownMenuGroup>
                      {cancellable && <>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                          <DropdownMenuItem variant="destructive" onClick={openCancel}><BanIcon />Stornieren</DropdownMenuItem>
                        </DropdownMenuGroup>
                      </>}
                    </DropdownMenuContent>
                  </DropdownMenu>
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
                {primary === "send" && (
                  <Button disabled={guard.dirty || guard.locked} onClick={() => setSendOpen(true)}>
                    <SendIcon data-icon="inline-start" />
                    {alreadySent ? "Erneut senden" : "Senden"}
                  </Button>
                )}
                {primary === "payment" && (
                  <a className={buttonVariants()} href="/transactions?filter=open">
                    <LandmarkIcon data-icon="inline-start" />Zahlung zuordnen
                  </a>
                )}
                {primary === "next" && (
                  <Button disabled={!!actionBusy} onClick={() => void copyInvoice("next")}>
                    {actionBusy === "next" ? <Spinner data-icon="inline-start" /> : <CalendarPlusIcon data-icon="inline-start" />}Nächste Rechnung
                  </Button>
                )}
                {primary === "duplicate" && !cancelledNow && (
                  <Button disabled={!!actionBusy} onClick={() => void copyInvoice("duplicate")}>
                    {actionBusy === "duplicate" ? <Spinner data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}Neue Rechnung aus dieser
                  </Button>
                )}
              </DrawerFooter>
            </>
          )}
          {(!loaded || error) && <DrawerFooter className="flex-row justify-end p-4 sm:px-6">
            <Button variant="outline" onClick={close}>Schließen</Button>
          </DrawerFooter>}
        </PillTabs>
        {invoice && loaded && remindOpen && (
          <ReminderDrawer
            invoiceId={invoice.id}
            finalFocus={() => remindButton.current?.isConnected ? remindButton.current : null}
            onClose={() => setRemindOpen(false)}
            onDone={() => setReminderRevision((value) => value + 1)}
          />
        )}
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
        {invoice && cancellable && (
          <AlertDialog
            open={cancelOpen}
            onOpenChange={(next, details) => {
              if (!next && cancelBusy) details.cancel();
              else if (!next) setCancelOpen(false);
            }}
          >
            <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
              <AlertDialogHeader>
                <AlertDialogTitle>Rechnung {invoice.number} stornieren?</AlertDialogTitle>
                <AlertDialogDescription>
                  Die Rechnung bleibt als Original erhalten. Es entsteht eine Stornorechnung mit neuer Nummer.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Stornorechnung vom</dt>
                <dd className="text-right tabular-nums">{formatDate(paidCancel ? cancelDate : today)}</dd>
                <dt className="text-muted-foreground">Betrag</dt>
                <dd className="text-right tabular-nums">−{formatMoney(invoice.gross_total, currency)}</dd>
                <dt className="text-muted-foreground">Offen danach</dt>
                <dd className="text-right tabular-nums">{formatMoney(0, currency)}</dd>
              </dl>
              <p className="text-sm text-muted-foreground">
                {paidCancel
                  ? `Der Umsatz wird gemindert. Die erhaltenen ${formatMoney(invoice.paid_sum, currency)} stehen danach als Guthaben des Kunden in der Buchhaltung. Die Rückzahlung erfasst du separat, sobald sie auf dem Konto ist.`
                  : "Umsatz und Umsatzsteuer werden in gleicher Höhe gegengebucht, mit dem heutigen Datum."}
              </p>
              <FieldGroup>
                {paidCancel && <>
                  <InvoiceSelect
                    id="cancel-evidence"
                    label="Vereinbarung über die Rückzahlung"
                    value={cancelEvidence}
                    disabled={cancelBusy || cancelUnclear || !evidence}
                    onValue={(value) => setCancelEvidence(value)}
                    options={(evidence ?? []).map((doc) => ({ value: doc.id, label: doc.label }))}
                  />
                  <FieldDescription className="-mt-4">
                    Lade die Vereinbarung zuerst unter <a className="underline underline-offset-4" href="/documents">Belege</a> hoch.
                  </FieldDescription>
                  <Field>
                    <FieldLabel htmlFor="cancel-date">Datum der Vereinbarung</FieldLabel>
                    <Input id="cancel-date" type="date" value={cancelDate} min={invoice.issue_date ?? undefined} max={today} disabled={cancelBusy || cancelUnclear} onChange={(event) => setCancelDate(event.target.value)} />
                  </Field>
                </>}
                <Field data-invalid={!!cancelIssue && cancelReason.trim().length < 5}>
                  <FieldLabel htmlFor="cancel-reason">Begründung</FieldLabel>
                  <Textarea id="cancel-reason" rows={3} maxLength={2000} value={cancelReason} disabled={cancelBusy || cancelUnclear} onChange={(event) => setCancelReason(event.target.value)} />
                  <FieldDescription>Steht auf der Stornorechnung.</FieldDescription>
                </Field>
              </FieldGroup>
              {cancelIssue && (
                <Alert variant="destructive">
                  <AlertTitle>{cancelUnclear ? "Ergebnis unklar" : "Nicht storniert"}</AlertTitle>
                  <AlertDescription>{cancelIssue}</AlertDescription>
                </Alert>
              )}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={cancelBusy}>Abbrechen</AlertDialogCancel>
                <Button variant="destructive" disabled={cancelBusy} onClick={() => void confirmCancel()}>
                  {cancelBusy && <Spinner data-icon="inline-start" />}
                  Stornieren
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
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
