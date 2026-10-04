import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { invoices } from './sales';
import { tenants } from '../database/schema';

/** Typed mirror of additive 0032. Immutable/restore guards remain SQL-owned. */
export const invoiceTaxSupplements = pgTable(
  'invoice_tax_supplements',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    originalNumber: text('original_number').notNull(),
    originalIssueDate: date('original_issue_date').notNull(),
    originalPdfSha256: text('original_pdf_sha256').notNull(),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    reason: text('reason').notNull(),
    numberAssignmentConfirmed: boolean('number_assignment_confirmed').notNull(),
    idempotencyKey: uuid('idempotency_key').notNull(),
    issueDate: date('issue_date').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    finalizedPdfB64: text('finalized_pdf_b64').notNull(),
    pdfSha256: text('pdf_sha256').notNull(),
    voluntary: boolean('voluntary').notNull(),
  },
  (t) => [
    unique().on(t.tenantId, t.invoiceId),
    unique().on(t.tenantId, t.idempotencyKey),
    unique().on(t.tenantId, t.invoiceId, t.id),
    foreignKey({
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    check(
      'invoice_tax_supplements_kind_check',
      sql`${t.kind} in ('tax_number','vat_id')`,
    ),
    check(
      'invoice_tax_supplements_check',
      sql`(${t.kind}='tax_number' and ${t.value} ~ '^([0-9]{2,3}/[0-9]{3}/[0-9]{4,5}|[0-9]{13})$') or (${t.kind}='vat_id' and ${t.value} ~ '^DE[0-9]{9}$')`,
    ),
    check(
      'invoice_tax_supplements_reason_check',
      sql`length(btrim(${t.reason})) between 10 and 2000`,
    ),
    check(
      'invoice_tax_supplements_number_assignment_confirmed_check',
      sql`${t.numberAssignmentConfirmed}`,
    ),
    check(
      'invoice_tax_supplements_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
    check(
      'invoice_tax_supplements_original_pdf_sha256_check',
      sql`${t.originalPdfSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_tax_supplements_pdf_sha256_check',
      sql`${t.pdfSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_tax_supplements_finalized_pdf_b64_check',
      sql`length(${t.finalizedPdfB64})>0`,
    ),
  ],
);
export const invoiceTaxSupplementAttempts = pgTable(
  'invoice_tax_supplement_attempts',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    supplementId: uuid('supplement_id').notNull(),
    idempotencyKey: uuid('idempotency_key').notNull(),
    recipient: text('recipient').notNull(),
    cc: text('cc')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    bcc: text('bcc')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    createdBy: text('created_by').notNull(),
  },
  (t) => [
    unique().on(t.tenantId, t.idempotencyKey),
    unique().on(t.tenantId, t.invoiceId, t.supplementId, t.id),
    foreignKey({
      columns: [t.tenantId, t.invoiceId, t.supplementId],
      foreignColumns: [
        invoiceTaxSupplements.tenantId,
        invoiceTaxSupplements.invoiceId,
        invoiceTaxSupplements.id,
      ],
    }),
    check(
      'invoice_tax_supplement_attempts_recipient_check',
      sql`length(${t.recipient}) between 3 and 254 and ${t.recipient} !~ '[[:cntrl:]]'`,
    ),
    check(
      'invoice_tax_supplement_attempts_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
  ],
);
export const invoiceTaxSupplementOutcomes = pgTable(
  'invoice_tax_supplement_outcomes',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    supplementId: uuid('supplement_id').notNull(),
    attemptId: uuid('attempt_id').notNull(),
    status: text('status').notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    createdBy: text('created_by').notNull(),
  },
  (t) => [
    unique().on(t.tenantId, t.attemptId),
    foreignKey({
      columns: [t.tenantId, t.invoiceId, t.supplementId, t.attemptId],
      foreignColumns: [
        invoiceTaxSupplementAttempts.tenantId,
        invoiceTaxSupplementAttempts.invoiceId,
        invoiceTaxSupplementAttempts.supplementId,
        invoiceTaxSupplementAttempts.id,
      ],
    }),
    check(
      'invoice_tax_supplement_outcomes_status_check',
      sql`${t.status} in ('smtp_accepted','failed','unknown')`,
    ),
    check(
      'invoice_tax_supplement_outcomes_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
  ],
);
/** Editable working state. Issued supplements remain in the immutable archive. */
export const invoiceTaxSupplementDrafts = pgTable(
  'invoice_tax_supplement_drafts',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    originalNumber: text('original_number').notNull(),
    originalIssueDate: date('original_issue_date').notNull(),
    originalPdfSha256: text('original_pdf_sha256').notNull(),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    reason: text('reason').notNull(),
    numberAssignmentConfirmed: boolean('number_assignment_confirmed').notNull(),
    voluntary: boolean('voluntary').notNull(),
    status: text('status').notNull().default('draft'),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    finalizedSupplementId: uuid('finalized_supplement_id'),
  },
  (t) => [
    unique('tax_supplement_drafts_invoice_unique').on(t.tenantId, t.invoiceId),
    unique('tax_supplement_drafts_identity_unique').on(
      t.tenantId,
      t.invoiceId,
      t.id,
    ),
    foreignKey({
      name: 'tax_supplement_drafts_invoice_fk',
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    foreignKey({
      name: 'tax_supplement_drafts_archive_fk',
      columns: [t.tenantId, t.invoiceId, t.finalizedSupplementId],
      foreignColumns: [
        invoiceTaxSupplements.tenantId,
        invoiceTaxSupplements.invoiceId,
        invoiceTaxSupplements.id,
      ],
    }),
    check(
      'tax_supplement_drafts_kind_check',
      sql`${t.kind} in ('tax_number','vat_id')`,
    ),
    check(
      'tax_supplement_drafts_status_check',
      sql`${t.status} in ('draft','finalized')`,
    ),
    check('tax_supplement_drafts_version_check', sql`${t.version} > 0`),
  ],
);

/** Insert-only command receipts retain the exact historical response. */
export const invoiceTaxSupplementDraftCommands = pgTable(
  'invoice_tax_supplement_draft_commands',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    draftId: uuid('draft_id').notNull(),
    idempotencyKey: uuid('idempotency_key').notNull(),
    operation: text('operation').notNull(),
    request: jsonb('request').notNull(),
    outcome: jsonb('outcome').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    unique('tax_supplement_draft_commands_key_unique').on(
      t.tenantId,
      t.idempotencyKey,
    ),
    foreignKey({
      name: 'tax_supplement_draft_commands_draft_fk',
      columns: [t.tenantId, t.invoiceId, t.draftId],
      foreignColumns: [
        invoiceTaxSupplementDrafts.tenantId,
        invoiceTaxSupplementDrafts.invoiceId,
        invoiceTaxSupplementDrafts.id,
      ],
    }),
    check(
      'tax_supplement_draft_commands_operation_check',
      sql`${t.operation} in ('create','update','finalize')`,
    ),
  ],
);

export const invoiceTaxSupplementSchema = {
  invoiceTaxSupplements,
  invoiceTaxSupplementAttempts,
  invoiceTaxSupplementOutcomes,
  invoiceTaxSupplementDrafts,
  invoiceTaxSupplementDraftCommands,
};
