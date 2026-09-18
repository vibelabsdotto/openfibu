"use client";

import { useEffect, useRef, useState } from "react";
import { BellRingIcon, DownloadIcon } from "lucide-react";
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
import { Separator } from "@/components/ui/separator";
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
import {
  buyerName,
  formatDate,
  formatMoney,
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
  opener,
  onClosed,
  onSaved,
  onRemoved,
  finalFocus,
}: {
  invoiceId?: string;
  userId: string;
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
  const [loaded, setLoaded] = useState<{
    owner: InvoiceOwner;
    invoice?: Invoice;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const catalog = useTaxCaseCatalog(userId, loaded?.owner, revision);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let active = true;
    (async () => {
      const owner = await currentInvoiceOwner(userId);
      controller.signal.throwIfAborted();
      const invoice = invoiceId ? await invoiceRequest<Invoice>(
        `/v1/invoices/${encodeURIComponent(invoiceId)}`, { signal: controller.signal },
      ) : undefined;
      return { owner, invoice };
    })()
      .then(async ({ owner, invoice }) => {
        await currentInvoiceOwner(userId, owner);
        controller.signal.throwIfAborted();
        if (
          invoice &&
          (invoice.id !== invoiceId ||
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
  }, [invoiceId, userId, revision]);
  function close() {
    if (guard.locked) return;
    if (guard.dirty) setDiscard(true);
    else setOpen(false);
  }
  const invoice = loaded?.invoice;
  const editable = !invoice || (!invoice.archived && invoice.document_type === "invoice" && invoice.status === "draft");
  const label = invoice?.document_type === "quote" ? "Angebot" : "Rechnung";
  const currency = invoice?.document_settings?.currency ?? "EUR";
  const deleteAction = invoice && loaded && !error && !invoice.archived && invoice.status === "draft" && !invoice.pdf_sha256 && !invoice.xml_sha256 ? (
    <div className="mr-auto">
      <RemovalDeleteAction
        resource="invoices" record={invoice} owner={loaded.owner}
        label={`${label} ${invoice.number || "Entwurf ohne Nummer"}`}
        disabled={guard.dirty || guard.locked}
        onDeleted={(id: string) => { removed.current = true; setOpen(false); onRemoved(id); }}
      />
    </div>
  ) : null;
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
            if (value === "data" || value === "preview") setView(value);
          }}
          className="flex-1 gap-0 overflow-hidden"
        >
          <DrawerHeader className="gap-2 p-4 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="flex min-w-0 flex-col gap-2">
                <DrawerTitle>
                  {invoiceId
                    ? editable
                      ? "Entwurf bearbeiten"
                      : invoice?.number || `${label} ansehen`
                    : "Rechnung erstellen"}
                </DrawerTitle>
                <DrawerDescription className="sr-only">
                  {invoice ? buyerName(invoice) : "Neue Rechnung"}
                </DrawerDescription>
              </div>
            </div>
            <PillTabsList
              aria-label="Rechnungsansicht"
              className="self-start"
            >
              <PillTabsTrigger value="data">Daten</PillTabsTrigger>
              <PillTabsTrigger value="preview" disabled={!loaded || !!error}>
                Vorschau
              </PillTabsTrigger>
            </PillTabsList>
          </DrawerHeader>
          <Separator />
          {error ? (
            <div className="p-6">
              <Alert variant="destructive">
                <AlertTitle>Rechnung nicht geladen</AlertTitle>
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
              aria-label="Rechnung wird geladen"
            >
              <Skeleton className="h-10 w-2/3" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-64 w-full" />
            </div>
          ) : editable ? (
            <InvoiceEditor
              footerActions={deleteAction}
              initial={invoice}
              view={view}
              onViewChange={setView}
              renderPreview={(form) => (
                <InvoicePreview
                  form={form}
                  invoiceId={invoiceId}
                  userId={userId}
                  owner={loaded.owner}
                />
              )}
              userId={userId}
              owner={loaded.owner}
              onGuard={setGuard}
              onClose={close}
              onSaved={(saved) => {
                setOpen(false);
                onSaved(saved);
              }}
            />
          ) : (
            <>
              <PillTabsContent
                value="data"
                className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4 sm:p-6"
              >
                <div className="flex flex-wrap items-center gap-2">
                  {invoice.archived && <Badge variant="outline">Archiviert</Badge>}
                  <Badge variant="secondary">
                    {statusLabels[invoice.status] ?? invoice.status}
                  </Badge>
                  {invoice.source_template_id && <Badge variant="outline">Aus Vorlage</Badge>}
                  {invoice.monthly_service && (
                    <Badge variant="outline">Monatsleistung</Badge>
                  )}
                </div>
                <dl className="grid gap-4 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">Kunde</dt>
                    <dd className="mt-1 break-words font-medium">
                      {buyerName(invoice)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">
                      Rechnungsaussteller
                    </dt>
                    <dd className="mt-1 break-words">
                      {String(
                        invoice.seller_snapshot.display_name ||
                          invoice.seller_snapshot.legal_name || invoice.seller_snapshot.name || invoice.seller_snapshot.company ||
                          "Nicht angegeben",
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{label === "Angebot" ? "Angebotsdatum" : "Rechnungsdatum"}</dt>
                    <dd className="mt-1">{formatDate(invoice.issue_date)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{label === "Angebot" ? "Gültig bis" : "Fällig am"}</dt>
                    <dd className="mt-1">{formatDate(label === "Angebot" ? invoice.valid_until : invoice.due_date)}</dd>
                  </div>
                </dl>
                <InvoiceRetainedDetails invoice={invoice} />
                <Separator />
                <section
                  aria-label="Rechnungspositionen"
                  className="flex flex-col gap-5"
                >
                  {invoice.items.some(hasTaxMetadata) && <TaxCatalogState resource={catalog} />}
                  {invoice.items.map((item, index) => (
                    <div key={item.id} className="flex flex-col gap-1 text-sm">
                      <h3 className="whitespace-pre-wrap break-words font-medium">
                        {index + 1}. {item.name || item.description}
                      </h3>
                      {item.name && item.description && (
                        <p className="whitespace-pre-wrap break-words text-muted-foreground">
                          {item.description}
                        </p>
                      )}
                      <p className="text-muted-foreground">
                        {item.quantity} {item.unit} ·{" "}
                        {formatMoney(item.net_price, currency)} netto je Einheit
                        · USt.: {taxRateText(item.tax_rate, item.tax_rate_status)}
                      </p>
                      <p className="text-muted-foreground">
                        Leistungszeitraum:{" "}
                        {formatDate(item.service_period_start)} bis{" "}
                        {formatDate(item.service_period_end)}
                      </p>
                      {item.tax_exemption_reason && <p className="whitespace-pre-wrap break-words text-muted-foreground">{item.tax_exemption_reason}</p>}
                      {hasTaxMetadata(item) && <TaxDetails value={item} catalog={catalog.data} />}
                    </div>
                  ))}
                </section>
                <Separator />
                <dl className="ml-auto grid w-full max-w-xs grid-cols-2 gap-2 text-sm tabular-nums">
                  <dt>Netto</dt>
                  <dd className="text-right">
                    {formatMoney(invoice.net_total, currency)}
                  </dd>
                  <dt>Umsatzsteuer</dt>
                  <dd className="text-right">
                    {formatMoney(invoice.tax_total, currency)}
                  </dd>
                  <dt className="font-medium">Gesamtbetrag</dt>
                  <dd className="text-right font-semibold">
                    {formatMoney(invoice.gross_total, currency)}
                  </dd>
                  {invoice.document_type === "invoice" && <><dt>Bezahlt</dt>
                  <dd className="text-right">
                    {formatMoney(invoice.paid_sum, currency)}
                  </dd></>}
                  {invoice.document_type === "invoice" && invoice.status !== "cancelled" && (
                    <>
                      <dt>Offen</dt>
                      <dd className="text-right">
                        {formatMoney(openAmount(invoice), currency)}
                      </dd>
                    </>
                  )}
                </dl>
                {invoice.monthly_service && (
                  <Alert>
                    <AlertTitle>Monatliche Leistung</AlertTitle>
                    <AlertDescription>
                      Der offene Betrag bezieht sich auf die
                      Zahlungsanforderung. Davon bereits als Forderung gebucht:{" "}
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
                    <h3 className="font-medium">Notizen</h3>
                    <p className="whitespace-pre-wrap break-words text-muted-foreground">
                      {invoice.notes}
                    </p>
                  </section>
                )}
                {!!invoice.attachments?.length && <section className="flex flex-col gap-3" aria-label="Originalanhänge">
                  <h3 className="text-sm font-medium">Originalanhänge</h3>
                  {invoice.attachments.map((attachment) => <div key={attachment.document_id} className="flex flex-col items-start gap-1">
                    <a className={`${buttonVariants({ variant: "outline" })} h-auto min-h-8 max-w-full whitespace-normal [overflow-wrap:anywhere]`} href={`/v1/invoices/${encodeURIComponent(invoice.id)}/attachments/${encodeURIComponent(attachment.document_id)}/file`} download>
                      <DownloadIcon data-icon="inline-start" />{attachment.filename}
                    </a>
                    {attachment.integrity !== "verified" && <p className="text-sm text-destructive">Originalintegrität nicht bestätigt. Der Download prüft die vorhandene Datei.</p>}
                  </div>)}
                </section>}

              </PillTabsContent>
              <PillTabsContent
                value="preview"
                className="flex min-h-0 flex-1 flex-col overflow-y-auto"
              >
                {view === "preview" &&
                  (!invoice.pdf_sha256 ? (
                    <div className="p-4 sm:p-6">
                      <Alert>
                        <AlertTitle>Kein archiviertes Original</AlertTitle>
                        <AlertDescription>
                          Kein Original-PDF vorhanden.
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
              <DrawerFooter className="flex-row flex-wrap justify-end gap-2 p-4 sm:px-6">
                {deleteAction}
                <Button variant="outline" onClick={close}>
                  Schließen
                </Button>
                {invoice.document_type === "invoice" && !invoice.archived &&
                  ["sent", "partial", "overdue"].includes(invoice.status) && (
                    <a
                      className={buttonVariants({ variant: "outline" })}
                      href={`/reminders?invoice_id=${encodeURIComponent(invoice.id)}`}
                    >
                      <BellRingIcon data-icon="inline-start" />Mahnung anlegen
                    </a>
                  )}
                {invoice.pdf_sha256 && (
                  <a className={buttonVariants()} href={`/v1/invoices/${encodeURIComponent(invoice.id)}/pdf`} download>
                    <DownloadIcon data-icon="inline-start" />Original-PDF
                  </a>
                )}
                {invoice.xml_sha256 && <a className={buttonVariants({ variant: "outline" })} href={`/v1/invoices/${encodeURIComponent(invoice.id)}/xrechnung`} download><DownloadIcon data-icon="inline-start" />Original-XML</a>}
              </DrawerFooter>
            </>
          )}
          {(!loaded || error) && <DrawerFooter className="flex-row justify-end p-4 sm:px-6">
            <Button variant="outline" onClick={close}>Schließen</Button>
          </DrawerFooter>}
        </PillTabs>
        <AlertDialog open={discard} onOpenChange={setDiscard}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Änderungen verwerfen?</AlertDialogTitle>
              <AlertDialogDescription>
                Deine ungespeicherten Eingaben gehen verloren. Der gespeicherte
                Entwurf bleibt unverändert.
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
