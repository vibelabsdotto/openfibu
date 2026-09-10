import type { Invoice, InvoiceItem } from "./types";

export type InvoiceTemplate = {
  payment_terms?: import('./invoice-fields').PaymentTerms | null;
  required_field_issues?: import('./invoice-fields').FieldIssue[];
  id: string;
  name: string;
  contact_id: string | null;
  buyer_snapshot: Record<string, string>;
  notes: string;
  items: InvoiceItem[];
  version: number;
  idempotency_key: string;
  created_at?: string;
  updated_at?: string;
};
export type TemplateDraft = Invoice & {
  source_template_id: string;
  template_month: string;
  idempotency_key: string;
};
export type TemplatePage<T> = {
  data: T[];
  total: number;
  page: number;
  limit: number;
};

/** Never derive editable unit prices from the rounded *_eur response field. */
export function exactTemplatePrice(value: number | string): string {
  if (typeof value === "number" && !Number.isSafeInteger(value))
    throw new Error("Ungültiger exakter Positionspreis.");
  if (!/^-?\d+$/.test(String(value)))
    throw new Error("Ungültiger exakter Positionspreis.");
  const minor = BigInt(value);
  const absolute = minor < BigInt(0) ? -minor : minor;
  return `${minor < BigInt(0) ? "-" : ""}${absolute / BigInt(10000)}.${String(absolute % BigInt(10000)).padStart(4, "0")}`;
}

export function templatePage<T>(value: TemplatePage<T>): TemplatePage<T> {
  if (
    !value ||
    !Array.isArray(value.data) ||
    !Number.isSafeInteger(value.total) ||
    value.total < 0 ||
    !Number.isSafeInteger(value.page) ||
    value.page < 1 ||
    !Number.isSafeInteger(value.limit) ||
    value.limit < 1 ||
    value.limit > 100 ||
    value.data.length > value.limit ||
    value.data.length !==
      Math.max(
        0,
        Math.min(value.limit, value.total - (value.page - 1) * value.limit),
      )
  )
    throw new Error("Unvollständige Listenrücklesung. Bitte erneut prüfen.");
  return value;
}
