"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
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
import { removalBlockReason, type RemovalRecord } from "@/lib/removal-api"
import { InvoiceRowMenu, InvoiceDeleteMenuItem } from "./invoice-row-menu"
import {
  Empty,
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

  function finalFocus() {
    return opener.current?.isConnected ? opener.current : refreshButton.current
  }

  function openForm(target: HTMLElement, template?: InvoiceTemplate) {
    if (formState || draftTemplate || deleteTarget) return
    opener.current = target
    setFormState(template ? { mode: "edit", template } : { mode: "create" })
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
      {headerActions && createPortal(
        <>
        <Button
          ref={refreshButton}
          variant="outline"
          size="icon"
          aria-label="Aktualisieren"
          disabled={templates === null && !error}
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
          </EmptyHeader>
          {!search.trim() && (
            <Button onClick={(event) => openForm(event.currentTarget)}>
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
                <TableHead scope="col" className="hidden md:table-cell">Kunde</TableHead>
                <TableHead scope="col" className="hidden w-24 lg:table-cell">Positionen</TableHead>
                <TableHead scope="col" className="hidden w-32 lg:table-cell">Geändert</TableHead>
                <TableHead scope="col" className="hidden w-28 xl:table-cell">Hinweise</TableHead>
                <TableHead scope="col" className="w-12">
                  <span className="sr-only">Aktionen</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((template) => (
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
                  <TableCell className="font-medium">
                    <button
                      type="button"
                      data-template-opener
                      aria-label={`Vorlage ${template.name} öffnen`}
                      className="rounded-sm text-left whitespace-normal [overflow-wrap:anywhere] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(event) => openForm(event.currentTarget, template)}
                    >
                      {template.name}
                    </button>
                    <span className="mt-1 block text-xs font-normal whitespace-normal text-muted-foreground [overflow-wrap:anywhere] md:hidden">{customerName(template, contacts)}</span>
                  </TableCell>
                  <TableCell className="hidden whitespace-normal [overflow-wrap:anywhere] md:table-cell">{customerName(template, contacts)}</TableCell>
                  <TableCell className="hidden tabular-nums lg:table-cell">{template.items.length}</TableCell>
                  <TableCell className="hidden lg:table-cell">{formatDate(template.updated_at)}</TableCell>
                  <TableCell className="hidden xl:table-cell">
                    {(template.required_field_issues?.length ?? 0) > 0 ? (
                      <Badge variant="secondary">Prüfen</Badge>
                    ) : (
                      <span className="text-sm text-muted-foreground">–</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <InvoiceRowMenu label={`Aktionen für Vorlage ${template.name}`} overlayOpen={!!formState || !!draftTemplate || !!deleteTarget}>
                      {(menuOpener) => <>
                        <DropdownMenuItem onClick={() => { const target = menuOpener(); if (target) openForm(target, template) }}>
                          <PencilIcon />Vorlage bearbeiten
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={template.archived} onClick={() => {
                          if (formState || draftTemplate || deleteTarget) return
                          opener.current = menuOpener()
                          setDraftTemplate(template)
                        }}><FileTextIcon />Rechnungsentwurf erstellen</DropdownMenuItem>
                        <InvoiceDeleteMenuItem
                          reason={template.archived || (template as RemovalRecord).can_delete === false || (template as RemovalRecord).delete_block_reason ? removalBlockReason(template as RemovalRecord) : null}
                          onClick={() => {
                            if (formState || draftTemplate || deleteTarget) return
                            opener.current = menuOpener()
                            setDeleteError(null)
                            setDeleteTarget(template)
                          }}
                        />
                      </>}
                    </InvoiceRowMenu>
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
        onOpenChange={(open) => {
          if (!open && !deleteBusy) {
            setDeleteTarget(null)
            setDeleteError(null)
          }
        }}
      >
        <AlertDialogContent finalFocus={finalFocus} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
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
