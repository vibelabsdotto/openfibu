"use client";

import { useEffect, useState } from "react";
import { currentInvoiceOwner, invoiceRequest } from "@/lib/invoice-api";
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
  const place = address
    ? [address.zip, address.city, address.country].filter(Boolean).join(" ")
    : "";
  const legalName = contact.company_details?.legal_name;
  const detail =
    typeof legalName === "string" &&
    legalName !== contact.display_name &&
    legalName
      ? legalName
      : contact.entity_type === "person"
        ? "Person"
        : "Unternehmen";
  const registration =
    contact.company_details?.tax_id || contact.company_details?.tax_number;
  return {
    id: contact.id,
    name: contact.display_name,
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
    name: product.name,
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
) {
  const [result, setResult] = useState<{
    userId: string;
    kind: string;
    revision: number;
    rows: CompanyDataRow[];
    error: string | null;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    let active = true;
    async function load() {
      try {
        const owner = await currentInvoiceOwner(userId);
        let rows: CompanyDataRow[];
        if (kind === "contacts") {
          const all: CompanyDataRow[] = [];
          const ids = new Set<string>();
          for (let page = 1; ; page++) {
            const contacts = await invoiceRequest<Contact[]>(
              `/v1/contacts?limit=100&page=${page}`,
              { signal: controller.signal },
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
          const products = await invoiceRequest<Product[]>("/v1/articles", {
            signal: controller.signal,
          });
          if (!Array.isArray(products))
            throw new Error("Die Produktliste konnte nicht bestätigt werden.");
          rows = products.map(productRow);
          if (new Set(rows.map((row) => row.id)).size !== rows.length)
            throw new Error(
              "Die Produktliste enthält doppelte Einträge. Bitte aktualisieren.",
            );
        }
        await currentInvoiceOwner(userId, owner);
        if (active) setResult({ userId, kind, revision, rows, error: null });
      } catch (error) {
        if (active)
          setResult({
            userId,
            kind,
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
  }, [kind, userId, revision]);
  const current =
    result?.userId === userId && result.kind === kind ? result : null;
  return {
    rows: current?.rows ?? [],
    error: current?.revision === revision ? current.error : null,
    loading: current?.revision !== revision,
  };
}
