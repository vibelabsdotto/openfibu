"use client";

import { useEffect, useState } from "react";
import { currentInvoiceOwner, invoiceRequest, type InvoiceOwner } from "@/lib/invoice-api";
import { confirmedRead } from "@/lib/session-check";
import type { Contact, Product } from "@/lib/company-data";
import type { CompanyDataRow } from "./company-data-table";

function contactRow(contact: Contact): CompanyDataRow {
  if (
    !contact ||
    typeof contact.id !== "string" ||
    typeof contact.display_name !== "string" ||
    !Array.isArray(contact.types) ||
    !Array.isArray(contact.addresses)
  )
    throw new Error("Die Kontaktliste enthält unvollständige Daten.");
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
  const registration =
    contact.company_details?.tax_id || contact.company_details?.tax_number;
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
    registration: typeof registration === "string" ? registration : "",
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
    throw new Error("Die Produktliste enthält unvollständige Daten.");
  const value = BigInt(product.net_price);
  const absolute = value < BigInt(0) ? -value : value;
  const fraction = String(absolute % BigInt(10000))
    .padStart(4, "0")
    .replace(/00$/, "");
  const priceLabel = `${value < BigInt(0) ? "−" : ""}${(absolute / BigInt(10000)).toLocaleString("de-DE")},${fraction} €`;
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
    registration: "",
    netPrice: product.net_price,
    priceLabel,
    taxRate: Number(product.tax_rate),
    unit: product.unit,
    active: product.active,
  };
}

/** Keep confirmed rows during a refresh so Drawer return-focus targets survive. */
export function useCompanyData(
  kind: "contacts" | "products",
  userId: string,
  revision: number,
  archived: boolean,
  expectedOwner: InvoiceOwner,
) {
  const [result, setResult] = useState<{
    userId: string;
    kind: string;
    archived: boolean;
    revision: number;
    rows: CompanyDataRow[];
    error: string | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    let active = true;
    // Read only: dispatch each request first and confirm the owner right after
    // it, in parallel. The check is never older than the read it confirms.
    let owner = expectedOwner;
    async function ownedRead<T>(path: string): Promise<T> {
      const read = invoiceRequest<T>(path, { signal: controller.signal });
      const check = currentInvoiceOwner(userId, owner);
      const value = await confirmedRead(read, check);
      owner = await check;
      controller.signal.throwIfAborted();
      return value;
    }
    async function load() {
      try {
        let rows: CompanyDataRow[];
        if (kind === "contacts") {
          const all: CompanyDataRow[] = [];
          const ids = new Set<string>();
          for (let page = 1; ; page++) {
            const contacts = await ownedRead<Contact[]>(
              `/v1/contacts?limit=100&page=${page}${archived ? "&archived=true" : ""}`,
            );
            if (!Array.isArray(contacts) || contacts.length > 100)
              throw new Error(
                "Die Kontaktliste konnte nicht vollständig geladen werden.",
              );
            for (const contact of contacts) {
              const row = contactRow(contact);
              if (ids.has(row.id))
                throw new Error(
                  "Die Kontaktliste hat sich beim Laden geändert. Bitte aktualisieren.",
                );
              ids.add(row.id);
              all.push(row);
            }
            if (contacts.length < 100) break;
          }
          rows = all;
        } else {
          const products = await ownedRead<Product[]>(`/v1/articles${archived ? "?archived=true" : ""}`);
          if (!Array.isArray(products))
            throw new Error("Die Produktliste konnte nicht bestätigt werden.");
          rows = products.map(productRow);
          if (new Set(rows.map((row) => row.id)).size !== rows.length)
            throw new Error(
              "Die Produktliste enthält doppelte Einträge. Bitte aktualisieren.",
            );
        }
        if (rows.some((row) => (row.archived === true) !== archived)) throw new Error("Die Antwort bestätigt die gewählte aktive Liste oder das Archiv nicht. Bitte aktualisieren.");
        if (active) setResult({ userId, kind, archived, revision, rows, error: null });
      } catch (error) {
        if (active)
          setResult({
            userId,
            kind,
            archived,
            revision,
            rows: [],
            error:
              error instanceof Error && error.name === "Error"
                ? error.message
                : "Die Verbindung wurde unterbrochen. Bitte erneut versuchen.",
          });
      } finally {
        clearTimeout(timeout);
      }
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [kind, userId, revision, archived, expectedOwner]);
  const current =
    result?.userId === userId && result.kind === kind && result.archived === archived ? result : null;
  return {
    rows: current?.rows ?? [],
    error: current?.revision === revision ? current.error : null,
    loading: current?.revision !== revision,
    removeRow: (id: string) => setResult((value) => value ? { ...value, rows: value.rows.filter((row) => row.id !== id) } : null),
  };
}
