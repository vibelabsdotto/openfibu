/**
 * Sales-Slice Tabellen (CONTRACT.md §2: contacts-3NF, invoices, reminders).
 * Drizzle/pg. IDs als UUID werden im App-Layer per randomUUID() vergeben
 * (kein DB-Default). Geld als BIGINT Minor Units (SCALE=4).
 *
 * Fremdschlüssel ausserhalb des Slice (articles, bookings, number_ranges)
 * werden bewusst NICHT als drizzle-FK modelliert — diese Tabellen liefert
 * der Ledger-/Masterdata-Slice. `article_id`/`booking_id` sind daher reine
 * UUID-Spalten (NULL-bares SET-NULL-Verhalten wird im Service gepflegt);
 * der Integrator kann die FKs in der Migration nachziehen.
 * Zugriff auf `bookings`/`number_ranges` erfolgt per Raw-SQL (siehe
 * invoices-Service), damit kein Import ausserhalb des Slice nötig ist.
 */
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  bigint,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
};

// ---------------------------------------------------------------- contacts --

export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    entityType: text('entity_type').notNull().default('company'),
    displayName: text('display_name').notNull(),
    abbreviation: text('abbreviation').notNull().default(''),
    email: text('email').notNull().default(''),
    phone: text('phone').notNull().default(''),
    website: text('website').notNull().default(''),
    notes: text('notes').notNull().default(''),
    ...timestamps,
  },
  (t) => [index('contacts_display_name_idx').on(t.displayName)],
);

export const contactAddresses = pgTable(
  'contact_addresses',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull().default('other'),
    street: text('street').notNull().default(''),
    zip: text('zip').notNull().default(''),
    city: text('city').notNull().default(''),
    country: text('country').notNull().default('DE'),
  },
  (t) => [index('contact_addresses_contact_idx').on(t.contactId)],
);

export const companyDetails = pgTable('company_details', {
  contactId: uuid('contact_id')
    .primaryKey()
    .references(() => contacts.id, { onDelete: 'cascade' }),
  tenantId: uuid('tenant_id').notNull(),
  legalName: text('legal_name').notNull().default(''),
  taxId: text('tax_id').notNull().default(''),
  taxNumber: text('tax_number').notNull().default(''),
  commercialRegister: text('commercial_register').notNull().default(''),
  managingDirector: text('managing_director').notNull().default(''),
  logoPath: text('logo_path').notNull().default(''),
  /** Zahlungsverbindung für XRechnung BG-16 (BT-84/BT-85). */
  iban: text('iban').notNull().default(''),
  bic: text('bic').notNull().default(''),
});

export const personDetails = pgTable('person_details', {
  contactId: uuid('contact_id')
    .primaryKey()
    .references(() => contacts.id, { onDelete: 'cascade' }),
  tenantId: uuid('tenant_id').notNull(),
  firstName: text('first_name').notNull().default(''),
  lastName: text('last_name').notNull().default(''),
  birthDate: date('birth_date'),
  position: text('position').notNull().default(''),
});

export const contactTypeLinks = pgTable(
  'contact_type_links',
  {
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id').notNull(),
    type: text('type').notNull(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.type] })],
);

export const personRoles = pgTable(
  'person_roles',
  {
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id').notNull(),
    role: text('role').notNull(),
  },
  (t) => [primaryKey({ columns: [t.contactId, t.role] })],
);

// ---------------------------------------------------------------- invoices --

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    documentType: text('document_type').notNull().default('invoice'),
    number: text('number').notNull().unique(),
    status: text('status').notNull().default('draft'),
    sellerSnapshot: jsonb('seller_snapshot').notNull(),
    buyerSnapshot: jsonb('buyer_snapshot').notNull(),
    contactId: uuid('contact_id').references(() => contacts.id, {
      onDelete: 'set null',
    }),
    sourceQuoteId: uuid('source_quote_id').references(
      (): AnyPgColumn => invoices.id,
      {
        onDelete: 'set null',
      },
    ),
    issueDate: date('issue_date'),
    dueDate: date('due_date'),
    validUntil: date('valid_until'),
    /** Liefer-/Leistungsdatum (§14 Abs. 4 Nr. 6, XRechnung BT-72). */
    deliveryDate: date('delivery_date'),
    /** Eingefrorenes XRechnung-XML + Hashes (P0-08, gesetzt bei finalize). */
    finalizedXml: text('finalized_xml'),
    finalizedPdfB64: text('finalized_pdf_b64'),
    xmlSha256: text('xml_sha256'),
    pdfSha256: text('pdf_sha256'),
    notes: text('notes').notNull().default(''),
    netTotal: bigint('net_total', { mode: 'number' }).notNull().default(0),
    taxTotal: bigint('tax_total', { mode: 'number' }).notNull().default(0),
    grossTotal: bigint('gross_total', { mode: 'number' }).notNull().default(0),
    ...timestamps,
  },
  (t) => [
    index('invoices_status_idx').on(t.status),
    index('invoices_document_type_idx').on(t.documentType),
    index('invoices_due_date_idx').on(t.dueDate),
  ],
);

export const invoiceItems = pgTable(
  'invoice_items',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    // FK auf articles zieht der Integrator nach (Tabelle aus anderem Slice).
    articleId: uuid('article_id'),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 12, scale: 4 })
      .notNull()
      .default('1'),
    unit: text('unit').notNull().default('Stk'),
    netPrice: bigint('net_price', { mode: 'number' }).notNull().default(0),
    taxRate: numeric('tax_rate', { precision: 5, scale: 2 })
      .notNull()
      .default('19'),
  },
  (t) => [index('invoice_items_invoice_idx').on(t.invoiceId)],
);

export const invoicePayments = pgTable(
  'invoice_payments',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    // FK auf bookings zieht der Integrator nach (Tabelle aus Ledger-Slice).
    bookingId: uuid('booking_id'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    paidAt: date('paid_at'),
  },
  (t) => [index('invoice_payments_invoice_idx').on(t.invoiceId)],
);

// ---------------------------------------------------------------- reminders -

export const reminders = pgTable(
  'reminders',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    level: integer('level').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).defaultNow(),
    notes: text('notes').notNull().default(''),
  },
  (t) => [index('reminders_invoice_idx').on(t.invoiceId)],
);

// ------------------------------------------------------------------- types ---

export type Contact = typeof contacts.$inferSelect;
export type ContactAddress = typeof contactAddresses.$inferSelect;
export type CompanyDetails = typeof companyDetails.$inferSelect;
export type PersonDetails = typeof personDetails.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type InvoiceItem = typeof invoiceItems.$inferSelect;
export type InvoicePayment = typeof invoicePayments.$inferSelect;
export type Reminder = typeof reminders.$inferSelect;
