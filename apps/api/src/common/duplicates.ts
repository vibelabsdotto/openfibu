import { sql } from 'drizzle-orm';
import { formatDe } from '../money';
import type { DbExecutor } from './audit';
import { workflowRecordFilter } from './workflow-removal';

/** Hints only. Nothing here refuses a write or changes a fingerprint. */
export interface DuplicateIssue {
  code: string;
  message: string;
  related: { type: 'document' | 'booking' | 'invoice'; id: string };
}

export interface DocumentFacts {
  id: string;
  number: string;
  date: string;
  supplier: string;
  amount: number | null;
  currency: string;
  /** Invoice numbers of the supplier, as far as somebody wrote them down. */
  invoice_numbers: string[];
  hash: string | null;
}

export type DocumentTwin = {
  reason: 'same_file' | 'same_invoice_number' | 'same_amount_and_date';
  document: DocumentFacts;
};

export interface BookingFacts {
  id: string | null;
  date: string;
  tax_date: string;
  amount: number;
  tax_amount: number;
  currency: string;
  contact_id: string | null;
  document_number: string;
  parent_booking_id: string | null;
  invoice_id: string | null;
  debit: string;
  credit: string;
  documents: string[];
}

const plain = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const day = (iso: string) => iso.split('-').reverse().join('.');

/** `Rechnung 4711-A vom ...`, `Invoice no. AB-0001`. Dates do not count. */
export function invoiceNumbersIn(text: string): string[] {
  const found = text.matchAll(
    /(?:rechnungsnummer|rechnungsnr\.?|rechnung|invoice|re\.?-?nr\.?)[\s:#]*(?:(?:nr\.?|no\.?|nummer|number|zu)[\s:#]*)?([\p{L}\p{N}][\p{L}\p{N}/_-]{4,})/giu,
  );
  return [...found]
    .map((match) => match[1])
    .filter((value) => /\d/.test(value) && !/^\d{4}-\d{2}-\d{2}$/.test(value))
    .map(plain);
}

export async function documentFacts(
  tx: DbExecutor,
  tenant: string,
): Promise<Map<string, DocumentFacts>> {
  const found =
    await tx.execute(sql`select d.id, coalesce(d.number,'') as number,
      coalesce(d.date::text,'') as date, d.counterparty, d.total_amount::text as amount,
      coalesce(d.currency,'EUR') as currency, d.info, d.content_sha256 as hash,
      d.extracted_json#>>'{fields,number}' as xml_number,
      d.extracted_json#>>'{fields,seller_name}' as xml_seller,
      array(select b.document_number from booking_documents bd
        join bookings b on b.tenant_id=bd.tenant_id and b.id=bd.booking_id
        where bd.tenant_id=d.tenant_id and bd.document_id=d.id
          and b.type='entry' and b.document_number not in ('', d.number)) as booked_numbers
    from documents d where d.tenant_id=${tenant} and d.kind='document'
      and ${workflowRecordFilter('document', sql`d.id`)}`);
  return new Map(
    (found.rows as Array<Record<string, unknown>>).map((row) => {
      const text = (key: string) => (row[key] as string | null) ?? '';
      return [
        String(row.id),
        {
          id: String(row.id),
          number: text('number'),
          date: text('date'),
          supplier: plain(text('counterparty') || text('xml_seller')),
          amount: row.amount === null ? null : Number(row.amount),
          currency: text('currency'),
          invoice_numbers: [
            ...new Set(
              [
                plain(text('xml_number')),
                ...(row.booked_numbers as string[]).map(plain),
                ...invoiceNumbersIn(text('info')),
              ].filter((value) => value.length >= 4),
            ),
          ],
          hash: row.hash as string | null,
        },
      ];
    }),
  );
}

export function documentTwin(
  a: DocumentFacts,
  b: DocumentFacts,
): DocumentTwin | null {
  if (a.id === b.id) return null;
  if (a.hash && a.hash === b.hash) return { reason: 'same_file', document: b };
  const sameSupplier = a.supplier !== '' && a.supplier === b.supplier;
  if (
    (sameSupplier || !a.supplier || !b.supplier) &&
    a.invoice_numbers.some((number) => b.invoice_numbers.includes(number))
  )
    return { reason: 'same_invoice_number', document: b };
  if (
    sameSupplier &&
    a.amount &&
    a.amount === b.amount &&
    a.currency === b.currency &&
    a.date === b.date
  )
    return { reason: 'same_amount_and_date', document: b };
  return null;
}

const documentLabel = (document: DocumentFacts) =>
  document.number ? `Beleg ${document.number}` : 'Ein anderer Beleg';

/** What to show next to an uploaded document. */
export async function documentDuplicates(
  tx: DbExecutor,
  tenant: string,
  id: string,
): Promise<DuplicateIssue[]> {
  const facts = await documentFacts(tx, tenant);
  const own = facts.get(id);
  if (!own) return [];
  const text: Record<DocumentTwin['reason'], (label: string) => string> = {
    same_file: (label) => `${label} ist dieselbe Datei.`,
    same_invoice_number: (label) =>
      `${label} nennt dieselbe Rechnungsnummer. Gehören beide zum selben Kauf, buche ihn nur einmal.`,
    same_amount_and_date: (label) =>
      `${label} hat denselben Lieferanten, Betrag und Tag. Gehören beide zum selben Kauf, buche ihn nur einmal.`,
  };
  return [...facts.values()].flatMap((other) => {
    const twin = documentTwin(own, other);
    return twin
      ? [
          {
            code: `document_${twin.reason}`,
            message: text[twin.reason](documentLabel(other)),
            related: { type: 'document' as const, id: other.id },
          },
        ]
      : [];
  });
}

export async function bookingFacts(
  tx: DbExecutor,
  tenant: string,
): Promise<BookingFacts[]> {
  const found = await tx.execute(sql`select b.id, b.booking_date::text as date,
      coalesce(b.tax_date,b.booking_date)::text as tax_date, b.amount::text as amount,
      b.tax_amount::text as tax_amount, b.currency, b.contact_id, b.document_number,
      b.parent_booking_id, b.invoice_id, coalesce(d.number,'') as debit,
      coalesce(c.number,'') as credit,
      array(select bd.document_id::text from booking_documents bd
        where bd.tenant_id=b.tenant_id and bd.booking_id=b.id) as documents
    from bookings b
    left join chart_of_accounts d on d.tenant_id=b.tenant_id and d.id=b.coa_id
    left join chart_of_accounts c on c.tenant_id=b.tenant_id and c.id=b.counter_coa_id
    where b.tenant_id=${tenant} and b.type='entry' and b.status in ('draft','posted')
      and b.tax_source_booking_id is null and b.reversal_of is null and b.amount<>0
      and b.posting_kind in ('manual','import','invoice-revenue')
      and not exists(select 1 from bookings r where r.tenant_id=b.tenant_id and r.reversal_of=b.id)
      and ${workflowRecordFilter('booking', sql`b.id`)}
    order by b.booking_date, b.created_at, b.id`);
  return (found.rows as Array<Record<string, unknown>>).map((row) => ({
    ...(row as unknown as BookingFacts),
    amount: Number(row.amount),
    tax_amount: Number(row.tax_amount),
  }));
}

const isPurchase = (b: BookingFacts) => /^[0567]\d{3}$/.test(b.debit);
const isRevenue = (b: BookingFacts) => /^4[0-7]\d{2}$/.test(b.credit);
/** Two bank transactions prove two payments. */
const twoPayments = (a: BookingFacts, b: BookingFacts) =>
  a.parent_booking_id !== null &&
  b.parent_booking_id !== null &&
  a.parent_booking_id !== b.parent_booking_id;
const sameAmount = (a: BookingFacts, b: BookingFacts) =>
  a.currency === b.currency &&
  (a.amount === b.amount ||
    Math.abs(a.amount + a.tax_amount - b.amount - b.tax_amount) < 100);

/** Why two bookings may be the same event, or null. */
function bookingTwin(
  a: BookingFacts,
  b: BookingFacts,
  documents: Map<string, DocumentFacts>,
): string | null {
  if (a.id === b.id || !sameAmount(a, b)) return null;
  const purchase = isPurchase(a) && isPurchase(b);
  if (!purchase && !(isRevenue(a) && isRevenue(b))) return null;
  if (a.invoice_id && b.invoice_id) return null;
  if (a.documents.some((id) => b.documents.includes(id)))
    return a.debit === b.debit && a.credit === b.credit && !twoPayments(a, b)
      ? 'gleicher Beleg'
      : null;
  for (const own of a.documents)
    for (const other of b.documents) {
      const [x, y] = [documents.get(own), documents.get(other)];
      const twin = x && y && documentTwin(x, y);
      if (twin)
        return {
          same_file: 'gleiche Datei',
          same_invoice_number: 'gleiche Rechnungsnummer',
          same_amount_and_date: 'gleicher Lieferant und Tag',
        }[twin.reason];
    }
  if (
    a.document_number.length >= 4 &&
    plain(a.document_number) === plain(b.document_number) &&
    (a.contact_id === b.contact_id || !a.contact_id || !b.contact_id)
  )
    return 'gleiche Belegnummer';
  return a.contact_id !== null &&
    a.contact_id === b.contact_id &&
    a.date === b.date &&
    !twoPayments(a, b)
    ? 'gleicher Kontakt und Tag'
    : null;
}

export interface DuplicateIndex {
  documents: Map<string, DocumentFacts>;
  bookings: BookingFacts[];
  invoices: InvoiceDraftFacts[];
}

export async function duplicateIndex(
  tx: DbExecutor,
  tenant: string,
): Promise<DuplicateIndex> {
  return {
    documents: await documentFacts(tx, tenant),
    bookings: await bookingFacts(tx, tenant),
    invoices: await invoiceDraftFacts(tx, tenant),
  };
}

export function bookingDuplicates(
  { documents, bookings }: DuplicateIndex,
  own: BookingFacts,
): DuplicateIssue[] {
  return bookings.flatMap((other) => {
    const why = bookingTwin(own, other, documents);
    return why
      ? [
          {
            code: 'possible_duplicate_booking',
            message: `Vielleicht doppelt: Die Buchung vom ${day(other.date)} über ${formatDe(other.amount, 2)} ${other.currency} sieht gleich aus (${why}).`,
            related: { type: 'booking' as const, id: other.id! },
          },
        ]
      : [];
  });
}

export interface InvoiceDraftFacts {
  id: string;
  net: number;
  contact_id: string | null;
  issue_date: string | null;
  service_date: string | null;
}

export async function invoiceDraftFacts(
  tx: DbExecutor,
  tenant: string,
  id?: string,
): Promise<InvoiceDraftFacts[]> {
  const found =
    await tx.execute(sql`select i.id, i.net_total::text as net, i.contact_id,
      i.issue_date::text as issue_date,
      coalesce(i.service_period_end, i.delivery_date)::text as service_date
    from invoices i where i.tenant_id=${tenant} and i.document_type='invoice'
      and i.status='draft' and i.net_total<>0
      and ${id ? sql`i.id=${id}::uuid` : workflowRecordFilter('invoice', sql`i.id`)}`);
  return (found.rows as Array<Record<string, unknown>>).map((row) => ({
    ...(row as unknown as InvoiceDraftFacts),
    net: Number(row.net),
  }));
}

/** Revenue booked without an invoice that this draft would book again. */
export function invoiceDuplicates(
  { bookings }: Pick<DuplicateIndex, 'bookings'>,
  invoice: InvoiceDraftFacts,
): BookingFacts[] {
  const dates = [invoice.service_date, invoice.issue_date].filter(
    (value): value is string => value !== null,
  );
  const near = (a: string, b: string, days: number) =>
    Math.abs(Date.parse(a) - Date.parse(b)) <= days * 86_400_000;
  const found = bookings.filter(
    (b) =>
      b.invoice_id === null &&
      isRevenue(b) &&
      b.amount === invoice.net &&
      (!b.contact_id ||
        !invoice.contact_id ||
        b.contact_id === invoice.contact_id) &&
      dates.some((d) => near(d, b.date, 62) || near(d, b.tax_date, 62)),
  );
  // Equal amounts on several days are a regular payment, not a double one.
  return found.length <= 1
    ? found
    : found.filter((b) => dates.some((d) => d === b.date || d === b.tax_date));
}

export const invoiceDraftIssue = (
  booking: BookingFacts,
  invoice: InvoiceDraftFacts,
): DuplicateIssue => ({
  code: 'invoice_draft_maybe_booked',
  message: `Es gibt einen Rechnungsentwurf über denselben Betrag. Der Erlös vom ${day(booking.date)} ist schon gebucht. Lösche den Entwurf oder die Buchung, wenn beide dasselbe meinen.`,
  related: { type: 'invoice', id: invoice.id },
});

/** Everything to look at before this booking is kept. */
export const bookingHints = (
  index: DuplicateIndex,
  own: BookingFacts,
): DuplicateIssue[] => {
  const bookings = [...index.bookings.filter(({ id }) => id !== own.id), own];
  return [
    ...bookingDuplicates(index, own),
    ...index.invoices
      .filter((invoice) =>
        invoiceDuplicates({ bookings }, invoice).includes(own),
      )
      .map((invoice) => invoiceDraftIssue(own, invoice)),
  ];
};

export const invoiceDuplicateIssue = (
  booking: BookingFacts,
): DuplicateIssue => ({
  code: 'revenue_maybe_booked',
  message: `Dieser Erlös ist vielleicht schon gebucht: Buchung vom ${day(booking.date)} über ${formatDe(booking.amount, 2)} ${booking.currency}. Stellst du die Rechnung aus, zählt der Erlös ein zweites Mal.`,
  related: { type: 'booking', id: booking.id! },
});
