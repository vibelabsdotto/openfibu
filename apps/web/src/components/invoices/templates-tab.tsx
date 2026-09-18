"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  FileTextIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react"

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
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { toast } from "@/components/ui/toast"
import {
  currentInvoiceOwner,
  loadContacts,
  type InvoiceOwner,
} from "@/lib/invoice-api"
import type { InvoiceContact } from "@/lib/invoices"
import {
  deleteTemplate,
  fetchTemplates,
  templateError,
  TemplateApiError,
  type InvoiceTemplate,
} from "@/lib/invoice-templates"
import { InvoiceTemplateDraftDialog } from "./invoice-template-draft-dialog"
import { InvoiceTemplateForm } from "./invoice-template-form"

function customerName(
  template: InvoiceTemplate,
  contacts: Map<string, InvoiceContact>,
): string {
  const contact = template.contact_id
    ? contacts.get(template.contact_id)
    : undefined
  return (
    contact?.display_name ||
    template.buyer_snapshot?.name ||
    "–"
  )
}

function formatDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("de-DE", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      })
}

export function TemplatesTab({
  today,
  owner,
}: {
  today: string
  owner: InvoiceOwner
}) {
  const [revision, setRevision] = useState(0)
  const [templates, setTemplates] = useState<InvoiceTemplate[] | null>(null)
  const [contacts, setContacts] = useState<Map<string, InvoiceContact>>(
    () => new Map(),
  )
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [formState, setFormState] = useState<
    | { mode: "create" }
    | { mode: "edit"; template: InvoiceTemplate }
    | null
  >(null)
  const [draftTemplate, setDraftTemplate] = useState<InvoiceTemplate | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<InvoiceTemplate | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    void (async () => {
      await currentInvoiceOwner(owner.userId, owner)
      signal.throwIfAborted()
      const [rows, contactRows] = await Promise.all([
        fetchTemplates(signal),
        loadContacts(signal),
      ])
      await currentInvoiceOwner(owner.userId, owner)
      signal.throwIfAborted()
      setContacts(new Map(contactRows.map((contact) => [contact.id, contact])))
      setTemplates(rows)
      setError(null)
    })().catch((cause) => {
      if (!controller.signal.aborted) {
        setError(templateError(cause))
        setTemplates(null)
      }
    })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision])

  const customers = useMemo(
    () =>
      [...contacts.values()]
        .filter((contact) => contact.types.includes("customer"))
        .sort((a, b) => a.display_name.localeCompare(b.display_name, "de")),
    [contacts],
  )
  const sellers = useMemo(
    () =>
      [...contacts.values()]
        .filter(
          (contact) =>
            contact.types.includes("own") && contact.entity_type === "company",
        )
        .sort((a, b) => a.display_name.localeCompare(b.display_name, "de")),
    [contacts],
  )

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return templates ?? []
    return (templates ?? []).filter((template) =>
      [
        template.name,
        customerName(template, contacts),
        template.notes,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query),
    )
  }, [templates, search, contacts])

  const saved = useCallback(
    (template: InvoiceTemplate, created: boolean) => {
      toast.add({
        title: created ? "Vorlage angelegt" : "Vorlage gespeichert",
        description: template.name,
        type: "success",
        priority: "low",
        timeout: 5000,
      })
      setFormState(null)
      setRevision((value) => value + 1)
    },
    [],
  )

  async function confirmDelete() {
    if (!deleteTarget || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await deleteTemplate(deleteTarget.id, owner)
      toast.add({
        title: "Vorlage gelöscht",
        description: deleteTarget.name,
        type: "success",
        priority: "low",
        timeout: 5000,
      })
      setDeleteTarget(null)
      setRevision((value) => value + 1)
    } catch (cause) {
      setDeleteError(
        cause instanceof TemplateApiError
          ? cause.message
          : templateError(cause),
      )
    } finally {
      setDeleteBusy(false)
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <p className="text-sm text-muted-foreground">
          Wiederverwendbare, kundenbezogene Vorlagen mit Positionen,
          Zahlungsvereinbarung und Leistungszeiträumen. Jede Verwendung erzeugt
          einen eigenständigen Entwurf.
        </p>
        <Button
          className="w-fit shrink-0"
          onClick={() => setFormState({ mode: "create" })}
        >
          <PlusIcon data-icon="inline-start" />
          Vorlage anlegen
        </Button>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1">
          <InputGroupInput
            aria-label="Vorlagen durchsuchen"
            placeholder="Name oder Kunde suchen …"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        <Button
          variant="outline"
          size="icon"
          aria-label="Vorlagen aktualisieren"
          disabled={templates === null && !error}
          onClick={() => setRevision((value) => value + 1)}
        >
          <RefreshCwIcon />
        </Button>
      </div>

      {error || (templates !== null && !Array.isArray(templates)) ? (
        <Alert variant="destructive">
          <AlertTitle>Vorlagen nicht geladen</AlertTitle>
          <AlertDescription>
            {error ?? "Die Antwort enthält keine bestätigte Vorlagenliste."}
            <Button
              variant="outline"
              className="w-fit"
              onClick={() => setRevision((value) => value + 1)}
            >
              Erneut versuchen
            </Button>
          </AlertDescription>
        </Alert>
      ) : templates === null ? (
        <div
          role="status"
          aria-label="Vorlagen werden geladen"
          className="flex flex-col gap-3 rounded-xl border p-4"
        >
          <Skeleton className="h-8 w-full" />
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-14 w-full" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Empty className="min-h-72 rounded-xl border bg-background">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileTextIcon />
            </EmptyMedia>
            <EmptyTitle>
              {search.trim() ? "Keine passenden Vorlagen" : "Noch keine Vorlagen"}
            </EmptyTitle>
            <EmptyDescription>
              {search.trim()
                ? "Ändere die Suche."
                : "Lege eine kundenbezogene Vorlage mit Positionen und Zahlungsvereinbarung an."}
            </EmptyDescription>
          </EmptyHeader>
          {!search.trim() && (
            <Button onClick={() => setFormState({ mode: "create" })}>
              <PlusIcon data-icon="inline-start" />
              Vorlage anlegen
            </Button>
          )}
        </Empty>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-xl border bg-background">
          <Table aria-label="Rechnungsvorlagen" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col">Kunde</TableHead>
                <TableHead scope="col" className="w-24">Positionen</TableHead>
                <TableHead scope="col" className="w-32">Geändert</TableHead>
                <TableHead scope="col" className="w-28">Hinweise</TableHead>
                <TableHead scope="col" className="w-56">
                  <span className="sr-only">Aktionen</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((template) => (
                <TableRow key={template.id}>
                  <TableCell className="font-medium">{template.name}</TableCell>
                  <TableCell>{customerName(template, contacts)}</TableCell>
                  <TableCell className="tabular-nums">{template.items.length}</TableCell>
                  <TableCell>{formatDate(template.updated_at)}</TableCell>
                  <TableCell>
                    {(template.required_field_issues?.length ?? 0) > 0 ? (
                      <Badge variant="secondary">Prüfen</Badge>
                    ) : (
                      <span className="text-sm text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setDraftTemplate(template)}
                      >
                        Entwurf
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Vorlage ${template.name} bearbeiten`}
                        onClick={() => setFormState({ mode: "edit", template })}
                      >
                        <PencilIcon />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Vorlage ${template.name} löschen`}
                        className="text-destructive"
                        onClick={() => {
                          setDeleteError(null)
                          setDeleteTarget(template)
                        }}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p role="status" className="text-sm text-muted-foreground">
        {templates !== null && `${filtered.length} von ${templates.length} Vorlagen`}
      </p>

      {formState && (
        <InvoiceTemplateForm
          key={formState.mode === "edit" ? formState.template.id : "new"}
          owner={owner}
          customers={customers}
          initial={formState.mode === "edit" ? formState.template : null}
          onSaved={(template) => saved(template, formState.mode === "create")}
          onClose={() => setFormState(null)}
        />
      )}
      {draftTemplate && (
        <InvoiceTemplateDraftDialog
          key={draftTemplate.id}
          owner={owner}
          template={draftTemplate}
          sellers={sellers}
          today={today}
          onClose={() => setDraftTemplate(null)}
        />
      )}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open && !deleteBusy) {
            setDeleteTarget(null)
            setDeleteError(null)
          }
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">
              {deleteTarget ? `„${deleteTarget.name}“ löschen?` : "Vorlage löschen?"}
            </AlertDialogTitle>
            <AlertDialogDescription className="[overflow-wrap:anywhere]">
              Bereits erzeugte Rechnungsentwürfe bleiben erhalten. Wurde die Vorlage
              bereits verwendet, kann der Server die Löschung zum Schutz früherer
              Aufträge verweigern. Die Löschung lässt sich nicht rückgängig machen.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <Alert variant="destructive">
              <AlertTitle>Nicht gelöscht</AlertTitle>
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>Abbrechen</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              className="h-auto min-h-8 whitespace-normal"
              disabled={deleteBusy}
              onClick={() => void confirmDelete()}
            >
              {deleteBusy ? "Wird geprüft …" : "Wirklich löschen"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
