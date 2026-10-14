"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  FilePlusIcon,
  FileTextIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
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
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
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
import { Spinner } from "@/components/ui/spinner"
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
import { removalBlockReason, type RemovalRecord } from "@/lib/removal-api"
import { InvoiceDeleteMenuItem, InvoiceRowMenu } from "./invoice-row-menu"
import { InvoiceTemplateDraftDialog } from "./invoice-template-draft-dialog"
import { InvoiceTemplateForm } from "./invoice-template-form"

function customerName(
  template: InvoiceTemplate,
  contacts: Map<string, InvoiceContact>,
): string {
  const contact = template.contact_id
    ? contacts.get(template.contact_id)
    : undefined
  return contact?.display_name || template.buyer_snapshot?.name || "–"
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
  headerActions,
}: {
  today: string
  owner: InvoiceOwner
  headerActions: HTMLDivElement | null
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
  const opener = useRef<HTMLElement | null>(null)
  const refreshButton = useRef<HTMLButtonElement | null>(null)
  const overlayOpen = !!formState || !!draftTemplate || !!deleteTarget

  function finalFocus() {
    return opener.current?.isConnected ? opener.current : refreshButton.current
  }

  function openForm(target: HTMLElement | null, template?: InvoiceTemplate) {
    if (overlayOpen) return
    opener.current = target
    setFormState(template ? { mode: "edit", template } : { mode: "create" })
  }

  function openDraft(target: HTMLElement | null, template: InvoiceTemplate) {
    if (overlayOpen || template.archived) return
    opener.current = target
    setDraftTemplate(template)
  }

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

  const query = search.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!query) return templates ?? []
    return (templates ?? []).filter((template) =>
      [template.name, customerName(template, contacts), template.notes]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query),
    )
  }, [templates, query, contacts])

  const saved = useCallback(
    (template: InvoiceTemplate, created: boolean) => {
      toast.add({
        title: created ? "Vorlage angelegt" : "Änderungen gespeichert",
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

  const loading = templates === null && !error
  const hasTemplates = (templates?.length ?? 0) > 0

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {headerActions && createPortal(
        <>
          <Button
            ref={refreshButton}
            variant="outline"
            size="icon"
            aria-label="Aktualisieren"
            disabled={loading}
            onClick={() => setRevision((value) => value + 1)}
          >
            <RefreshCwIcon />
          </Button>
          <Button
            className="w-fit shrink-0"
            onClick={(event) => openForm(event.currentTarget)}
          >
            <PlusIcon data-icon="inline-start" />
            Vorlage anlegen
          </Button>
        </>,
        headerActions,
      )}

      {hasTemplates && (
        <InputGroup className="min-w-0 sm:max-w-sm">
          <InputGroupInput
            type="search"
            aria-label="Vorlagen durchsuchen"
            placeholder="Name oder Kunde suchen …"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
      )}

      {error ? (
        <Alert variant="destructive">
          <AlertTitle>Vorlagen nicht geladen</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            {error}
            <Button
              variant="outline"
              onClick={() => setRevision((value) => value + 1)}
            >
              Erneut laden
            </Button>
          </AlertDescription>
        </Alert>
      ) : templates === null ? (
        <div
          role="status"
          aria-label="Vorlagen werden geladen"
          className="flex flex-col gap-3 rounded-xl border bg-background p-4"
        >
          <Skeleton className="h-8 w-full" />
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <Empty className="min-h-72 rounded-xl border bg-background">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              {query ? <SearchIcon /> : <FileTextIcon />}
            </EmptyMedia>
            <EmptyTitle>
              {query ? "Keine passende Vorlage" : "Noch keine Vorlagen"}
            </EmptyTitle>
            <EmptyDescription>
              {query
                ? `Keine Vorlage enthält „${search.trim()}“.`
                : "Lege wiederkehrende Rechnungen einmal als Vorlage an und erstelle daraus jeden Monat einen Entwurf."}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {query ? (
              <Button variant="outline" onClick={() => setSearch("")}>
                Suche zurücksetzen
              </Button>
            ) : (
              <Button onClick={(event) => openForm(event.currentTarget)}>
                <PlusIcon data-icon="inline-start" />
                Vorlage anlegen
              </Button>
            )}
          </EmptyContent>
        </Empty>
      ) : (
        <div className="min-w-0 overflow-x-auto rounded-xl border bg-background">
          <Table aria-label="Rechnungsvorlagen" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Name</TableHead>
                <TableHead scope="col" className="hidden md:table-cell">Kunde</TableHead>
                <TableHead scope="col" className="hidden w-28 text-right lg:table-cell">Positionen</TableHead>
                <TableHead scope="col" className="hidden w-32 lg:table-cell">Geändert</TableHead>
                <TableHead scope="col" className="w-12">
                  <span className="sr-only">Aktionen</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((template) => {
                const incomplete = (template.required_field_issues?.length ?? 0) > 0
                return (
                  <TableRow
                    key={template.id}
                    className="cursor-pointer"
                    onClick={(event) => {
                      const target = event.target
                      if (!(target instanceof Element) || !event.currentTarget.contains(target)) return
                      const control = target.closest("button, a, input, select, textarea, [role='button'], [role='checkbox']")
                      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || (control && event.currentTarget.contains(control)) || window.getSelection()?.toString()) return
                      const nameButton = event.currentTarget.querySelector<HTMLButtonElement>("[data-template-opener]")
                      if (nameButton) openForm(nameButton, template)
                    }}
                  >
                    <TableCell className="whitespace-normal">
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <Button
                          data-template-opener
                          variant="link"
                          aria-label={`Vorlage ${template.name} bearbeiten`}
                          className="h-auto justify-start p-0 text-left font-medium whitespace-normal text-foreground [overflow-wrap:anywhere]"
                          onClick={(event) => openForm(event.currentTarget, template)}
                        >
                          {template.name}
                        </Button>
                        {incomplete && <Badge variant="outline">Angaben fehlen</Badge>}
                        {template.archived && <Badge variant="secondary">Archiviert</Badge>}
                      </div>
                      <span className="mt-1 block text-xs text-muted-foreground [overflow-wrap:anywhere] md:hidden">
                        {customerName(template, contacts)}
                      </span>
                    </TableCell>
                    <TableCell className="hidden whitespace-normal [overflow-wrap:anywhere] md:table-cell">
                      {customerName(template, contacts)}
                    </TableCell>
                    <TableCell className="hidden text-right tabular-nums lg:table-cell">{template.items.length}</TableCell>
                    <TableCell className="hidden tabular-nums lg:table-cell">{formatDate(template.updated_at)}</TableCell>
                    <TableCell>
                      <InvoiceRowMenu label={`Aktionen für Vorlage ${template.name}`} overlayOpen={overlayOpen}>
                        {(menuOpener) => <>
                          <DropdownMenuItem disabled={template.archived} onClick={() => openDraft(menuOpener(), template)}>
                            <FilePlusIcon />Rechnungsentwurf erstellen
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => openForm(menuOpener(), template)}>
                            <PencilIcon />Vorlage bearbeiten
                          </DropdownMenuItem>
                          <InvoiceDeleteMenuItem
                            label="Vorlage löschen"
                            reason={template.archived || (template as RemovalRecord).can_delete === false || (template as RemovalRecord).delete_block_reason ? removalBlockReason(template as RemovalRecord) : null}
                            onClick={() => {
                              if (overlayOpen) return
                              opener.current = menuOpener()
                              setDeleteError(null)
                              setDeleteTarget(template)
                            }}
                          />
                        </>}
                      </InvoiceRowMenu>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {templates !== null && query && filtered.length > 0
          ? `${filtered.length} von ${templates.length} Vorlagen`
          : ""}
      </p>

      {formState && (
        <InvoiceTemplateForm
          key={formState.mode === "edit" ? formState.template.id : "new"}
          owner={owner}
          customers={customers}
          initial={formState.mode === "edit" ? formState.template : null}
          finalFocus={finalFocus}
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
          finalFocus={finalFocus}
          onClose={() => setDraftTemplate(null)}
        />
      )}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open, details) => {
          if (open) return
          if (deleteBusy) {
            details.cancel()
            return
          }
          setDeleteTarget(null)
          setDeleteError(null)
        }}
      >
        <AlertDialogContent finalFocus={finalFocus} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">
              {deleteTarget ? `„${deleteTarget.name}“ löschen?` : "Vorlage löschen?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              Bereits erstellte Rechnungsentwürfe bleiben erhalten. Das Löschen
              lässt sich nicht rückgängig machen.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleteError && (
            <Alert variant="destructive">
              <AlertTitle>Vorlage nicht gelöscht</AlertTitle>
              <AlertDescription>{deleteError}</AlertDescription>
            </Alert>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleteBusy}>Abbrechen</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteBusy}
              onClick={() => void confirmDelete()}
            >
              {deleteBusy && <Spinner data-icon="inline-start" aria-hidden />}
              Vorlage löschen
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
