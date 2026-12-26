/**
 * Ledger-Tabellen (CONTRACT v1 §2) — drizzle-orm pg.
 * Single source of truth fuer alle Ledger-Module (skr, bank-accounts,
 * categories, articles, number-ranges, documents, bookings).
 * Wird vom Integrator in src/database/schema.ts verdrahtet (databaseSchema);
 * diese Datei exportiert nur die Tabellen (keine DB-Connection, kein Modul).
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { auditMentions } from './audit-mentions';
import { contacts } from './sales';
import {
  bigint,
  boolean,
  date,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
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
    unique('chart_of_accounts_tenant_id_unique').on(t.tenantId, t.id),
    unique('chart_of_accounts_tenant_framework_number_unique').on(
      t.tenantId,
      t.framework,
      t.number,
    ),
  ],
);

/** bank_accounts. Kasse (name='Kasse', is_cash=true) wird von der Foundation geseedet. */
export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    holder: text('holder').notNull().default(''),
    iban: text('iban').notNull().default(''),
    bic: text('bic').notNull().default(''),
    bankName: text('bank_name').notNull().default(''),
    skrAccount: text('skr_account').notNull().default(''),
    isCash: boolean('is_cash').notNull().default(false),
  },
  (t) => [unique('bank_accounts_tenant_id_unique').on(t.tenantId, t.id)],
);

/** categories (Baum via parent_id self FK SET NULL). */
export const categories = pgTable(
  'categories',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, {
      onDelete: 'set null',
    }),
    kind: text('kind').notNull().default('business'),
  },
  (t) => [unique('categories_tenant_id_unique').on(t.tenantId, t.id)],
);

/** articles. net_price BIGINT Minor Units (SCALE=4). */
export const articles = pgTable(
  'articles',
  {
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
    /** Optional client key for retry-safe creation (unique per tenant). */
    idempotencyKey: uuid('idempotency_key'),
  },
  (t) => [
    uniqueIndex('articles_tenant_idempotency_key_unique')
      .on(t.tenantId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
  ],
);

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
    uniqueIndex('number_ranges_tenant_kind_year_letter_prefix_unique').on(
      t.tenantId,
      t.kind,
      sql`COALESCE(${t.year}, 0)`,
      t.letter,
      t.prefix,
    ),
    check(
      'number_ranges_values_check',
      sql`${t.kind} IN ('invoice', 'quote', 'receipt', 'donation') AND ${t.current} >= 0 AND (${t.year} IS NULL OR ${t.year} BETWEEN 1900 AND 9999)`,
    ),
  ],
);

/** documents (Belege). number aus Nummernkreis receipt, manuell uebersteuerbar. */
export const documents = pgTable(
  'documents',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    number: text('number'),
    date: date('date'),
    kind: text('kind').notNull().default('document'),
    filename: text('filename').notNull().default(''),
    path: text('path').notNull().default(''),
    info: text('info').notNull().default(''),
    /** Structured receipt facts (optional): issuer/recipient name, gross total
     * in minor units (SCALE=4) and ISO currency. Display and matching only. */
    counterparty: text('counterparty').notNull().default(''),
    totalAmount: bigint('total_amount', { mode: 'number' }),
    currency: text('currency'),
    ...timestamps(),
  },
  (t) => [
    unique('documents_tenant_id_unique').on(t.tenantId, t.id),
    check(
      'documents_currency_check',
      sql`${t.currency} IS NULL OR ${t.currency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      'documents_kind_check',
      sql`${t.kind} IN ('document','bank_source','invoice_attachment')`,
    ),
  ],
);

/** bookings. type bank|entry. Splits via parent_booking_id (self CASCADE).
 * `status` draft|posted|reversed. posted/reversed
 * sind unveränderbar (Service + DB-Trigger 0013); posted braucht zwei verschiedene
 * Konten und Betrag ≠ 0 (bookings_posted_invariant_check). `reversal_of` /
 * `reversed_by` verketten Storno und Ursprung. Auch `parent_booking_id` ist
 * nach Festschreibung unveränderbar. Trigger und FK-Deferral stehen in 0013.
 */
export const bookings = pgTable(
  'bookings',
  {
    id: uuidPk(),
    tenantId: uuid('tenant_id').notNull(),
    type: text('type').notNull(),
    bankAccountId: uuid('bank_account_id'),
    parentBookingId: uuid('parent_booking_id').references(
      (): AnyPgColumn => bookings.id,
      { onDelete: 'cascade' },
    ),
    bookingDate: date('booking_date').notNull(),
    taxDate: date('tax_date'),
    coaId: uuid('coa_id').references(() => chartOfAccounts.id),
    counterCoaId: uuid('counter_coa_id').references(() => chartOfAccounts.id),
    taxRate: numeric('tax_rate', { precision: 5, scale: 2 }),
    taxAmount: bigint('tax_amount', { mode: 'number' }).notNull().default(0),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    currency: text('currency').notNull().default('EUR'),
    /** Tax cases, rates and deduction are independent, versioned facts. */
    taxCategory: text('tax_category'),
    taxSubcase: text('tax_subcase'),
    taxRateStatus: text('tax_rate_status', {
      enum: ['known', 'not-applicable', 'unknown'],
    })
      .notNull()
      .default('unknown'),
    inputTaxDeduction: text('input_tax_deduction', {
      enum: [
        'deductible',
        'not-deductible',
        'to-apportion',
        'not-applicable',
        'unknown',
      ],
    })
      .notNull()
      .default('unknown'),
    inputTaxDeductionPercent: numeric('input_tax_deduction_percent', {
      precision: 7,
      scale: 4,
    }),
    inputTaxDeductionBasis: text('input_tax_deduction_basis'),
    inputTaxDeductionReason: text('input_tax_deduction_reason'),
    taxContext: jsonb('tax_context')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    taxModelVersion: text('tax_model_version').notNull(),
    taxRuleVersion: text('tax_rule_version').notNull(),
    /** Generated manual-tax pair; tenant-composite deferred FK in 0050. */
    taxSourceBookingId: uuid('tax_source_booking_id'),
    /** Buchungstechnische Rolle für UStVA-Abgrenzung. */
    postingKind: text('posting_kind').notNull().default('manual'),
    // Composite, deferred source FKs are enforced by migrations 0014/0022.
    invoiceId: uuid('invoice_id'),
    invoicePaymentId: uuid('invoice_payment_id'),
    invoiceCorrectionId: uuid('invoice_correction_id'),
    invoiceRefundId: uuid('invoice_refund_id'),
    // Tenant-composite, initially deferred FK is owned by migration 0036.
    monthlyServiceEventId: uuid('monthly_service_event_id'),
    // FK auf contacts (3NF-Slice, fremde Datei): bewusst ohne .references(),
    // Integrator/DB-Constraint uebernimmt; Service loescht per SET-NULL-Semantik.
    contactId: uuid('contact_id'),
    categoryId: uuid('category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    documentNumber: text('document_number').notNull().default(''),
    foreignIban: text('foreign_iban').notNull().default(''),
    notes: text('notes').notNull().default(''),
    /** Derivation/rationale (e.g. agent reasoning, FX calculation), kept apart from the short booking text. */
    rationale: text('rationale').notNull().default(''),
    status: text('status').notNull().default('draft'),
    /** Immutable generated draft identity; NULL on ordinary and historical rows. */
    journalDraftVersion: text('journal_draft_version', {
      enum: ['period-lock-v1'],
    }),
    journalGroupId: uuid('journal_group_id'),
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
    index('bookings_tenant_bank_account_idx').on(t.tenantId, t.bankAccountId),
    foreignKey({
      name: 'bookings_tenant_bank_account_fk',
      columns: [t.tenantId, t.bankAccountId],
      foreignColumns: [bankAccounts.tenantId, bankAccounts.id],
    }),
    index('bookings_coa_id_idx').on(t.coaId),
    index('bookings_parent_booking_id_idx').on(t.parentBookingId),
    unique('bookings_tenant_id_unique').on(t.tenantId, t.id),
    uniqueIndex('bookings_one_reversal_unique')
      .on(t.tenantId, t.reversalOf)
      .where(sql`${t.reversalOf} IS NOT NULL`),
    index('bookings_journal_group_idx').on(t.tenantId, t.journalGroupId),
    index('bookings_tenant_date_idx').on(t.tenantId, t.bookingDate, t.id),
    index('bookings_invoice_idx')
      .on(t.tenantId, t.invoiceId)
      .where(sql`${t.invoiceId} IS NOT NULL`),
    check(
      'bookings_journal_draft_check',
      sql`(${t.journalDraftVersion} IS NULL AND ${t.journalGroupId} IS NULL) OR (${t.journalDraftVersion} IS NOT NULL AND ${t.journalDraftVersion} = 'period-lock-v1' AND ${t.journalGroupId} IS NOT NULL AND ${t.type} = 'entry')`,
    ),
    check(
      'bookings_status_check',
      sql`${t.status} IN ('draft', 'posted', 'reversed')`,
    ),
    check(
      'bookings_posted_invariant_check',
      sql`${t.status} = 'draft' OR (${t.type} = 'entry' AND ${t.coaId} IS NOT NULL AND ${t.counterCoaId} IS NOT NULL AND ${t.coaId} <> ${t.counterCoaId} AND ${t.amount} <> 0)`,
    ),
    check(
      'bookings_tax_rate_state_check',
      sql`(${t.taxRateStatus} = 'known' AND ${t.taxRate} IS NOT NULL AND ${t.taxRate} BETWEEN 0 AND 100) OR (${t.taxRateStatus} IN ('not-applicable','unknown') AND ${t.taxRate} IS NULL)`,
    ),
    check(
      'bookings_input_tax_deduction_check',
      sql`${t.inputTaxDeduction} IN ('deductible','not-deductible','to-apportion','not-applicable','unknown') AND (${t.inputTaxDeductionPercent} IS NULL OR ${t.inputTaxDeductionPercent} BETWEEN 0 AND 100)`,
    ),
    check(
      'bookings_tax_identity_check',
      sql`(${t.taxCategory} IS NULL OR (${t.taxCategory} ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND ${t.taxCategory} NOT IN ('payment','exempt-review','non-taxable-capital','domestic-standard','domestic-reduced','domestic-other','domestic-zero','input-standard','input-reduced','input-other','input-rc-eu-service','input-rc-third-country-service','rc-incoming-third-country-service'))) AND (${t.taxSubcase} IS NULL OR (${t.taxCategory} IS NOT NULL AND ${t.taxSubcase} ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'))`,
    ),
    check(
      'bookings_tax_context_check',
      sql`jsonb_typeof(${t.taxContext}) = 'object'`,
    ),
    check(
      'bookings_tax_context_values_check',
      sql`booking_tax_context_valid(${t.taxContext} - 'invoice_service') AND (${t.taxContext}->'invoice_service' IS NULL OR jsonb_typeof(${t.taxContext}->'invoice_service') = 'object')`,
    ),
    check(
      'bookings_tax_deduction_context_check',
      sql`(${t.inputTaxDeductionBasis} IS NULL OR (length(btrim(${t.inputTaxDeductionBasis}))>0 AND length(${t.inputTaxDeductionBasis})<=4000)) AND (${t.inputTaxDeductionReason} IS NULL OR (length(btrim(${t.inputTaxDeductionReason}))>0 AND length(${t.inputTaxDeductionReason})<=4000)) AND (${t.inputTaxDeduction} NOT IN ('not-applicable','unknown') OR ${t.inputTaxDeductionPercent} IS NULL) AND (${t.inputTaxDeduction} <> 'not-deductible' OR ${t.inputTaxDeductionPercent} IS NULL OR ${t.inputTaxDeductionPercent}=0)`,
    ),
    check(
      'bookings_tax_version_check',
      // Form only. The API (common/tax-cases.ts) decides which rule versions
      // are valid for which tax date; no version list lives in SQL.
      sql`${t.taxModelVersion} = 'datev-v1' AND ${t.taxRuleVersion} ~ '^datev-v1-[0-9]{4}[.][0-9]+$'`,
    ),
    index('bookings_tax_source_idx').on(t.tenantId, t.taxSourceBookingId),
    uniqueIndex('bookings_tax_source_pair_unique')
      .on(t.tenantId, t.taxSourceBookingId, t.coaId, t.counterCoaId)
      .where(sql`${t.taxSourceBookingId} IS NOT NULL`),
    foreignKey({
      name: 'bookings_tenant_tax_source_fk',
      columns: [t.tenantId, t.taxSourceBookingId],
      foreignColumns: [t.tenantId, t.id],
    }),
    check(
      'bookings_tax_source_role_check',
      sql`(${t.postingKind} = 'manual-tax') = (${t.taxSourceBookingId} IS NOT NULL) AND (${t.taxSourceBookingId} IS NULL OR (${t.taxSourceBookingId} <> ${t.id} AND ${t.type} = 'entry' AND (${t.status} IN ('posted','reversed') OR (${t.status} = 'draft' AND ${t.journalDraftVersion} IS NOT NULL AND ${t.journalDraftVersion} = 'period-lock-v1' AND ${t.journalGroupId} IS NOT NULL))))`,
    ),
    foreignKey({
      name: 'bookings_tenant_coa_fk',
      columns: [t.tenantId, t.coaId],
      foreignColumns: [chartOfAccounts.tenantId, chartOfAccounts.id],
    }),
    foreignKey({
      name: 'bookings_tenant_counter_coa_fk',
      columns: [t.tenantId, t.counterCoaId],
      foreignColumns: [chartOfAccounts.tenantId, chartOfAccounts.id],
    }),
    foreignKey({
      name: 'bookings_tenant_contact_fk',
      columns: [t.tenantId, t.contactId],
      foreignColumns: [contacts.tenantId, contacts.id],
    }),
    foreignKey({
      name: 'bookings_tenant_category_fk',
      columns: [t.tenantId, t.categoryId],
      foreignColumns: [categories.tenantId, categories.id],
    }),
    foreignKey({
      name: 'bookings_tenant_parent_fk',
      columns: [t.tenantId, t.parentBookingId],
      foreignColumns: [t.tenantId, t.id],
    }),
    // Deferral and all triggers are declared in migration 0013; Drizzle's FK
    // builder cannot express DEFERRABLE INITIALLY DEFERRED.
    foreignKey({
      name: 'bookings_tenant_reversal_of_fk',
      columns: [t.tenantId, t.reversalOf],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({
      name: 'bookings_tenant_reversed_by_fk',
      columns: [t.tenantId, t.reversedBy],
      foreignColumns: [t.tenantId, t.id],
    }),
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
  (t) => [
    primaryKey({ columns: [t.bookingId, t.documentId] }),
    index('booking_documents_document_idx').on(t.tenantId, t.documentId),
    foreignKey({
      name: 'booking_documents_tenant_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      name: 'booking_documents_tenant_document_fk',
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
  ],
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

/** audit_events. Append-only, including DB UPDATE/DELETE/TRUNCATE guards in 0013. */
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
  (t) => [
    index('audit_events_entity_idx').on(t.entity, t.entityId),
    index('audit_events_record_idx').on(
      t.tenantId,
      t.entityId,
      t.occurredAt,
      t.id,
    ),
    index('audit_events_mentions_idx').using(
      'gin',
      auditMentions(sql`${t.before}`, sql`${t.after}`),
    ),
  ],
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
