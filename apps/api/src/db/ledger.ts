/**
 * Ledger-Tabellen (CONTRACT v1 §2) — drizzle-orm pg.
 * Single source of truth fuer alle Ledger-Module (skr, bank-accounts,
 * categories, articles, number-ranges, documents, bookings).
 * Wird vom Integrator in src/database/schema.ts verdrahtet (databaseSchema);
 * diese Datei exportiert nur die Tabellen (keine DB-Connection, kein Modul).
 */
import { randomUUID } from 'node:crypto';
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

function timestamps() {
  return {
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  };
}

function uuidPk() {
  return uuid('id')
    .primaryKey()
    .$defaultFn(() => randomUUID());
}

/** chart_of_accounts (SKR). UNIQUE(framework, number). */
export const chartOfAccounts = pgTable(
  'chart_of_accounts',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    framework: text('framework').notNull(),
    number: text('number').notNull(),
    name: text('name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    showInMenu: boolean('show_in_menu').notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    unique('chart_of_accounts_framework_number_unique').on(
      t.framework,
      t.number,
    ),
  ],
);

/** bank_accounts. Kasse (name='Kasse', is_cash=true) wird von der Foundation geseedet. */
export const bankAccounts = pgTable('bank_accounts', {
  id: uuidPk(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  holder: text('holder').notNull().default(''),
  iban: text('iban').notNull().default(''),
  bic: text('bic').notNull().default(''),
  bankName: text('bank_name').notNull().default(''),
  skrAccount: text('skr_account').notNull().default(''),
  isCash: boolean('is_cash').notNull().default(false),
});

/** categories (Baum via parent_id self FK SET NULL). */
export const categories = pgTable('categories', {
  id: uuidPk(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, {
    onDelete: 'set null',
  }),
  kind: text('kind').notNull().default('business'),
});

/** articles. net_price BIGINT Minor Units (SCALE=4). */
export const articles = pgTable('articles', {
  id: uuidPk(),
  tenantId: uuid('tenant_id').notNull(),
  name: text('name').notNull(),
  unit: text('unit').notNull().default('Stk'),
  netPrice: bigint('net_price', { mode: 'number' }).notNull().default(0),
  taxRate: numeric('tax_rate', { precision: 5, scale: 2 })
    .notNull()
    .default('19'),
  description: text('description').notNull().default(''),
  active: boolean('active').notNull().default(true),
});

/** number_ranges. kind invoice|receipt. Format YY[Buchstabe][Praefix]### (z. B. 26R001). */
export const numberRanges = pgTable(
  'number_ranges',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    kind: text('kind').notNull(),
    prefix: text('prefix').notNull().default(''),
    letter: text('letter').notNull().default(''),
    current: integer('current').notNull().default(0),
    year: integer('year'),
  },
  (t) => [
    unique('number_ranges_kind_year_letter_prefix_unique').on(
      t.kind,
      t.year,
      t.letter,
      t.prefix,
    ),
  ],
);

/** documents (Belege). number aus Nummernkreis receipt, manuell uebersteuerbar. */
export const documents = pgTable('documents', {
  id: uuidPk(),
  tenantId: uuid('tenant_id').notNull(),
  number: text('number').notNull(),
  date: date('date').notNull(),
  filename: text('filename').notNull().default(''),
  path: text('path').notNull().default(''),
  info: text('info').notNull().default(''),
  ...timestamps(),
});

/** bookings. type bank|entry. Splits via parent_booking_id (self CASCADE).
 * Phase 1a: `status` draft|posted|reversed|legacy. posted/reversed/legacy
 * sind unveränderbar (Service + CHECK); posted braucht zwei verschiedene
 * Konten und Betrag ≠ 0 (bookings_posted_invariant_check). `reversal_of` /
 * `reversed_by` verketten Storno und Ursprung. `parent_booking_id` bleibt
 * bewusst veränderbar (Zuordnung, kein Wert) — siehe BookingsService.
 */
export const bookings = pgTable(
  'bookings',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    type: text('type').notNull(),
    parentBookingId: uuid('parent_booking_id').references(
      (): AnyPgColumn => bookings.id,
      { onDelete: 'cascade' },
    ),
    bookingDate: date('booking_date').notNull(),
    taxDate: date('tax_date'),
    coaId: uuid('coa_id').references(() => chartOfAccounts.id),
    counterCoaId: uuid('counter_coa_id').references(() => chartOfAccounts.id),
    taxRate: numeric('tax_rate', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull().default(0),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('EUR'),
    /** Steuerliche Einordnung (P0-06, src/common/tax.ts). */
    taxCategory: text('tax_category').notNull().default('domestic-standard'),
    /** Buchungstechnische Rolle für UStVA-Abgrenzung. */
    postingKind: text('posting_kind').notNull().default('manual'),
    // FK auf contacts (3NF-Slice, fremde Datei): bewusst ohne .references(),
    // Integrator/DB-Constraint uebernimmt; Service loescht per SET-NULL-Semantik.
    contactId: uuid('contact_id'),
    categoryId: uuid('category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    documentNumber: text('document_number').notNull().default(''),
    foreignIban: text('foreign_iban').notNull().default(''),
    notes: text('notes').notNull().default(''),
    status: text('status').notNull().default('draft'),
    reversalOf: uuid('reversal_of').references((): AnyPgColumn => bookings.id, {
      onDelete: 'set null',
    }),
    reversedBy: uuid('reversed_by').references((): AnyPgColumn => bookings.id, {
      onDelete: 'set null',
    }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    index('bookings_booking_date_idx').on(t.bookingDate),
    index('bookings_coa_id_idx').on(t.coaId),
    index('bookings_parent_booking_id_idx').on(t.parentBookingId),
  ],
);

/** booking_documents (n:m). Composite PK verhindert Doppel-Verknuepfung. */
export const bookingDocuments = pgTable(
  'booking_documents',
  {
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.bookingId, t.documentId] })],
);

/** accounting_periods. Gesperrte Monate (YYYY-MM) blockieren Buchen/Storno. */
export const accountingPeriods = pgTable(
  'accounting_periods',
  {
    tenantId: uuid('tenant_id').notNull(),
    period: text('period').notNull(),
    locked: boolean('locked').notNull().default(false),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    note: text('note').notNull().default(''),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.period] })],
);

/** audit_events. Append-only Protokoll (kein Update/Delete-Pfad im Code). */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    entity: text('entity').notNull(),
    entityId: uuid('entity_id'),
    reason: text('reason').notNull().default(''),
    before: jsonb('before'),
    after: jsonb('after'),
  },
  (t) => [index('audit_events_entity_idx').on(t.entity, t.entityId)],
);

/** Gesamtes Ledger-Schema (fuer den Integrator: Spread in databaseSchema). */
export const ledgerSchema = {
  chartOfAccounts,
  bankAccounts,
  categories,
  articles,
  numberRanges,
  documents,
  bookings,
  bookingDocuments,
  accountingPeriods,
  auditEvents,
};

export type ChartOfAccountRow = typeof chartOfAccounts.$inferSelect;
export type BankAccountRow = typeof bankAccounts.$inferSelect;
export type CategoryRow = typeof categories.$inferSelect;
export type ArticleRow = typeof articles.$inferSelect;
export type NumberRangeRow = typeof numberRanges.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type BookingRow = typeof bookings.$inferSelect;
export type BookingDocumentRow = typeof bookingDocuments.$inferSelect;
export type AccountingPeriodRow = typeof accountingPeriods.$inferSelect;
export type AuditEventRow = typeof auditEvents.$inferSelect;
