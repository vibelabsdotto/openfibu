"use client";

import { apiFetch } from "@/lib/changes"
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ExternalLinkIcon, FileTextIcon, RefreshCwIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import {
  currentInvoiceOwner,
  InvoiceApiError,
  type InvoiceOwner,
} from "@/lib/invoice-api";
import {
  draftPayload,
  InvoiceFieldError,
  missingDraftFields,
  type DraftForm,
  type FieldIssue,
} from "@/lib/invoices";

const PREVIEW_DELAY = 400;
const MAX_PDF_BYTES = 20 * 1024 * 1024;

function subscribeVisibility(onChange: () => void) {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}
const isDocumentVisible = () => document.visibilityState !== "hidden";
const serverVisibility = () => false;

type PreviewResult =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "incomplete"; fields: FieldIssue[] }
  | { status: "error"; message: string };

/** Mount only in the active preview panel. This never saves a draft. */
export function InvoicePreview({
  form,
  invoiceId,
  userId,
  owner,
}: {
  form: DraftForm;
  invoiceId?: string;
  userId?: string;
  owner?: InvoiceOwner;
}) {
  const visible = useSyncExternalStore(
    subscribeVisibility,
    isDocumentVisible,
    serverVisibility,
  );
  const request = useMemo(() => {
    try {
      const payload = draftPayload(form);
      return {
        body: JSON.stringify({
          ...payload,
          ...(invoiceId ? { invoice_id: invoiceId } : {}),
        }),
        // Any edit or identity change removes the old PDF in the same render,
        // even if the normalized payload happens to be unchanged.
        identity: JSON.stringify([form, invoiceId, userId, owner]),
      };
    } catch (error) {
      return {
        error:
          error instanceof InvoiceFieldError
            ? error.fields
            : [{ path: "", message: "Bitte prüfe deine Rechnungsangaben." }],
      };
    }
  }, [form, invoiceId, userId, owner]);

  const missing = missingDraftFields(form);
  if (request.error) return <IncompletePreview fields={request.error} />;
  if (!visible) return <PreviewLoading />;

  return (
    <RequestedPreview
      key={request.identity}
      body={request.body}
      missing={missing}
      userId={userId}
      owner={owner}
    />
  );
}

/**
 * Stored PDF of one document. For an issued invoice or a sent quote these are
 * the archived bytes; for a draft (`draft`) the server renders the saved state.
 */
export function InvoiceOriginalPreview({
  invoiceId,
  userId,
  owner,
  draft = false,
  documentType = "invoice",
}: {
  invoiceId: string;
  userId: string;
  owner: InvoiceOwner;
  draft?: boolean;
  documentType?: "invoice" | "quote";
}) {
  return (
    <RequestedPreview
      key={JSON.stringify([invoiceId, userId, owner])}
      originalId={invoiceId}
      userId={userId}
      owner={owner}
      label={storedLabels(draft, documentType)}
    />
  );
}

/** Live PDF of an unsaved quote form (POST /v1/quotes/preview). Never saves. */
export function QuotePreview({
  body,
  fields,
  userId,
  owner,
}: {
  /** JSON request body, or null while the form has errors. */
  body: string | null;
  fields: FieldIssue[];
  userId?: string;
  owner?: InvoiceOwner;
}) {
  const visible = useSyncExternalStore(
    subscribeVisibility,
    isDocumentVisible,
    serverVisibility,
  );
  if (body === null) return <IncompletePreview fields={fields} />;
  if (!visible) return <PreviewLoading />;
  return (
    <RequestedPreview
      key={JSON.stringify([body, userId, owner])}
      body={body}
      endpoint="/v1/quotes/preview"
      userId={userId}
      owner={owner}
      label={{
        status: "Vorschau mit deinen aktuellen Eingaben, nicht gespeichert",
        region: "PDF-Vorschau des Angebotsentwurfs",
        frame: "Angebotsentwurf als PDF mit allen Seiten",
      }}
    />
  );
}

type PreviewLabel = { status: string; region: string; frame: string };

function storedLabels(draft: boolean, documentType: "invoice" | "quote"): PreviewLabel {
  const quote = documentType === "quote";
  if (draft)
    return {
      status: "Gespeicherter Entwurf",
      region: quote ? "PDF des gespeicherten Angebotsentwurfs" : "PDF des gespeicherten Rechnungsentwurfs",
      frame: quote ? "Angebotsentwurf als PDF mit allen Seiten" : "Rechnungsentwurf als PDF mit allen Seiten",
    };
  return {
    status: "Archiviertes Original",
    region: "Archiviertes Original-PDF",
    frame: quote ? "Archiviertes Angebot als PDF mit allen Seiten" : "Archivierte Rechnung als PDF mit allen Seiten",
  };
}

const livePreviewLabel: PreviewLabel = {
  status: "Vorschau mit deinen aktuellen Eingaben, nicht gespeichert",
  region: "PDF-Vorschau des Entwurfs",
  frame: "Rechnungsentwurf als PDF mit allen Seiten",
};

function RequestedPreview({
  body,
  missing = [],
  originalId,
  endpoint = "/v1/invoices/preview",
  userId,
  owner,
  label = livePreviewLabel,
}: {
  body?: string;
  /** Local list shown when the server names no fields. */
  missing?: FieldIssue[];
  originalId?: string;
  /** POST target for live previews. */
  endpoint?: string;
  userId?: string;
  owner?: InvoiceOwner;
  label?: PreviewLabel;
}) {
  const [result, setResult] = useState<PreviewResult>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const ownerUserId = owner?.userId;
  const ownerTenantId = owner?.tenantId;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let objectUrl: string | undefined;
    let timedOut = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const debounce = setTimeout(async () => {
      timeout = setTimeout(() => {
        timedOut = true;
        controller.abort();
        if (active)
          setResult({
            status: "error",
            message: "Die Vorschau hat zu lange gedauert. Versuch es erneut.",
          });
      }, 30000);
      const current = () => active && !controller.signal.aborted;
      try {
        // Check the session before sending form data and before displaying it.
        const expectedUserId = userId ?? ownerUserId;
        const expectedOwner =
          ownerUserId && ownerTenantId
            ? { userId: ownerUserId, tenantId: ownerTenantId }
            : undefined;
        const confirmedOwner = expectedUserId
          ? await currentInvoiceOwner(expectedUserId, expectedOwner)
          : undefined;
        if (!current()) return;
        const response = await apiFetch(
          originalId
            ? `/v1/invoices/${encodeURIComponent(originalId)}/pdf`
            : endpoint,
          {
            method: originalId ? "GET" : "POST",
            mode: "same-origin",
            credentials: "same-origin",
            redirect: "error",
            cache: "no-store",
            headers: {
              ...(!originalId ? { "Content-Type": "application/json" } : {}),
              Accept: "application/pdf",
            },
            body,
            signal: controller.signal,
          },
        );
        if (!response.ok) {
          const error: unknown = await response.json().catch(() => null);
          const details =
            error && typeof error === "object" ? error : undefined;
          const fields =
            details && "fields" in details && Array.isArray(details.fields)
              ? details.fields.filter(
                  (field): field is FieldIssue =>
                    !!field &&
                    typeof field === "object" &&
                    typeof field.path === "string" &&
                    typeof field.message === "string",
                )
              : [];
          const code =
            details && "error" in details && typeof details.error === "string"
              ? details.error
              : "preview_failed";
          throw new InvoiceApiError(response.status, code, fields);
        }
        const pdf = await readPreviewPdf(response);
        if (!current()) return;
        if (expectedUserId)
          await currentInvoiceOwner(expectedUserId, confirmedOwner);
        if (!current()) return;
        objectUrl = URL.createObjectURL(pdf);
        setResult({ status: "ready", url: objectUrl });
      } catch (error) {
        if (!current() || timedOut) return;
        if (error instanceof InvoiceApiError && error.code === "invoice_logo_invalid_reference") {
          setResult({
            status: "error",
            message: "Das Logo im Firmenprofil fehlt oder ist beschädigt. Lade es im Firmenprofil neu hoch oder entferne es.",
          });
        } else if (error instanceof InvoiceApiError && error.status === 422) {
          setResult({ status: "incomplete", fields: error.fields });
        } else {
          setResult({
            status: "error",
            message:
              error instanceof Error && error.name === "Error"
                ? error.message
                : "Die Vorschau konnte nicht geladen werden. Prüfe deine Verbindung und versuche es erneut.",
          });
        }
      } finally {
        clearTimeout(timeout);
      }
    }, PREVIEW_DELAY);

    return () => {
      active = false;
      clearTimeout(debounce);
      clearTimeout(timeout);
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [body, originalId, endpoint, userId, ownerUserId, ownerTenantId, attempt]);

  if (result.status === "loading") return <PreviewLoading />;
  if (result.status === "incomplete")
    return <IncompletePreview fields={result.fields.length ? result.fields : missing} />;
  if (result.status === "error")
    return (
      <div className="flex min-h-80 flex-col gap-4 p-4 sm:p-6">
        <Alert variant="destructive">
          <AlertTitle>Vorschau nicht verfügbar</AlertTitle>
          <AlertDescription>{result.message}</AlertDescription>
        </Alert>
        <Button
          className="self-start"
          type="button"
          variant="outline"
          onClick={() => {
            setResult({ status: "loading" });
            setAttempt((value) => value + 1);
          }}
        >
          <RefreshCwIcon data-icon="inline-start" />
          Erneut versuchen
        </Button>
      </div>
    );

  return (
    <section
      aria-label={label.region}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" role="status">
          {label.status}
        </p>
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={
            <a href={result.url} target="_blank" rel="noopener noreferrer" />
          }
        >
          <ExternalLinkIcon data-icon="inline-start" />
          In neuem Tab öffnen
        </Button>
      </div>
      <iframe
        src={`${result.url}#toolbar=0&navpanes=0&view=FitH`}
        title={label.frame}
        referrerPolicy="no-referrer"
        className="min-h-80 w-full flex-1 rounded-lg border bg-muted"
      />
    </section>
  );
}

async function readPreviewPdf(response: Response): Promise<Blob> {
  if (
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
    "application/pdf"
  ) {
    await response.body?.cancel();
    throw new Error("Der Server hat keine PDF-Vorschau zurückgegeben.");
  }
  if (Number(response.headers.get("content-length")) > MAX_PDF_BYTES) {
    await response.body?.cancel();
    throw new Error("Die PDF-Vorschau ist zu groß für die Anzeige.");
  }
  if (!response.body)
    throw new Error("Der Server hat eine leere PDF-Vorschau zurückgegeben.");

  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PDF_BYTES) {
        await reader.cancel();
        throw new Error("Die PDF-Vorschau ist zu groß für die Anzeige.");
      }
      chunks.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }
  const pdf = new Blob(chunks, { type: "application/pdf" });
  if ((await pdf.slice(0, 5).text()) !== "%PDF-")
    throw new Error("Die PDF-Vorschau konnte nicht bestätigt werden.");
  return pdf;
}

function PreviewLoading() {
  return (
    <Empty className="min-h-80" role="status" aria-live="polite">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Spinner aria-hidden="true" className="motion-reduce:animate-none" />
        </EmptyMedia>
        <EmptyTitle>Vorschau wird erstellt</EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
}

function IncompletePreview({ fields }: { fields: FieldIssue[] }) {
  return (
    <div className="flex min-h-80 flex-col gap-4 p-4 sm:p-6">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileTextIcon />
          </EmptyMedia>
          <EmptyTitle>Für die Vorschau fehlen noch Angaben</EmptyTitle>
          <EmptyDescription>
            Ergänze sie unter Daten, dann erscheint hier das PDF.
            {fields.length === 0 && " Prüf vor allem Kunde, Rechnungsdatum und die Positionen."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
      {fields.length > 0 && (
        <Alert role="status">
          <AlertTitle>Es fehlt</AlertTitle>
          <AlertDescription>
            <ul className="flex list-disc flex-col gap-1 pl-4">
              {fields.slice(0, 8).map((field, index) => {
                const item = /^items\.(\d+)\./.exec(field.path);
                return (
                  <li key={`${field.path}:${index}`} className="break-words">
                    {item ? `Position ${Number(item[1]) + 1}: ` : ""}
                    {field.message}
                  </li>
                );
              })}
            </ul>
            {fields.length > 8 && (
              <p className="mt-2">
                Weitere Hinweise stehen an den Feldern.
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
