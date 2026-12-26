import { useResourceQuery, type ResourceQuery } from "@/lib/resources"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { currentInvoiceOwner, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api";
import { confirmedRead } from "@/lib/session-check";
import { formatUnitPrice, type CompanyDataKind, type CompanyDataRecord, type Contact, type Product } from "@/lib/company-data";
import type { CompanyDataRow } from "./company-data-table";

const loadFailed = "Liste konnte nicht geladen werden. Erneut versuchen.";
function contactRow(contact: Contact): CompanyDataRow {
  if (
    !contact ||
    typeof contact.id !== "string" ||
    typeof contact.display_name !== "string" ||
    !Array.isArray(contact.types) ||
    !Array.isArray(contact.addresses)
  )
    throw new Error(loadFailed);
  const address =
    contact.addresses.find((item) => item.kind === "billing") ??
    contact.addresses[0];
  // Domestic addresses read better without the country code; foreign ones keep it.
  const place = address
    ? [address.zip, address.city, address.country?.toUpperCase() === "DE" ? "" : address.country].filter(Boolean).join(" ")
    : "";
  const legalName = contact.company_details?.legal_name;
  const detail =
    typeof legalName === "string" && legalName !== contact.display_name
      ? legalName
      : "";
  return {
    id: contact.id,
    archived: contact.archived, archived_at: contact.archived_at, can_delete: contact.can_delete, delete_block_reason: contact.delete_block_reason,
    name: contact.display_name,
    person: contact.entity_type === "person",
    detail,
    search: [
      contact.display_name,
      legalName,
      contact.abbreviation,
      contact.email,
      contact.phone,
      ...contact.addresses.flatMap((item) => [
        item.street,
        item.zip,
        item.city,
        item.country,
      ]),
    ]
      .filter(Boolean)
      .join(" "),
    email: contact.email ?? "",
    phone: contact.phone ?? "",
    place,
    types: contact.types,
    netPrice: 0,
    priceLabel: "",
    taxRate: 0,
    unit: "",
    active: true,
  };
}
function productRow(product: Product): CompanyDataRow {
  if (
    !product ||
    typeof product.id !== "string" ||
    typeof product.name !== "string" ||
    !Number.isSafeInteger(product.net_price) ||
    !Number.isFinite(Number(product.tax_rate)) ||
    typeof product.active !== "boolean"
  )
    throw new Error(loadFailed);
  const priceLabel = formatUnitPrice(product.net_price);
  return {
    id: product.id,
    archived: product.archived, archived_at: product.archived_at, can_delete: product.can_delete, delete_block_reason: product.delete_block_reason,
    name: product.name,
    person: false,
    detail: product.description ?? "",
    search: [product.name, product.description, product.unit]
      .filter(Boolean)
      .join(" "),
    email: "",
    phone: "",
    place: "",
    types: [],
    netPrice: product.net_price,
    priceLabel,
    taxRate: Number(product.tax_rate),
    unit: product.unit,
    active: product.active,
  };
}

/** The whole address book or price list, checked row by row. */
export const companyList = (kind: "contacts" | "products", owned: InvoiceOwner): ResourceQuery<CompanyDataRow[]> => ({
  queryKey: ["company", owned, kind === "contacts" ? "/v1/contacts" : "/v1/articles"],
  load: async (signal) => {
    let owner = owned;
    async function ownedRead<T>(path: string): Promise<T> {
      const read = invoiceRequest<T>(path, { signal: signal });
      const check = currentInvoiceOwner(owned.userId, owner);
      const value = await confirmedRead(read, check);
      owner = await check;
      signal.throwIfAborted();
      return value;
    }
        let rows: CompanyDataRow[];
        if (kind === "contacts") {
          const all: CompanyDataRow[] = [];
          const ids = new Set<string>();
          for (let page = 1; ; page++) {
            const contacts = await ownedRead<Contact[]>(
              `/v1/contacts?limit=100&page=${page}`,
            );
            if (!Array.isArray(contacts) || contacts.length > 100)
              throw new Error(loadFailed);
            for (const contact of contacts) {
              const row = contactRow(contact);
              if (ids.has(row.id))
                throw new Error(loadFailed);
              ids.add(row.id);
              all.push(row);
            }
            if (contacts.length < 100) break;
          }
          // The company profile lives under Einstellungen > Unternehmen.
          rows = all.filter((row) => !row.types.includes("own"));
        } else {
          const products = await ownedRead<Product[]>("/v1/articles");
          if (!Array.isArray(products)) throw new Error(loadFailed);
          rows = products.map(productRow);
          if (new Set(rows.map((row) => row.id)).size !== rows.length)
            throw new Error(loadFailed);
        }
        if (rows.some((row) => row.archived === true)) throw new Error(loadFailed);
        return rows
  },
})

/** The list shows a saved entry right away; the next read confirms it. */
export function showSavedRecord(client: QueryClient, kind: CompanyDataKind, owner: InvoiceOwner, saved: CompanyDataRecord) {
  if ("entity_type" in saved && saved.types.includes("own")) return
  const row = "entity_type" in saved ? contactRow(saved) : productRow(saved)
  client.setQueryData<CompanyDataRow[]>(companyList(kind === "contacts" ? "contacts" : "products", owner).queryKey, (rows) =>
    !rows ? rows : rows.some((old) => old.id === row.id) ? rows.map((old) => (old.id === row.id ? row : old)) : [row, ...rows])
}

/** Keep confirmed rows during a refresh so Drawer return-focus targets survive. */
export function useCompanyData(kind: "contacts" | "products", revision: number, owner: InvoiceOwner) {
  const client = useQueryClient()
  const query = companyList(kind, owner)
  const result = useResourceQuery(query, () => loadFailed, { revision })
  return {
    rows:result.data ?? [], error:result.error, loading:result.loading, refreshing:result.refreshing,
    removeRow:(id:string)=>client.setQueryData<CompanyDataRow[]>(query.queryKey,old=>old?.filter(row=>row.id!==id)),
  }
}
