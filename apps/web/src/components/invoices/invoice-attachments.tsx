"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DownloadIcon, FileIcon, PaperclipIcon, UploadIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  currentInvoiceOwner,
  downloadInvoiceAttachment,
  INVOICE_ATTACHMENT_ACCEPT,
  InvoiceAttachmentUploadError,
  invoiceAttachmentIssue,
  invoiceError,
  listInvoiceAttachments,
  readInvoiceAttachment,
  uploadInvoiceAttachment,
  type InvoiceAttachment,
  type InvoiceOwner,
} from "@/lib/invoice-api";
import { formatDate, isIsoDate, MAX_INVOICE_ATTACHMENTS } from "@/lib/invoices";

export type InvoiceAttachmentsProps = {
  value: string[];
  onChange: (documentIds: string[]) => void;
  userId: string;
  owner?: InvoiceOwner;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
};

/** Uploads store originals, onChange only stages links for the parent draft save. */
export function InvoiceAttachments(props: InvoiceAttachmentsProps) {
  const { userId, owner } = props;
  if (!owner || owner.userId !== userId)
    return (
      <FieldDescription>
        Anhänge sind verfügbar, sobald dein Konto geprüft ist.
      </FieldDescription>
    );
  return (
    <OwnedAttachments
      key={JSON.stringify([userId, owner.userId, owner.tenantId])}
      {...props}
      owner={owner}
    />
  );
}

type AttachmentRow = { document?: InvoiceAttachment; error?: string };

function OwnedAttachments({
  value,
  onChange,
  userId,
  owner,
  disabled = false,
  onBusyChange,
}: InvoiceAttachmentsProps & { owner: InvoiceOwner }) {
  const id = useId();

  const [rows, setRows] = useState<Record<string, AttachmentRow>>({});
  const [available, setAvailable] = useState<InvoiceAttachment[] | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadUncertain, setUploadUncertain] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const action = useRef<AbortController | null>(null);
  const alive = useRef(false);
  const latest = useRef({ value, onChange, disabled });
  const fileInput = useRef<HTMLInputElement>(null);
  const objectUrls = useRef(new Set<string>());
  const selectedKey = JSON.stringify(value);
  const ownerUserId = owner.userId;
  const ownerTenantId = owner.tenantId;

  useLayoutEffect(() => {
    latest.current = { value, onChange, disabled };
    // A save/lock must not acquire an attachment after taking its payload snapshot.
    if (disabled) action.current?.abort();
  }, [value, onChange, disabled]);

  useEffect(() => {
    alive.current = true;
    const urls = objectUrls.current;
    return () => {
      alive.current = false;
      action.current?.abort();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(30000),
    ]);
    const ids: string[] = JSON.parse(selectedKey);
    const expectedOwner = { userId: ownerUserId, tenantId: ownerTenantId };
    void Promise.all(
      ids.map(async (documentId) => {
        try {
          const document = await readInvoiceAttachment(
            documentId,
            userId,
            expectedOwner,
            signal,
          );
          if (!controller.signal.aborted)
            setRows((current) => ({ ...current, [documentId]: { document } }));
        } catch (failure) {
          if (!controller.signal.aborted)
            setRows((current) => ({
              ...current,
              [documentId]: { error: invoiceError(failure) },
            }));
        }
      }),
    );
    return () => controller.abort();
  }, [selectedKey, userId, ownerUserId, ownerTenantId, refresh]);

  async function run(
    label: string,
    work: (signal: AbortSignal, current: () => boolean) => Promise<void>,
  ) {
    if (action.current || latest.current.disabled) return;
    const controller = new AbortController();
    action.current = controller;
    onBusyChange?.(true);
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(60000),
    ]);
    const current = () =>
      alive.current && !signal.aborted && !latest.current.disabled;
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      await work(signal, current);
    } catch (failure) {
      if (!alive.current) return;
      if (failure instanceof InvoiceAttachmentUploadError) {
        setUploadUncertain(
          `${failure.message}${failure.documentId ? ` Dokument-ID: ${failure.documentId}` : ""}`,
        );
        if (fileInput.current) fileInput.current.value = "";
      } else setError(invoiceError(failure));
    } finally {
      if (action.current === controller) action.current = null;
      onBusyChange?.(false);
      if (alive.current) setBusy(null);
    }
  }

  function select(document: InvoiceAttachment, current: () => boolean) {
    if (!current()) return;
    const issue = invoiceAttachmentIssue(document);
    if (issue) throw new Error(issue);
    setRows((rows) => ({ ...rows, [document.id]: { document } }));
    if (!latest.current.value.includes(document.id)) {
      if (latest.current.value.length >= MAX_INVOICE_ATTACHMENTS)
        throw new Error(
          "Höchstens 20 Anhänge je Rechnung auswählen. Die Datei bleibt gespeichert.",
        );
      latest.current.onChange([...latest.current.value, document.id]);
      setAdded((ids) => [
        ...ids.filter((id) => id !== document.id),
        document.id,
      ]);
    }
    setNotice("Ausgewählt. Mit dem Entwurf speichern, um sie anzuhängen.");
  }

  async function upload(selectedFile: File | null) {
    if (!selectedFile || uploadUncertain) return;
    await run("Datei wird hochgeladen", async (signal, current) => {
      const document = await uploadInvoiceAttachment(
        selectedFile,
        userId,
        owner,
        signal,
      );
      if (!current()) return;
      select(document, current);
      setAvailable((docs) =>
        docs
          ? [...docs.filter((doc) => doc.id !== document.id), document]
          : docs,
      );
      if (fileInput.current) fileInput.current.value = "";
      setNotice("Hochgeladen. Mit dem Entwurf speichern, um sie anzuhängen.");
    });
  }

  function loadExisting() {
    void run("Belege werden geladen", async (signal, current) => {
      const documents = await listInvoiceAttachments(userId, owner, signal);
      if (current()) setAvailable(documents);
    });
  }

  function addExisting(documentId: string) {
    void run("Beleg wird geprüft", async (signal, current) => {
      const document = await readInvoiceAttachment(
        documentId,
        userId,
        owner,
        signal,
      );
      select(document, current);
    });
  }

  function remove(documentId: string) {
    void run("Wird entfernt", async (signal, current) => {
      await currentInvoiceOwner(userId, owner);
      signal.throwIfAborted();
      if (!current()) return;
      latest.current.onChange(
        latest.current.value.filter((id) => id !== documentId),
      );
      setNotice("Entfernt. Die Datei selbst bleibt unter Belege erhalten.");
    });
  }

  function download(documentId: string) {
    void run("Datei wird geladen", async (signal, current) => {
      const { blob, filename } = await downloadInvoiceAttachment(
        documentId,
        userId,
        owner,
        signal,
      );
      if (!current()) return;
      const url = URL.createObjectURL(blob);
      objectUrls.current.add(url);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        objectUrls.current.delete(url);
      }, 5000);
    });
  }

  const locked = disabled || !!busy;
  const options = available?.filter((doc) => !value.includes(doc.id)) ?? [];

  return (
    <FieldSet className="min-w-0 gap-3" aria-busy={!!busy}>
      <FieldLegend className="mb-0">Anhänge</FieldLegend>
      <FieldDescription>
        PDF, PNG oder JPEG bis 5 MB, höchstens {MAX_INVOICE_ATTACHMENTS}{" "}
        Dateien. Hochgeladene Dateien landen auch unter Belege.
      </FieldDescription>
      <input
        id={`${id}-file`}
        ref={fileInput}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        accept={INVOICE_ATTACHMENT_ACCEPT}
        disabled={locked || !!uploadUncertain}
        onChange={(event) => void upload(event.target.files?.[0] ?? null)}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={
            locked ||
            !!uploadUncertain ||
            value.length >= MAX_INVOICE_ATTACHMENTS
          }
          onClick={() => fileInput.current?.click()}
        >
          <UploadIcon data-icon="inline-start" />
          Datei hochladen
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={locked}
          onClick={loadExisting}
        >
          <PaperclipIcon data-icon="inline-start" />
          {available === null ? "Aus Belegen wählen" : "Belege neu laden"}
        </Button>
      </div>
      {available !== null &&
        (options.length ? (
          <Field data-disabled={locked}>
            <FieldLabel htmlFor={`${id}-existing`}>Beleg anhängen</FieldLabel>
            <Select
              value={null}
              disabled={locked}
              items={options.map((doc) => ({
                value: doc.id,
                label: [doc.filename, doc.number, docDate(doc.date)].filter(Boolean).join(", "),
              }))}
              onValueChange={(value) => {
                if (typeof value === "string") addExisting(value);
              }}
            >
              <SelectTrigger id={`${id}-existing`} className="w-full min-w-0">
                <SelectValue placeholder="Beleg wählen" />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {options.map((doc) => (
                    <SelectItem key={doc.id} value={doc.id}>
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{doc.filename}</span>
                        <span className="text-xs text-muted-foreground">
                          {[doc.number, docDate(doc.date)].filter(Boolean).join(", ")}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        ) : (
          <FieldDescription>Keine weiteren passenden Belege vorhanden.</FieldDescription>
        ))}
      {busy && (
        <FieldDescription role="status" className="flex items-center gap-2">
          <Spinner className="motion-reduce:animate-none" /> {busy}
        </FieldDescription>
      )}
      {uploadUncertain && (
        <Alert variant="destructive">
          <AlertTitle>Upload nicht bestätigt</AlertTitle>
          <AlertDescription className="break-words">
            {uploadUncertain} Prüf unter Belege, ob die Datei angekommen ist, und lade die Seite neu.
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertTitle>Anhang nicht übernommen</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {notice && !busy && <FieldDescription role="status">{notice}</FieldDescription>}
      {value.length > 0 && (
        <ItemGroup aria-label="Ausgewählte Anhänge" className="gap-2">
          {value.map((documentId) => {
            const row = rows[documentId];
            const issue =
              row?.error ??
              (row?.document ? invoiceAttachmentIssue(row.document) : null);
            const name = row?.document?.filename || documentId;
            return (
              <Item key={documentId} variant="outline" size="sm" className="flex-wrap">
                <ItemMedia variant="icon">
                  <FileIcon />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle className="max-w-full break-all">
                    {name}
                    {added.includes(documentId) && (
                      <Badge variant="secondary">Noch nicht gespeichert</Badge>
                    )}
                  </ItemTitle>
                  <ItemDescription>
                    {!row
                      ? "Wird geladen …"
                      : row.document
                        ? [row.document.number, formatBytes(row.document.bytes)].filter(Boolean).join(", ")
                        : null}
                  </ItemDescription>
                  {issue && <p className="text-sm text-destructive">{issue}</p>}
                </ItemContent>
                <ItemActions>
                  {issue && (
                    <Button type="button" variant="outline" size="sm" disabled={locked}
                      onClick={() => setRefresh((value) => value + 1)}>
                      Erneut prüfen
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={locked || !row?.document || !!issue}
                    aria-label={`${name} herunterladen`}
                    onClick={() => download(documentId)}
                  >
                    <DownloadIcon />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={locked}
                    aria-label={`${name} entfernen`}
                    onClick={() => remove(documentId)}
                  >
                    <XIcon />
                  </Button>
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      )}
    </FieldSet>
  );
}

function docDate(value: string | null | undefined) {
  return value ? (isIsoDate(value) ? formatDate(value) : value) : null;
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes)) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(bytes / 1024 / 1024)} MB`;
}
