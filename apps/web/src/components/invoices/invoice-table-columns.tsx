"use client";

import { useRef } from "react";
import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_basic,
  sortFn_text,
  tableFeatures,
  type Column,
} from "@tanstack/react-table";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  FileTextIcon,
  PencilIcon,
} from "lucide-react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RemovalAction } from "@/components/removal/removal-workflow";
import { removalBlockReason } from "@/lib/removal-api";
import type { InvoiceOwner } from "@/lib/invoice-api";
import { InvoiceRowMenu, InvoiceDeleteMenuItem } from "./invoice-row-menu";
import {
  buyerName,
  formatDate,
  formatMoney,
  isOverdue,
  openAmount,
  openStatuses,
  statusLabels,
  type Invoice,
} from "@/lib/invoices";

type InvoiceColumnMeta = {
  headerClassName?: string;
  cellClassName?: string;
};

export const invoiceTableFeatures = tableFeatures({
  columnFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic, text: sortFn_text },
  columnMeta: {} as InvoiceColumnMeta,
});

type InvoiceTableFeatures = typeof invoiceTableFeatures;
export type OpenInvoice = (id: string, opener: HTMLElement) => void;
const columnHelper = createColumnHelper<InvoiceTableFeatures, Invoice>();
const germanCollator = new Intl.Collator("de-DE", {
  numeric: true,
  sensitivity: "base",
});

function InvoiceStatus({
  invoice,
  today,
}: {
  invoice: Invoice;
  today: string;
}) {
  const overdue = !invoice.archived && invoice.document_type === "invoice" && isOverdue(invoice, today);
  return (
    <Badge
      variant={
        overdue
          ? "destructive"
          : invoice.status === "draft" || invoice.status === "cancelled"
            ? "outline"
            : "secondary"
      }
    >
      {overdue
        ? "Überfällig"
        : (statusLabels[invoice.status] ?? invoice.status)}
    </Badge>
  );
}

function SortableHeader<TValue>({
  column,
  title,
  onSort,
}: {
  column: Column<InvoiceTableFeatures, Invoice, TValue>;
  title: string;
  onSort: () => void;
}) {
  const sorted = column.getIsSorted();
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 max-w-full gap-1 px-1"
      aria-label={`${title} ${sorted === "asc" ? "absteigend" : "aufsteigend"} sortieren`}
      onClick={() => {
        column.toggleSorting(sorted === "asc");
        onSort();
      }}
    >
      {title}
      {sorted === "asc" ? (
        <ArrowUpIcon data-icon="inline-end" />
      ) : sorted === "desc" ? (
        <ArrowDownIcon data-icon="inline-end" />
      ) : (
        <ArrowUpDownIcon data-icon="inline-end" />
      )}
    </Button>
  );
}

function InvoiceActions({ invoice, onOpen, owner, onRemoved }: {
  invoice: Invoice;
  onOpen: OpenInvoice;
  owner: InvoiceOwner;
  onRemoved: (id: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const reason = invoice.archived || invoice.can_delete === false || invoice.delete_block_reason
    ? removalBlockReason(invoice)
    : invoice.status !== "draft" || invoice.pdf_sha256 || invoice.xml_sha256
      ? `${invoice.document_type === "quote" ? "Dieses Angebot" : "Diese Rechnung"} wurde bereits ausgestellt. Das Original bleibt geschützt; nur Entwürfe ohne Original können gelöscht werden.`
      : null;
  return <RemovalAction resource="invoices" owner={owner} record={invoice}
    label={`${invoice.document_type === "quote" ? "Angebot" : "Rechnung"} ${invoice.status === "draft" ? "Entwurf ohne Nummer" : invoice.number || "ohne Nummer"}`}
    disabled={!!reason} onRemoved={onRemoved}
    returnFocus={() => trigger.current?.isConnected ? trigger.current : document.getElementById("invoice-list-focus")}
    finalFocus={() => document.getElementById("invoice-list-focus")}
    renderTrigger={({ open: remove, disabled, hint, pending, dialogOpen }) => <InvoiceRowMenu
      id={`invoice-actions-${invoice.id}`} label={`Aktionen für ${invoice.status === "draft" ? "Entwurf" : invoice.number || "Rechnung"}, ${buyerName(invoice)}`} overlayOpen={dialogOpen}>
      {(opener) => <>
        <DropdownMenuItem onClick={() => { const target = opener(); if (target) onOpen(invoice.id, target); }}>
          {!invoice.archived && invoice.document_type === "invoice" && invoice.status === "draft" ? <PencilIcon /> : <FileTextIcon />}
          {!invoice.archived && invoice.document_type === "invoice" && invoice.status === "draft" ? "Entwurf bearbeiten" : invoice.archived ? "Archiv ansehen" : invoice.document_type === "quote" ? "Angebot ansehen" : "Rechnung ansehen"}
        </DropdownMenuItem>
        {invoice.pdf_sha256 && <DropdownMenuItem render={<a href={`/v1/invoices/${encodeURIComponent(invoice.id)}/pdf`} download />}>
          <DownloadIcon />Original-PDF herunterladen
        </DropdownMenuItem>}
        <InvoiceDeleteMenuItem reason={pending ? hint : disabled ? reason ?? hint : null} onClick={() => { trigger.current = opener(); remove(); }} />
        {pending && <DropdownMenuItem onClick={() => { trigger.current = opener(); remove(); }}>Löschstatus prüfen</DropdownMenuItem>}
      </>}
    </InvoiceRowMenu>}
  />;
}

export function invoiceTableColumns(today: string, onOpen: OpenInvoice, documentType: Invoice["document_type"], owner: InvoiceOwner, onRemoved: (id: string) => void) {
  return columnHelper.columns([
    columnHelper.accessor((invoice) => invoice.number ?? "", {
      id: "number",
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title={documentType === "quote" ? "Angebot" : "Rechnung"}
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: { headerClassName: "pl-3", cellClassName: "min-w-0 py-4 pl-4" },
      sortFn: (a, b) =>
        germanCollator.compare(a.getValue("number"), b.getValue("number")),
      filterFn: (row, _columnId, value: string) =>
        `${row.original.number ?? ""} ${buyerName(row.original)}`
          .toLocaleLowerCase("de-DE")
          .includes(value.trim().toLocaleLowerCase("de-DE")),
      cell: ({ row }) => {
        const invoice = row.original;
        const label =
          invoice.status === "draft"
            ? "Entwurf ohne Nummer"
            : invoice.number || "Rechnung";
        return (
          <div className="flex min-w-0 flex-col items-start gap-1.5">
            <Button
              id={`invoice-open-${invoice.id}`}
              data-invoice-open
              variant="link"
              className="h-auto max-w-full justify-start whitespace-normal p-0 text-left"
              aria-label={`${label}, ${buyerName(invoice)}, ${!invoice.archived && invoice.document_type === "invoice" && invoice.status === "draft" ? "bearbeiten" : "ansehen"}`}
              onClick={(event) => onOpen(invoice.id, event.currentTarget)}
            >
              {label}
            </Button>
            <span
              className="max-w-full truncate text-xs text-muted-foreground md:hidden"
              title={buyerName(invoice)}
            >
              {buyerName(invoice)}
            </span>
            <span className="md:hidden">
              <InvoiceStatus invoice={invoice} today={today} />
            </span>
            {invoice.archived && <Badge variant="outline">Archiviert</Badge>}
            {(invoice.source_template_id || invoice.monthly_service) && (
              <span className="text-xs text-muted-foreground">
                {invoice.monthly_service ? "Monatsleistung" : "Aus Vorlage"}
              </span>
            )}
          </div>
        );
      },
    }),
    columnHelper.accessor(buyerName, {
      id: "buyer",
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title="Kunde"
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: {
        headerClassName: "hidden md:table-cell",
        cellClassName: "hidden min-w-0 md:table-cell",
      },
      sortFn: (a, b) =>
        germanCollator.compare(a.getValue("buyer"), b.getValue("buyer")),
      cell: ({ getValue }) => (
        <span className="block truncate" title={getValue()}>
          {getValue()}
        </span>
      ),
    }),
    columnHelper.accessor((invoice) => invoice.issue_date ?? "", {
      id: "issue_date",
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title="Datum"
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: {
        headerClassName: "hidden w-28 xl:table-cell",
        cellClassName: "hidden xl:table-cell",
      },
      sortDescFirst: true,
      sortFn: (a, b) =>
        a
          .getValue<string>("issue_date")
          .localeCompare(b.getValue<string>("issue_date")) ||
        a.id.localeCompare(b.id),
      filterFn: (row, _columnId, value: string) =>
        !!row.original.issue_date?.startsWith(value),
      cell: ({ row }) => formatDate(row.original.issue_date),
    }),
    columnHelper.accessor((invoice) => (invoice.document_type === "quote" ? invoice.valid_until : invoice.due_date) ?? undefined, {
      id: "due_date",
      header: ({ column, table }) => (
        <SortableHeader
          column={column}
          title={documentType === "quote" ? "Gültig bis" : "Fällig am"}
          onSort={() => table.setPageIndex(0)}
        />
      ),
      meta: {
        headerClassName: "hidden w-32 xl:table-cell",
        cellClassName: "hidden xl:table-cell",
      },
      sortFn: "text",
      sortUndefined: "last",
      cell: ({ row }) => (
        <span
          className={cn(isOverdue(row.original, today) && "text-destructive")}
        >
          {(documentType === "quote" ? row.original.valid_until : row.original.due_date)
            ? formatDate(documentType === "quote" ? row.original.valid_until : row.original.due_date)
            : "–"}
        </span>
      ),
    }),
    columnHelper.accessor(
      (invoice) =>
        Number.isSafeInteger(invoice.gross_total)
          ? invoice.gross_total
          : undefined,
      {
        id: "gross_total",
        header: ({ column, table }) => (
          <SortableHeader
            column={column}
            title="Brutto"
            onSort={() => table.setPageIndex(0)}
          />
        ),
        meta: {
          headerClassName: "w-24 text-right sm:w-32 [&>button]:ml-auto",
          cellClassName: "text-right tabular-nums",
        },
        sortFn: (a, b) =>
          (a.original.document_settings?.currency ?? "EUR").localeCompare(
            b.original.document_settings?.currency ?? "EUR",
          ) ||
          a.getValue<number>("gross_total") - b.getValue<number>("gross_total"),
        sortUndefined: "last",
        cell: ({ row }) =>
          formatMoney(
            row.original.gross_total,
            row.original.document_settings?.currency ?? "EUR",
          ),
      },
    ),
    columnHelper.accessor(
      (invoice) => {
        const amount = openAmount(invoice);
        return invoice.status === "draft" ||
          invoice.status === "cancelled" ||
          !Number.isSafeInteger(amount)
          ? undefined
          : amount;
      },
      {
        id: "remaining",
        header: ({ column, table }) => (
          <SortableHeader
            column={column}
            title="Offen"
            onSort={() => table.setPageIndex(0)}
          />
        ),
        meta: documentType === "quote" ? {
          headerClassName: "hidden",
          cellClassName: "hidden",
        } : {
          headerClassName: "hidden w-32 text-right lg:table-cell [&>button]:ml-auto",
          cellClassName: "hidden text-right tabular-nums lg:table-cell",
        },
        sortFn: (a, b) =>
          (a.original.document_settings?.currency ?? "EUR").localeCompare(
            b.original.document_settings?.currency ?? "EUR",
          ) ||
          a.getValue<number>("remaining") - b.getValue<number>("remaining"),
        sortUndefined: "last",
        cell: ({ row }) =>
          row.original.document_type === "quote" || row.original.status === "draft" || row.original.status === "cancelled"
            ? "–"
            : formatMoney(
                openAmount(row.original),
                row.original.document_settings?.currency ?? "EUR",
              ),
      },
    ),
    columnHelper.accessor(
      (invoice) =>
        isOverdue(invoice, today)
          ? "Überfällig"
          : (statusLabels[invoice.status] ?? invoice.status),
      {
        id: "status",
        header: ({ column, table }) => (
          <SortableHeader
            column={column}
            title="Status"
            onSort={() => table.setPageIndex(0)}
          />
        ),
        meta: {
          headerClassName: "hidden w-32 md:table-cell",
          cellClassName: "hidden md:table-cell",
        },
        sortFn: (a, b) =>
          germanCollator.compare(a.getValue("status"), b.getValue("status")),
        filterFn: (row, _columnId, value: string) => {
          const invoice = row.original;
          if (value === "open")
            return (
              openStatuses.includes(invoice.status) && (openAmount(invoice) ?? 0) > 0
            );
          if (value === "overdue") return isOverdue(invoice, today);
          return invoice.status === value;
        },
        cell: ({ row }) => (
          <InvoiceStatus invoice={row.original} today={today} />
        ),
      },
    ),
    columnHelper.display({
      id: "actions",
      header: () => <span className="sr-only">Aktionen</span>,
      meta: { headerClassName: "w-10 sm:w-12" },
      cell: ({ row }) => (
        <InvoiceActions invoice={row.original} onOpen={onOpen} owner={owner} onRemoved={onRemoved} />
      ),
    }),
  ]);
}
