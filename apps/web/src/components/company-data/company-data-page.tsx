import { useQueryClient } from "@tanstack/react-query"
import { companyRecordQuery } from "@/lib/company-data-api"
import { preload } from "@/lib/resources"
import { usePeek } from "@/lib/use-peek"
import { onDemand, useQuietWork } from "@/lib/on-demand"
import { useFilters } from "@/lib/navigation"

import { useCallback, useState } from "react";
import { PlusIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
const ContactDrawer = onDemand(() => import("./contact-drawer").then((module) => module.ContactDrawer))
const ProductDrawer = onDemand(() => import("./product-drawer").then((module) => module.ProductDrawer))
import { CompanyDataTable, type CompanyArea } from "./company-data-table";
import { OverlaySuspense } from "@/components/overlay-suspense";
import { useCompanyData } from "./use-company-data";
import { RemovalRecovery } from "@/components/removal/removal-workflow";
import { type InvoiceOwner } from "@/lib/invoice-api";

const areas: { value: CompanyArea; label: string; create: string; created: string; saved: string }[] = [
  { value: "contacts", label: "Kontakte", create: "Kontakt anlegen", created: "Kontakt angelegt", saved: "Kontakt gespeichert" },
  { value: "products", label: "Produkte", create: "Produkt anlegen", created: "Produkt angelegt", saved: "Produkt gespeichert" },
];
export function CompanyDataPage({ userId, owner, initialTab }: { userId: string; owner: InvoiceOwner; initialTab: CompanyArea }) {
  const urlFilters = useFilters()
  const [tab, setTab] = useState<CompanyArea>(initialTab);
  const [contactRevision, setContactRevision] = useState(0);
  const [productRevision, setProductRevision] = useState(0);
  const contacts = useCompanyData("contacts", contactRevision, owner);
  const products = useCompanyData("products", productRevision, owner);
  const [selection, setSelection] = useState<{ area: CompanyArea; id?: string; opener: HTMLElement } | null>(null);
  const openContact = useCallback((id: string, opener: HTMLElement) => setSelection({ area: "contacts", id, opener }), []);
  const openProduct = useCallback((id: string, opener: HTMLElement) => setSelection({ area: "products", id, opener }), []);
  function refresh(area: CompanyArea) {
    if (area === "products") setProductRevision((value) => value + 1);
    else setContactRevision((value) => value + 1);
  }
  function saved() {
    if (!selection) return;
    const area = areas.find((item) => item.value === selection.area)!;
    toast.add({ title: selection.id ? area.saved : area.created, type: "success", priority: "low", timeout: 5000 });
    refresh(selection.area);
  }
  function removed(area: CompanyArea, id: string) {
    (area === "products" ? products : contacts).removeRow(id);
    refresh(area);
  }
  function finalFocus() { return document.getElementById("company-data-list-focus"); }
  const client = useQueryClient()
  useQuietWork([ContactDrawer.preload, ProductDrawer.preload])
  const peek = usePeek("[data-company-id]", ({ dataset }) => {
    const product = tab === "products"
    void (product ? ProductDrawer : ContactDrawer).preload()
    preload(client, companyRecordQuery(product ? "articles" : "contacts", owner, dataset.companyId!))
  })
  const currentArea = areas.find((area) => area.value === tab)!;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-4 md:p-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <h1 id="company-data-list-focus" tabIndex={-1} className="min-w-0 text-2xl font-semibold tracking-tight">Kontakte</h1>
        <Button id="create-company-data" className="w-fit max-w-full shrink-0 whitespace-normal"
          onClick={(event) => setSelection({ area: tab, opener: event.currentTarget })}>
          <PlusIcon data-icon="inline-start" />
          {currentArea.create}
        </Button>
      </header>
      <RemovalRecovery resource="contacts" owner={owner} onRemoved={(id: string) => removed("contacts", id)} finalFocus={finalFocus} />
      <RemovalRecovery resource="articles" owner={owner} onRemoved={(id: string) => removed("products", id)} finalFocus={finalFocus} />
      <Tabs value={tab} className="min-w-0 gap-6" onValueChange={(value) => {
        if (value !== "contacts" && value !== "products") return;
        setTab(value);
        // Keep the tab in the URL so reloads and links land on the same list.
        urlFilters.replace({tab:value==="products"?value:null,q:null,kind:null})
      }}>
        <div className="min-w-0 overflow-x-auto border-b pb-1">
          <TabsList variant="line" className="w-max justify-start gap-2 px-0 sm:gap-4" aria-label="Bereiche">
            {areas.map((area) => {
              const resource = area.value === "products" ? products : contacts;
              return (
                <TabsTrigger key={area.value} value={area.value}>
                  {area.label}
                  {!resource.error && (resource.rows.length > 0 || !resource.loading) && <Badge variant="secondary" className="hidden tabular-nums sm:inline-flex">{resource.rows.length}</Badge>}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>
        {areas.map((area) => {
          const resource = area.value === "products" ? products : contacts;
          return (
            <TabsContent key={area.value} value={area.value} keepMounted className="flex min-w-0 flex-col gap-4 [[hidden]]:hidden" {...peek}>
              {resource.error ? (
                <Alert variant="destructive">
                  <AlertTitle>{area.label} nicht geladen</AlertTitle>
                  <AlertDescription className="flex flex-col items-start gap-3">
                    <p>{resource.error}</p>
                    <Button variant="outline" onClick={() => refresh(area.value)}>Erneut versuchen</Button>
                  </AlertDescription>
                </Alert>
              ) : resource.loading && !resource.rows.length ? (
                <div role="status" aria-label={`${area.label} werden geladen`} className="flex flex-col gap-3 rounded-xl border p-4">
                  <Skeleton className="h-8 w-full" />
                  {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-14 w-full" />)}
                </div>
              ) : (
                <CompanyDataTable
                  area={area.value}
                  data={resource.rows}
                  loading={resource.loading}
                  refreshing={resource.refreshing}
                  owner={owner}
                  onRemoved={(id) => removed(area.value, id)}
                  finalFocus={finalFocus}
                  onRefresh={() => refresh(area.value)}
                  onOpen={area.value === "products" ? openProduct : openContact}
                  onCreate={(opener) => setSelection({ area: area.value, opener })}
                />
              )}
            </TabsContent>
          );
        })}
      </Tabs>
      {selection && <OverlaySuspense>{selection.area === "products" ? (
        <ProductDrawer key={`${userId}:product:${selection.id ?? "new"}`} productId={selection.id} userId={userId} opener={selection.opener}
          onClosed={() => setSelection(null)} onSaved={saved} onRemoved={(id) => removed("products", id)} finalFocus={finalFocus} />
      ) : (
        <ContactDrawer key={`${userId}:contact:${selection.id ?? "new"}`} contactId={selection.id} userId={userId} opener={selection.opener}
          onClosed={() => setSelection(null)} onSaved={saved} onRemoved={(id) => removed("contacts", id)} finalFocus={finalFocus} />
      )}</OverlaySuspense>}
    </div>
  );
}
