"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DownloadIcon, PaperclipIcon, UploadIcon, XIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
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
import { MAX_INVOICE_ATTACHMENTS } from "@/lib/invoices";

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
        Anhänge sind erst nach Prüfung von Konto und Mandant verfügbar.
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
  const [file, setFile] = useState<File | null>(null);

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
        setFile(null);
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
    setNotice(
      "Datei ausgewählt. Die Verknüpfung wird erst mit dem Entwurf gespeichert.",
    );
  }

  async function upload() {
    if (!file || uploadUncertain) return;
    const selectedFile = file;
    await run("Datei wird hochgeladen und geprüft", async (signal, current) => {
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
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setNotice(
        "Datei hochgeladen und ausgewählt. Noch nicht mit der Rechnung verknüpft. Dafür den Entwurf speichern.",
      );
    });
  }

  function loadExisting() {
    void run("Dokumentliste wird geladen", async (signal, current) => {
      const documents = await listInvoiceAttachments(userId, owner, signal);
      if (current()) setAvailable(documents);
    });
  }

  function addExisting(documentId: string) {
    void run("Dokument wird geprüft", async (signal, current) => {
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
    void run("Auswahl wird geprüft", async (signal, current) => {
      await currentInvoiceOwner(userId, owner);
      signal.throwIfAborted();
      if (!current()) return;
      latest.current.onChange(
        latest.current.value.filter((id) => id !== documentId),
      );
      setNotice(
        "Aus der Auswahl entfernt. Die Datei bleibt gespeichert. Bestehende Verknüpfungen ändern sich erst beim Speichern des Entwurfs.",
      );
    });
  }

  function download(documentId: string) {
    void run("Originaldatei wird geladen", async (signal, current) => {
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
    <FieldSet className="block min-w-0" aria-busy={!!busy}>
      <FieldLegend>Anhänge</FieldLegend>
      <FieldGroup>
        <FieldDescription>
          PDF, PNG oder JPEG, höchstens 5 MB je Datei und 20 Anhänge je
          Rechnung. Uploads speichern die Originaldatei dauerhaft. Die Auswahl
          wird erst beim Speichern mit dem Entwurf verknüpft. Entfernen oder
          Abbrechen löscht keine Datei.
        </FieldDescription>
        <FieldGroup>
          <Field data-disabled={locked || !!uploadUncertain}>
            <FieldLabel htmlFor={`${id}-file`}>Neue Datei</FieldLabel>
            <Input
              id={`${id}-file`}
              ref={fileInput}
              type="file"
              accept={INVOICE_ATTACHMENT_ACCEPT}
              disabled={locked || !!uploadUncertain}
              aria-describedby={`${id}-upload-note`}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
            <FieldDescription id={`${id}-upload-note`}>
              Erst „Hochladen und auswählen“ speichert die ausgewählte Datei.
            </FieldDescription>
            <Button
              className="h-auto min-h-8 w-fit max-w-full whitespace-normal"
              type="button"
              variant="outline"
              disabled={
                locked ||
                !!uploadUncertain ||
                !file ||

                value.length >= MAX_INVOICE_ATTACHMENTS
              }
              onClick={() => void upload()}
            >
              <UploadIcon data-icon="inline-start" />
              Hochladen und auswählen
            </Button>
          </Field>
          <Field data-disabled={locked}>
            <Button
              className="h-auto min-h-8 w-fit max-w-full whitespace-normal"
              type="button"
              variant="outline"
              disabled={locked}
              onClick={loadExisting}
            >
              <PaperclipIcon data-icon="inline-start" />
              {available === null
                ? "Vorhandene Datei auswählen"
                : "Dokumentliste aktualisieren"}
            </Button>
            {available !== null &&
              (options.length ? (
                <>
                  <FieldLabel htmlFor={`${id}-existing`}>
                    Vorhandenes Dokument hinzufügen
                  </FieldLabel>
                  <Select
                    value={null}
                    disabled={locked}
                    items={options.map((doc) => ({
                      value: doc.id,
                      label: [doc.filename, doc.number, doc.date].filter(Boolean).join(" · "),
                    }))}
                    onValueChange={(value) => {
                      if (typeof value === "string") addExisting(value);
                    }}
                  >
                    <SelectTrigger
                      id={`${id}-existing`}
                      className="w-full min-w-0"
                    >
                      <SelectValue placeholder="Datei wählen" />
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false}>
                      <SelectGroup>
                        {options.map((doc) => (
                          <SelectItem key={doc.id} value={doc.id}>
                            <span className="min-w-0 truncate">
                              {[doc.filename, doc.number, doc.date].filter(Boolean).join(" · ")}
                            </span>
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </>
              ) : (
                <FieldDescription>
                  Keine weiteren passenden PDF-, PNG- oder JPEG-Dateien bis
                  5 MB vorhanden.
                </FieldDescription>
              ))}
          </Field>
        </FieldGroup>
        {busy && (
          <FieldDescription role="status">
            <Spinner className="inline motion-reduce:animate-none" /> {busy}
          </FieldDescription>
        )}
        {uploadUncertain && (
          <Alert variant="destructive">
            <AlertTitle>Upload ungeklärt</AlertTitle>
            <AlertDescription className="break-words">
              {uploadUncertain}
            </AlertDescription>
          </Alert>
        )}
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Anhang nicht bestätigt</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {notice && <FieldDescription role="status">{notice}</FieldDescription>}
        {value.length === 0 ? (
          <FieldDescription>Keine Anhänge ausgewählt.</FieldDescription>
        ) : (
          <ul
            aria-label="Ausgewählte Anhänge"
            className="flex min-w-0 flex-col gap-3"
          >
            {value.map((documentId) => {
              const row = rows[documentId];
              const issue =
                row?.error ??
                (row?.document ? invoiceAttachmentIssue(row.document) : null);
              return (
                <li
                  key={documentId}
                  className="flex min-w-0 flex-col gap-2 rounded-lg border p-3"
                >
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <p className="min-w-0 flex-1 break-words text-sm">
                      {row?.document?.filename || documentId}
                    </p>
                    {added.includes(documentId) && (
                      <Badge variant="secondary">Noch zu speichern</Badge>
                    )}
                  </div>
                  {row?.document && (
                    <p className="break-words text-xs text-muted-foreground">
                      {[
                        row.document.number,
                        row.document.date,
                        `${new Intl.NumberFormat("de-DE").format(row.document.bytes)} Bytes`,
                      ].filter(Boolean).join(" · ")}
                    </p>
                  )}
                  {!row && (
                    <FieldDescription role="status">
                      Dokument wird geladen.
                    </FieldDescription>
                  )}
                  {issue && (
                    <Alert variant="destructive">
                      <AlertDescription>{issue}</AlertDescription>
                    </Alert>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={locked || !row?.document || !!issue}
                      aria-label={`${row?.document?.filename || documentId} herunterladen`}
                      onClick={() => download(documentId)}
                    >
                      <DownloadIcon data-icon="inline-start" />
                      Herunterladen
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={locked}
                      aria-label={`${row?.document?.filename || documentId} aus Auswahl entfernen`}
                      onClick={() => remove(documentId)}
                    >
                      <XIcon data-icon="inline-start" />
                      Entfernen
                    </Button>
                    {issue && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={locked}
                        onClick={() => setRefresh((value) => value + 1)}
                      >
                        Erneut prüfen
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </FieldGroup>
    </FieldSet>
  );
}
