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
import { bookings, documents } from './ledger';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  unique,
  uniqueIndex,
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
    /** Optional client key for retry-safe creation (unique per tenant). */
    idempotencyKey: uuid('idempotency_key'),
    ...timestamps,
  },
  (t) => [
    index('contacts_display_name_idx').on(t.displayName),
    unique('contacts_tenant_id_unique').on(t.tenantId, t.id),
    uniqueIndex('contacts_tenant_idempotency_key_unique')
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
  ],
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
  registeredOffice: text('registered_office').notNull().default(''),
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

export const invoiceTemplates = pgTable(
  'invoice_templates',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    contactId: uuid('contact_id'),
    buyerSnapshot: jsonb('buyer_snapshot').notNull().default({}),
    paymentTerms: jsonb('payment_terms'),
    notes: text('notes').notNull().default(''),
    items: jsonb('items').notNull().default([]),
    version: integer('version').notNull().default(1),
    idempotencyKey: uuid('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    ...timestamps,
  },
  (t) => [
    unique('invoice_templates_tenant_id_id_key').on(t.tenantId, t.id),
    unique('invoice_templates_tenant_id_idempotency_key_key').on(
      t.tenantId,
      t.idempotencyKey,
    ),
    foreignKey({
      name: 'invoice_templates_tenant_id_contact_id_fkey',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    check(
      'invoice_templates_name_check',
      sql`length(btrim(${t.name})) BETWEEN 1 AND 200`,
    ),
    check(
      'invoice_templates_buyer_snapshot_check',
      sql`jsonb_typeof(${t.buyerSnapshot})='object'`,
    ),
    check('invoice_templates_notes_check', sql`length(${t.notes})<=10000`),
    check(
      'invoice_templates_items_check',
      sql`jsonb_typeof(${t.items})='array' AND jsonb_array_length(${t.items})<=200`,
    ),
    check('invoice_templates_version_check', sql`${t.version}>0`),
    index('invoice_templates_tenant_created').on(t.tenantId, t.createdAt, t.id),
  ],
);

export const invoices = pgTable(
  'invoices',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    documentType: text('document_type').notNull().default('invoice'),
    number: text('number').notNull(),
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
    sourceTemplateId: uuid('source_template_id'),
    templateMonth: text('template_month'),
    idempotencyKey: uuid('idempotency_key'),
    templateRequestHash: text('template_request_hash'),
    paymentTerms: jsonb('payment_terms'),
    sellerContactId: uuid('seller_contact_id'),
    documentSettings: jsonb('document_settings'),
    recipient: jsonb('recipient'),
    draftVersion: integer('draft_version').notNull().default(1),
    issueDate: date('issue_date'),
    dueDate: date('due_date'),
    validUntil: date('valid_until'),
    /** Liefer-/Leistungsdatum (§14 Abs. 4 Nr. 6, XRechnung BT-72). */
    deliveryDate: date('delivery_date'),
    servicePeriodStart: date('service_period_start'),
    servicePeriodEnd: date('service_period_end'),
    invoiceFormat: text('invoice_format').notNull().default('xrechnung'),
    pdfBusinessCase: text('pdf_business_case'),
    pdfRecipientConsent: boolean('pdf_recipient_consent')
      .notNull()
      .default(false),
    /** Immutable explicit pending-tax request plus server acceptance stamp. */
    pendingTax: jsonb('pending_tax'),
    pendingTaxFingerprint: text('pending_tax_fingerprint'),
    /** Hashes der ausgestellten Dateien; die Dateien stehen in stored_files.
     * Inhalte hier nur aus der Zeit vor 0080, bis `files-move` sie umzieht. */
    finalizedXml: text('finalized_xml'),
    finalizedPdfB64: text('finalized_pdf_b64'),
    xmlSha256: text('xml_sha256'),
    pdfSha256: text('pdf_sha256'),
    notes: text('notes').notNull().default(''),
    netTotal: bigint('net_total', { mode: 'number' }),
    taxTotal: bigint('tax_total', { mode: 'number' }),
    grossTotal: bigint('gross_total', { mode: 'number' }),
    ...timestamps,
  },
  (t) => [
    check(
      'invoice_format_check',
      sql`(${t.invoiceFormat}='xrechnung' AND ${t.pdfBusinessCase} IS NULL AND NOT ${t.pdfRecipientConsent}) OR (${t.invoiceFormat}='zugferd' AND ${t.pdfBusinessCase} IS NULL AND NOT ${t.pdfRecipientConsent}) OR (${t.invoiceFormat}='pdf' AND ${t.documentType}='invoice' AND ((${t.pdfBusinessCase} IS NOT DISTINCT FROM 'domestic-standard' AND ${t.pdfRecipientConsent}) OR (${t.pdfBusinessCase} IS NOT DISTINCT FROM 'eu-reverse-charge' AND NOT ${t.pdfRecipientConsent})) AND ${t.finalizedXml} IS NULL AND ${t.xmlSha256} IS NULL)`,
    ),
    check(
      'invoice_pending_tax_pair',
      sql`(${t.pendingTax} is null and ${t.pendingTaxFingerprint} is null) or (${t.pendingTax} is not null and jsonb_typeof(${t.pendingTax})='object' and ${t.pendingTaxFingerprint} is not null and ${t.pendingTaxFingerprint} ~ '^[a-f0-9]{64}$')`,
    ),
    uniqueIndex('invoice_pending_tax_request_unique')
      .on(t.tenantId, sql`lower(${t.pendingTax}->>'idempotency_key')`)
      .where(sql`${t.pendingTax} is not null`),
    unique('invoices_tenant_id_unique').on(t.tenantId, t.id),
    unique('invoice_template_request_unique').on(t.tenantId, t.idempotencyKey),
    foreignKey({
      name: 'invoice_required_seller_tenant_fk',
      columns: [t.tenantId, t.sellerContactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    foreignKey({
      name: 'invoice_source_template_tenant_fk',
      columns: [t.tenantId, t.sourceTemplateId],
      foreignColumns: [invoiceTemplates.tenantId, invoiceTemplates.id],
    }),
    index('invoice_template_drafts').on(
      t.tenantId,
      t.sourceTemplateId,
      t.createdAt,
      t.id,
    ),
    unique('invoices_tenant_type_number_unique').on(
      t.tenantId,
      t.documentType,
      t.number,
    ),
    foreignKey({
      name: 'invoices_tenant_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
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
    name: text('name'),
    discount: jsonb('discount'),
    quantity: numeric('quantity', { precision: 12, scale: 4 }),
    unit: text('unit').notNull().default('Stk'),
    servicePeriodStart: date('service_period_start'),
    servicePeriodEnd: date('service_period_end'),
    taxExemptionReason: text('tax_exemption_reason'),
    netPrice: bigint('net_price', { mode: 'number' }),
    taxRate: numeric('tax_rate', { precision: 5, scale: 2 }),
  },
  (t) => [
    index('invoice_items_invoice_idx').on(t.invoiceId),
    foreignKey({
      name: 'invoice_items_tenant_invoice_fk',
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
  ],
);

export const invoicePayments = pgTable(
  'invoice_payments',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id, { onDelete: 'cascade' }),
    // Composite tenant-safe FK is enforced by migration 0013.
    bookingId: uuid('booking_id'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    paidAt: date('paid_at'),
  },
  (t) => [
    index('invoice_payments_invoice_idx').on(t.invoiceId),
    unique('invoice_payments_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'invoice_payments_tenant_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      name: 'invoice_payments_tenant_invoice_fk',
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
  ],
);

// Immutable full cancellation documents, linked to the retained original.
export const invoiceCorrections = pgTable(
  'invoice_corrections',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    originalInvoiceId: uuid('original_invoice_id').notNull(),
    number: text('number').notNull(),
    issueDate: date('issue_date').notNull(),
    reason: text('reason').notNull(),
    legalGround: text('legal_ground'),
    documentId: uuid('document_id'),
    documentSha256: text('document_sha256'),
    vatPendingAccountId: uuid('vat_pending_account_id'),
    netTotal: bigint('net_total', { mode: 'number' }).notNull(),
    taxTotal: bigint('tax_total', { mode: 'number' }).notNull(),
    grossTotal: bigint('gross_total', { mode: 'number' }).notNull(),
    finalizedXml: text('finalized_xml'),
    finalizedPdfB64: text('finalized_pdf_b64'),
    xmlSha256: text('xml_sha256'),
    pdfSha256: text('pdf_sha256').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('invoice_corrections_tenant_id_unique').on(t.tenantId, t.id),
    unique('invoice_corrections_original_unique').on(
      t.tenantId,
      t.originalInvoiceId,
    ),
    unique('invoice_corrections_number_unique').on(t.tenantId, t.number),
    foreignKey({
      name: 'invoice_corrections_original_fk',
      columns: [t.tenantId, t.originalInvoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
  ],
);

// Immutable actual cash returns. Composite FKs and allocation guards in 0022.
export const invoiceRefunds = pgTable(
  'invoice_refunds',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    sourcePaymentId: uuid('source_payment_id').notNull(),
    correctionId: uuid('correction_id'),
    kind: text('kind').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    refundedAt: date('refunded_at').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    bankCoaId: uuid('bank_coa_id').notNull(),
    documentId: uuid('document_id').notNull(),
    documentSha256: text('document_sha256').notNull(),
    reference: text('reference').notNull(),
    reason: text('reason').notNull(),
    idempotencyKey: uuid('idempotency_key').notNull(),
    sourceBookingId: uuid('source_booking_id'),
    allocations: jsonb('allocations').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('invoice_refunds_tenant_id_unique').on(t.tenantId, t.id),
    unique('invoice_refunds_replay_unique').on(t.tenantId, t.idempotencyKey),
    unique('invoice_refunds_reference_unique').on(
      t.tenantId,
      t.bankAccountId,
      t.reference,
    ),
    unique('invoice_refunds_source_booking_unique').on(
      t.tenantId,
      t.sourceBookingId,
    ),
    foreignKey({
      name: 'invoice_refunds_invoice_fk',
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    foreignKey({
      name: 'invoice_refunds_payment_fk',
      columns: [t.tenantId, t.sourcePaymentId],
      foreignColumns: [invoicePayments.tenantId, invoicePayments.id],
    }),
    foreignKey({
      name: 'invoice_refunds_correction_fk',
      columns: [t.tenantId, t.correctionId],
      foreignColumns: [invoiceCorrections.tenantId, invoiceCorrections.id],
    }),
  ],
);

// ---------------------------------------------------------------- reminders -
// Invoice attachment originals stay in the existing document store. The SQL
// migration owns finalized-link, document-integrity and no-TRUNCATE guards.
export const invoiceAttachments = pgTable(
  'invoice_attachments',
  {
    tenantId: uuid('tenant_id').notNull(),
    invoiceId: uuid('invoice_id').notNull(),
    documentId: uuid('document_id').notNull(),
    position: integer('position').notNull(),
    filename: text('filename').notNull(),
    documentPath: text('document_path').notNull(),
    documentSha256: text('document_sha256').notNull(),
    documentBytes: integer('document_bytes').notNull(),
    mediaType: text('media_type').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.invoiceId, t.documentId] }),
    unique('invoice_attachments_position_unique').on(
      t.tenantId,
      t.invoiceId,
      t.position,
    ),
    foreignKey({
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    index('invoice_attachments_document_idx').on(t.tenantId, t.documentId),
    check(
      'invoice_attachments_position_valid',
      sql`${t.position} between 1 and 20`,
    ),
    check(
      'invoice_attachments_hash_valid',
      sql`${t.documentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_attachments_bytes_valid',
      sql`${t.documentBytes} between 1 and 20971520`,
    ),
    check('invoice_attachments_path_valid', sql`${t.documentPath}<>''`),
    check(
      'invoice_attachments_filename_valid',
      sql`length(${t.filename}) between 1 and 255`,
    ),
    check(
      'invoice_attachments_media_valid',
      sql`${t.mediaType} in ('application/pdf','text/xml','application/zip','image/jpeg','image/png','text/plain')`,
    ),
  ],
);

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
