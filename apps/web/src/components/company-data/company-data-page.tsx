"use client";

import { useCallback, useMemo, useState } from "react";
import { PlusIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { ContactDrawer } from "./contact-drawer";
import { ProductDrawer } from "./product-drawer";
import { CompanyDataTable, type CompanyArea } from "./company-data-table";
import { useCompanyData } from "./use-company-data";
import { RemovalRecovery } from "@/components/removal/removal-workflow";
import { useInvoiceOwner, type InvoiceOwner } from "@/lib/invoice-api";


const areas: {
  value: CompanyArea;
  label: string;
  create: string;
  saved: string;
}[] = [
  {
    value: "contacts",
    label: "Kontakte",
    create: "Kontakt anlegen",
    saved: "Kontakt gespeichert",
  },
  {
    value: "own",
    label: "Mein Unternehmen",
    create: "Unternehmen hinzufügen",
    saved: "Unternehmensdaten gespeichert",
  },
  {
    value: "products",
    label: "Produkte",
    create: "Produkt anlegen",
    saved: "Produkt gespeichert",
  },
];
export function CompanyDataPage({ userId }: { userId: string }) {
  const { owner, loading } = useInvoiceOwner(userId);
  if (!owner) return <div className="p-4 md:p-8">{loading ? <p role="status">Sitzung wird geprüft …</p>
    : <Alert variant="destructive"><AlertTitle>Sitzung nicht bestätigt</AlertTitle><AlertDescription>Bitte im gewünschten Konto erneut anmelden oder die Seite neu öffnen.</AlertDescription></Alert>}</div>;
  return <OwnerCompanyDataPage key={`${owner.userId}:${owner.tenantId}:${owner.sessionId}`} userId={userId} owner={owner} />;
}
function OwnerCompanyDataPage({ userId, owner }: { userId: string; owner: InvoiceOwner }) {
  const [tab, setTab] = useState<CompanyArea>("contacts");
  const [contactRevision, setContactRevision] = useState(0);
  const [productRevision, setProductRevision] = useState(0);
  const archived = false;
  const contacts = useCompanyData("contacts", userId, contactRevision, archived, owner);
  const products = useCompanyData("products", userId, productRevision, archived, owner);
  const [selection, setSelection] = useState<{
    area: CompanyArea;
    id?: string;
    opener: HTMLElement;
  } | null>(null);
  const contactRows = useMemo(
    () => contacts.rows.filter((row) => !row.types.includes("own")),
    [contacts.rows],
  );
  const ownRows = useMemo(
    () => contacts.rows.filter((row) => row.types.includes("own")),
    [contacts.rows],
  );
  const openContact = useCallback(
    (id: string, opener: HTMLElement) =>
      setSelection({ area: "contacts", id, opener }),
    [],
  );
  const openOwn = useCallback(
    (id: string, opener: HTMLElement) =>
      setSelection({ area: "own", id, opener }),
    [],
  );
  const openProduct = useCallback(
    (id: string, opener: HTMLElement) =>
      setSelection({ area: "products", id, opener }),
    [],
  );
  function refresh(area: CompanyArea) {
    if (area === "products") setProductRevision((value) => value + 1);
    else setContactRevision((value) => value + 1);
  }
  function saved() {
    if (!selection) return;
    toast.add({
      title: areas.find((area) => area.value === selection.area)!.saved,
      type: "success",
      priority: "low",
      timeout: 5000,
    });
    refresh(selection.area);
  }
  function removed(area: CompanyArea, id: string) {
    (area === "products" ? products : contacts).removeRow(id);
    refresh(area);
  }
  function finalFocus() { return document.getElementById("company-data-list-focus"); }
  const currentArea = areas.find((area) => area.value === tab)!;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 id="company-data-list-focus" tabIndex={-1} className="text-2xl font-semibold tracking-tight">
            Unternehmensdaten
          </h1>
          <p className="text-sm text-muted-foreground">
            Kontakte, eigene Firmendaten und Produkte an einem Ort pflegen.
          </p>
        </div>
        {!archived && <Button
          id="create-company-data"
          className="w-fit max-w-full shrink-0 whitespace-normal"
          onClick={(event) =>
            setSelection({ area: tab, opener: event.currentTarget })
          }
        >
          <PlusIcon data-icon="inline-start" />
          {currentArea.create}
        </Button>}
      </header>
      <RemovalRecovery resource="contacts" owner={owner} onRemoved={(id: string) => removed("contacts", id)} finalFocus={finalFocus} />
      <RemovalRecovery resource="articles" owner={owner} onRemoved={(id: string) => removed("products", id)} finalFocus={finalFocus} />

      <Tabs
        value={tab}
        onValueChange={(value) => {
          if (value === "contacts" || value === "own" || value === "products")
            setTab(value);
        }}
        className="min-w-0 gap-6"
      >
        <div className="min-w-0 overflow-x-auto border-b pb-1">
          <TabsList
            variant="line"
            className="w-max justify-start gap-4 px-0"
            aria-label="Unternehmensbereiche"
          >
            {areas.map((area) => (
              <TabsTrigger key={area.value} value={area.value}>
                {area.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {areas.map((area) => {
          const resource = area.value === "products" ? products : contacts;
          const rows =
            area.value === "products"
              ? products.rows
              : area.value === "own"
                ? ownRows
                : contactRows;
          return (
            <TabsContent
              key={area.value}
              value={area.value}
              keepMounted
              className="flex min-w-0 flex-col gap-4 [[hidden]]:hidden"
            >
              {area.value === "own" && (
                <p className="text-sm text-muted-foreground">
                  {archived ? "Archivierte Unternehmensangaben bleiben als historischer Stand lesbar. Sie stehen nicht für neue Entwürfe zur Auswahl." : "Diese Angaben werden für neue Rechnungsentwürfe übernommen. Bereits gespeicherte Rechnungssnapshots bleiben unverändert."}
                </p>
              )}
              {resource.error ? (
                <Alert variant="destructive">
                  <AlertTitle>{area.label} nicht geladen</AlertTitle>
                  <AlertDescription>
                    {resource.error}
                    <Button
                      variant="outline"
                      className="w-fit"
                      onClick={() => refresh(area.value)}
                    >
                      Erneut versuchen
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : resource.loading && !resource.rows.length ? (
                <div
                  role="status"
                  aria-label={`${area.label} werden geladen`}
                  className="flex flex-col gap-3 rounded-xl border p-4"
                >
                  <Skeleton className="h-8 w-full" />
                  {Array.from({ length: 5 }, (_, index) => (
                    <Skeleton key={index} className="h-14 w-full" />
                  ))}
                </div>
              ) : (
                <CompanyDataTable
                  key={`${area.value}:${archived}`}
                  area={area.value}
                  archived={archived}
                  data={rows}
                  loading={resource.loading}
                  owner={owner}
                  onRemoved={(id) => removed(area.value, id)}
                  finalFocus={finalFocus}
                  onRefresh={() => refresh(area.value)}
                  onOpen={
                    area.value === "products"
                      ? openProduct
                      : area.value === "own"
                        ? openOwn
                        : openContact
                  }
                  onCreate={(opener) =>
                    setSelection({ area: area.value, opener })
                  }
                />
              )}
            </TabsContent>
          );
        })}
      </Tabs>
      {selection &&
        (selection.area === "products" ? (
          <ProductDrawer
            key={`${userId}:product:${selection.id ?? "new"}`}
            productId={selection.id}
            userId={userId}
            opener={selection.opener}
            onClosed={() => setSelection(null)}
            onSaved={saved}
            onRemoved={(id) => removed("products", id)}
            finalFocus={finalFocus}
          />
        ) : (
          <ContactDrawer
            key={`${userId}:contact:${selection.id ?? "new"}:${selection.area}`}
            contactId={selection.id}
            own={selection.area === "own"}
            userId={userId}
            opener={selection.opener}
            onClosed={() => setSelection(null)}
            onSaved={saved}
            onRemoved={(id) => removed(selection.area, id)}
            finalFocus={finalFocus}
          />
        ))}
    </div>
  );
}
