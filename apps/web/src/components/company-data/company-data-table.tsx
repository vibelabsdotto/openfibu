"use client";

import { createContext, useContext, useEffect, useId, useMemo, useRef } from "react";
import { RemovalAction } from "@/components/removal/removal-workflow";
import type { InvoiceOwner } from "@/lib/invoice-api";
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
  useTable,
  type Column,
  type HeaderContext,
} from "@tanstack/react-table";
import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  Building2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  MoreHorizontalIcon,
  PackageIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
  UserIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
} from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type CompanyArea = "contacts" | "own" | "products";
/** Display rows only. Editors always load the complete object by its stable ID. */
export type CompanyDataRow = {
  archived?: boolean;
  archived_at?: string | null;
  can_delete?: boolean;
  delete_block_reason?: string | null;
  id: string;
  name: string;
  /** Contacts only: person instead of company. */
  person: boolean;
  detail: string;
  search: string;
  email: string;
  phone: string;
  place: string;
  types: string[];
  registration: string;
  netPrice: number;
  priceLabel: string;
  taxRate: number;
  unit: string;
  active: boolean;
};
export type OpenCompanyData = (id: string, opener: HTMLElement) => void;
export const contactTypeLabels: Record<string, string> = {
  customer: "Kunde",
  supplier: "Lieferant",
  own: "Eigenes Unternehmen",
  insurance: "Versicherung",
  other: "Sonstiges",
};
const features = tableFeatures({
  columnFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic, text: sortFn_text },
  columnMeta: {} as { headerClassName?: string; cellClassName?: string },
});
type Features = typeof features;
const helper = createColumnHelper<Features, CompanyDataRow>();
const collator = new Intl.Collator("de-DE", {
  numeric: true,
  sensitivity: "base",
});

function SortHeader<T>({
  column,
  label,
  reset,
}: {
  column: Column<Features, CompanyDataRow, T>;
  label: string;
  reset: () => void;
}) {
  const sorted = column.getIsSorted();
  const Icon =
    sorted === "asc"
      ? ArrowUpIcon
      : sorted === "desc"
        ? ArrowDownIcon
        : ArrowUpDownIcon;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 max-w-full gap-1 px-1"
      aria-label={`${label} ${sorted === "asc" ? "absteigend" : "aufsteigend"} sortieren`}
      onClick={() => {
        column.toggleSorting(sorted === "asc");
        reset();
      }}
    >
      {label}
      <Icon data-icon="inline-end" />
    </Button>
  );
}
type RemovalContextValue = {
  resource: "contacts" | "articles";
  owner: InvoiceOwner;
  loading: boolean;
  onRemoved: (id: string) => void;
  finalFocus: () => HTMLElement | null | false;
};
// Mutable removal state must not rebuild TanStack cells and their menu triggers.
const RemovalContext = createContext<RemovalContextValue | null>(null);

function RowActions({
  row,
  onOpen,
}: {
  row: CompanyDataRow;
  onOpen: OpenCompanyData;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const removal = useContext(RemovalContext)!;
  const reasonId = useId();
  return <RemovalAction
    resource={removal.resource}
    owner={removal.owner}
    record={row}
    label={row.name}
    disabled={removal.loading}
    onRemoved={removal.onRemoved}
    finalFocus={removal.finalFocus}
    returnFocus={() => trigger.current}
    renderTrigger={({ open: openDelete, disabled, hint, pending, dialogOpen }) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        ref={trigger}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Aktionen für ${row.name}`}
          />
        }
      >
        <MoreHorizontalIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]" finalFocus={dialogOpen ? false : undefined}>
        <DropdownMenuGroup>
          <DropdownMenuItem
            onClick={() => {
              if (trigger.current) onOpen(row.id, trigger.current);
            }}
          >
            <PencilIcon />
            {row.archived ? "Archiv ansehen" : "Bearbeiten"}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={async () => {
            try {
              await navigator.clipboard.writeText(row.id);
              toast.add({ title: "Datensatz-ID kopiert", type: "success", timeout: 3000 });
            } catch {
              toast.add({ title: "ID konnte nicht kopiert werden", description: row.id, type: "error" });
            }
          }}><CopyIcon />ID kopieren</DropdownMenuItem>
          <DropdownMenuItem
            variant="destructive"
            disabled={disabled || pending}
            aria-describedby={hint ? reasonId : undefined}
            onClick={openDelete}
          >
            <Trash2Icon />Löschen
          </DropdownMenuItem>
          {pending && <DropdownMenuItem onClick={openDelete}>Löschstatus prüfen</DropdownMenuItem>}
        </DropdownMenuGroup>
        {hint && <p id={reasonId} className="px-2 py-1.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">{removal.loading && hint === "Zuerst offene Änderungen oder Aufträge abschließen." ? "Die Liste wird gerade aktualisiert." : hint}</p>}
      </DropdownMenuContent>
    </DropdownMenu>
    )}
  />;
}
function TypeBadges({ types }: { types: string[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {types.length ? (
        types.map((type) => (
          <Badge key={type} variant="outline">
            {contactTypeLabels[type] ?? type}
          </Badge>
        ))
      ) : (
        <span className="text-muted-foreground">Keine</span>
      )}
    </div>
  );
}
function columnsFor(area: CompanyArea, onOpen: OpenCompanyData) {
  const product = area === "products";
  const header = (label: string) =>
    function Header<T>({
      column,
      table,
    }: HeaderContext<Features, CompanyDataRow, T>) {
      return (
        <SortHeader
          column={column}
          label={label}
          reset={() => table.setPageIndex(0)}
        />
      );
    };
  const columns = helper.columns([
    helper.accessor("name", {
      header: header("Name"),
      meta: { headerClassName: "pl-3 md:w-[34%]", cellClassName: "min-w-0 py-3 pl-4" },
      sortFn: (a, b) => collator.compare(a.original.name, b.original.name),
      filterFn: (row, _id, value: string) =>
        row.original.search
          .toLocaleLowerCase("de-DE")
          .includes(value.trim().toLocaleLowerCase("de-DE")),
      cell: ({ row: { original: row } }) => (
        <div className="flex min-w-0 items-start gap-2">
          {!product && (row.person ? <UserIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" role="img" aria-label="Person" />
            : <Building2Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" role="img" aria-label="Unternehmen" />)}
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
            <Button
              data-company-open
              variant="link"
              className="h-auto max-w-full justify-start whitespace-normal p-0 text-left [overflow-wrap:anywhere]"
              aria-label={`${row.name} ${row.archived ? "ansehen" : "bearbeiten"}`}
              onClick={(event) => onOpen(row.id, event.currentTarget)}
            >
              {row.name}
            </Button>
            {row.archived && <Badge variant="outline">Archiviert</Badge>}
            {row.detail && (
              <span
                className="max-w-full truncate text-xs text-muted-foreground"
                title={row.detail}
              >
                {row.detail}
              </span>
            )}
            {!product && (row.email || row.place) && (
              <span className="max-w-full truncate text-xs text-muted-foreground md:hidden">
                {row.email || row.place}
              </span>
            )}
            <div className="md:hidden">
              {product ? (
                <Badge variant={row.active ? "secondary" : "outline"}>
                  {row.active ? "Aktiv" : "Inaktiv"}
                </Badge>
              ) : area !== "own" && row.types.length > 0 && (
                <TypeBadges types={row.types} />
              )}
            </div>
          </div>
        </div>
      ),
    }),
    helper.accessor("netPrice", {
      header: header("Netto"),
      sortFn: "basic",
      meta: {
        headerClassName: "w-28 text-right sm:w-36",
        cellClassName: "text-right tabular-nums",
      },
      cell: ({ row }) => (
        <div className="flex flex-col gap-1">
          <span>{row.original.priceLabel}</span>
          <span className="text-xs text-muted-foreground">
            je {row.original.unit || "Einheit"}
          </span>
        </div>
      ),
    }),
    helper.accessor("taxRate", {
      header: header("USt."),
      sortFn: "basic",
      meta: {
        headerClassName: "hidden w-24 text-right lg:table-cell",
        cellClassName: "hidden text-right tabular-nums lg:table-cell",
      },
      cell: ({ getValue }) => `${getValue().toLocaleString("de-DE")} %`,
    }),
    helper.accessor("active", {
      header: header("Status"),
      sortFn: "basic",
      filterFn: (row, _id, value: string) =>
        row.original.active === (value === "active"),
      meta: {
        headerClassName: "hidden w-28 md:table-cell",
        cellClassName: "hidden md:table-cell",
      },
      cell: ({ getValue }) => (
        <Badge variant={getValue() ? "secondary" : "outline"}>
          {getValue() ? "Aktiv" : "Inaktiv"}
        </Badge>
      ),
    }),
    helper.accessor("email", {
      header: header("E-Mail und Telefon"),
      sortFn: "text",
      meta: {
        headerClassName: "hidden md:table-cell",
        cellClassName: "hidden md:table-cell",
      },
      cell: ({ row }) => (
        <div className="flex min-w-0 flex-col gap-1">
          {row.original.email && <span className="truncate" title={row.original.email}>
            {row.original.email}
          </span>}
          {row.original.phone && <span
            className="truncate text-xs text-muted-foreground"
            title={row.original.phone}
          >
            {row.original.phone}
          </span>}
          {!row.original.email && !row.original.phone && <span className="text-muted-foreground">Keine Angaben</span>}
        </div>
      ),
    }),
    helper.accessor("place", {
      header: header("Ort"),
      sortFn: (a, b) => collator.compare(a.original.place, b.original.place),
      meta: {
        headerClassName: "hidden lg:table-cell",
        cellClassName: "hidden lg:table-cell",
      },
      cell: ({ getValue }) => (
        <span className="block truncate" title={getValue()}>
          {getValue()}
        </span>
      ),
    }),
    helper.accessor("registration", {
      header: header("Steuerangaben"),
      sortFn: "text",
      meta: {
        headerClassName: "hidden xl:table-cell",
        cellClassName: "hidden xl:table-cell",
      },
      cell: ({ getValue }) => getValue() ? (
        <span className="block truncate" title={getValue()}>
          {getValue()}
        </span>
      ) : <span className="text-muted-foreground">Fehlt</span>,
    }),
    helper.accessor("types", {
      header: () => "Zuordnung",
      enableSorting: false,
      filterFn: (row, _id, value: string) => row.original.types.includes(value),
      meta: {
        headerClassName: "hidden w-40 md:table-cell",
        cellClassName: "hidden md:table-cell",
      },
      cell: ({ getValue }) => <TypeBadges types={getValue()} />,
    }),
    helper.display({
      id: "actions",
      header: () => <span className="sr-only">Aktionen</span>,
      meta: { headerClassName: "w-10 sm:w-12" },
      cell: ({ row }) => <RowActions row={row.original} onOpen={onOpen} />,
    }),
  ]);
  const included = product
    ? ["name", "netPrice", "taxRate", "active", "actions"]
    : [
        "name",
        "email",
        "place",
        area === "own" ? "registration" : "types",
        "actions",
      ];
  return columns.filter((column) =>
    included.includes(
      String("accessorKey" in column ? column.accessorKey : column.id),
    ),
  );
}
const contactFilters = [
  { value: "all", label: "Alle Zuordnungen" },
  ...["customer", "supplier", "insurance", "other"].map((value) => ({
    value,
    label: contactTypeLabels[value],
  })),
];
const productFilters = [
  { value: "all", label: "Alle Status" },
  { value: "active", label: "Aktiv" },
  { value: "inactive", label: "Inaktiv" },
];
const nouns = {
  contacts: "Kontakte",
  own: "Unternehmen",
  products: "Produkte",
};
const singular = {
  contacts: "Kontakt",
  own: "Unternehmen",
  products: "Produkt",
};

export function CompanyDataTable({
  area,
  data,
  loading,
  onRefresh,
  onOpen,
  onCreate,
  owner,
  onRemoved,
  finalFocus,
  archived = false,
}: {
  area: CompanyArea;
  archived?: boolean;
  data: CompanyDataRow[];
  loading: boolean;
  onRefresh: () => void;
  onOpen: OpenCompanyData;
  onCreate: (opener: HTMLElement) => void;
  owner: InvoiceOwner;
  onRemoved: (id: string) => void;
  finalFocus: () => HTMLElement | null | false;
}) {
  const columns = useMemo(() => columnsFor(area, onOpen), [area, onOpen]);
  const table = useTable({
    features,
    data,
    columns,
    getRowId: (row) => row.id,
    initialState: {
      sorting: [{ id: "name", desc: false }],
      pagination: { pageIndex: 0, pageSize: 25 },
    },
    autoResetPageIndex: false,
    enableMultiSort: false,
    enableSortingRemoval: false,
  });
  const query = (table.getColumn("name")?.getFilterValue() as string) ?? "";
  const filterColumn = table.getColumn(
    area === "products" ? "active" : "types",
  );
  const filterValue = (filterColumn?.getFilterValue() as string) ?? "all";
  const hasFilters = !!query || filterValue !== "all";
  const options = area === "products" ? productFilters : contactFilters;
  const count = table.getFilteredRowModel().rows.length;
  const pageCount = Math.max(1, table.getPageCount());
  const pageIndex = table.state.pagination.pageIndex;
  useEffect(() => {
    if (pageIndex >= pageCount) table.setPageIndex(pageCount - 1);
  }, [table, pageIndex, pageCount]);
  function reset() {
    table.resetColumnFilters();
    table.setPageIndex(0);
  }
  const EmptyIcon =
    area === "products"
      ? PackageIcon
      : area === "own"
        ? Building2Icon
        : UsersIcon;
  const createLabel =
    area === "products"
      ? "Produkt anlegen"
      : area === "own"
        ? "Unternehmen anlegen"
        : "Kontakt anlegen";
  return (
    <RemovalContext.Provider value={{ resource: area === "products" ? "articles" : "contacts", owner, loading, onRemoved, finalFocus }}>
    <div className="flex min-w-0 flex-col gap-4">
      {(data.length > 0 || hasFilters) && <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <InputGroup className="min-w-0 sm:max-w-sm sm:flex-1">
          <InputGroupInput
            aria-label={`${nouns[area]} durchsuchen`}
            placeholder={
              area === "products"
                ? "Produkt oder Beschreibung suchen …"
                : "Name, E-Mail oder Ort suchen …"
            }
            value={query}
            onChange={(event) => {
              table.getColumn("name")?.setFilterValue(event.target.value);
              table.setPageIndex(0);
            }}
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        <div className="flex flex-wrap items-center gap-2">
          {area !== "own" && (
            <Select
              items={options}
              value={filterValue}
              onValueChange={(value) => {
                filterColumn?.setFilterValue(
                  value === "all" ? undefined : value,
                );
                table.setPageIndex(0);
              }}
            >
              <SelectTrigger
                aria-label={
                  area === "products" ? "Produktstatus" : "Kontaktzuordnung"
                }
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectGroup>
                  {options.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
          {hasFilters && (
            <Button variant="ghost" onClick={reset}>
              <XIcon data-icon="inline-start" />
              Zurücksetzen
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`${nouns[area]} neu laden`}
                  disabled={loading}
                  onClick={onRefresh}
                />
              }
            >
              <RefreshCwIcon />
            </TooltipTrigger>
            <TooltipContent>Neu laden</TooltipContent>
          </Tooltip>
        </div>
      </div>}
      {!count ? (
        <Empty className="min-h-72 rounded-xl border bg-background">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <EmptyIcon />
            </EmptyMedia>
            <EmptyTitle>
              {hasFilters
                ? "Keine Treffer"
                : archived ? `Keine ${nouns[area]} im Archiv` : area === "own"
                  ? "Dein Unternehmen hinterlegen"
                  : `Noch keine ${nouns[area]}`}
            </EmptyTitle>
            <EmptyDescription>
              {hasFilters
                ? "Ändere die Suche oder setze die Filter zurück."
                : archived ? "Entfernte Datensätze erscheinen hier. Die gespeicherten Angaben bleiben erhalten." : area === "products"
                  ? "Lege Produkte und Leistungen mit Preis und Umsatzsteuer an. In Rechnungen wählst du sie dann einfach aus."
                  : area === "own"
                    ? "Name, Anschrift und Steuernummer erscheinen als Absender auf deinen Rechnungen."
                    : "Lege Kunden und Lieferanten an. Ein Kontakt kann beides sein."}
            </EmptyDescription>
          </EmptyHeader>
          {(!archived || hasFilters) && <Button
            variant={hasFilters ? "outline" : "default"}
            onClick={(event) =>
              hasFilters ? reset() : onCreate(event.currentTarget)
            }
          >
            {!hasFilters && <PlusIcon data-icon="inline-start" />}
            {hasFilters ? "Filter zurücksetzen" : createLabel}
          </Button>}
        </Empty>
      ) : (
        <>
          <div className="min-w-0 overflow-hidden rounded-xl border bg-background">
            <Table
              className="table-fixed"
              aria-label={`${archived ? "Archivierte " : ""}${nouns[area]}liste`}
              aria-busy={loading}
            >
              <TableHeader>
                {table.getHeaderGroups().map((group) => (
                  <TableRow key={group.id}>
                    {group.headers.map((header) => (
                      <TableHead
                        key={header.id}
                        scope="col"
                        className={
                          header.column.columnDef.meta?.headerClassName
                        }
                        aria-sort={
                          header.column.getIsSorted() === "asc"
                            ? "ascending"
                            : header.column.getIsSorted() === "desc"
                              ? "descending"
                              : undefined
                        }
                      >
                        {header.isPlaceholder ? null : (
                          <table.FlexRender header={header} />
                        )}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows.map((row) => (
                  <TableRow
                    key={row.id}
                    className="cursor-pointer"
                    onClick={(event) => {
                      const target = event.target;
                      if (!(target instanceof Element)) return;
                      const control = target.closest(
                        'button, a, input, select, textarea, label, summary, [role], [tabindex], [contenteditable]:not([contenteditable="false"])',
                      );
                      if (
                        event.defaultPrevented ||
                        event.button !== 0 ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.altKey ||
                        event.shiftKey ||
                        !event.currentTarget.contains(target) ||
                        (control && event.currentTarget.contains(control)) ||
                        window.getSelection()?.toString()
                      )
                        return;
                      const opener =
                        event.currentTarget.querySelector<HTMLElement>(
                          "[data-company-open]",
                        );
                      if (opener) onOpen(row.original.id, opener);
                    }}
                  >
                    {row.getAllCells().map((cell) => (
                      <TableCell
                        key={cell.id}
                        className={cell.column.columnDef.meta?.cellClassName}
                      >
                        <table.FlexRender cell={cell} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {pageCount > 1 ? `${pageIndex * 25 + 1}–${Math.min((pageIndex + 1) * 25, count)} von ${count} ${nouns[area]}` : `${count} ${count === 1 ? singular[area] : nouns[area]}`}
            </p>
            {pageCount > 1 && <Pagination
              className="mx-0 w-auto"
              aria-label={`${nouns[area]}seiten`}
            >
              <PaginationContent>
                <PaginationItem>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Vorherige Seite"
                    disabled={!table.getCanPreviousPage()}
                    onClick={() => table.previousPage()}
                  >
                    <ChevronLeftIcon />
                  </Button>
                </PaginationItem>
                <PaginationItem>
                  <span className="px-2 text-xs tabular-nums">
                    Seite {pageIndex + 1} von {pageCount}
                  </span>
                </PaginationItem>
                <PaginationItem>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Nächste Seite"
                    disabled={!table.getCanNextPage()}
                    onClick={() => table.nextPage()}
                  >
                    <ChevronRightIcon />
                  </Button>
                </PaginationItem>
              </PaginationContent>
            </Pagination>}
          </div>
        </>
      )}
    </div>
    </RemovalContext.Provider>
  );
}
