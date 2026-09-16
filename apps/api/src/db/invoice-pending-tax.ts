import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { invoices } from './sales';
import { tenants } from '../database/schema';

/** Typed mirror of 0035. Append-only and restore guards are SQL-owned. */
export const invoicePendingTaxAttempts = pgTable(
  'invoice_pending_tax_attempts',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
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
    createdBy: text('created_by').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    unique().on(t.tenantId, t.idempotencyKey),
    unique().on(t.tenantId, t.invoiceId, t.id),
    foreignKey({
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    check(
      'invoice_pending_tax_attempts_recipient_check',
      sql`length(${t.recipient}) between 3 and 254 and ${t.recipient} !~ '[[:cntrl:][:space:]]' and ${t.recipient} ~ '^[^@]+@[^@]+\\.[^@]+$'`,
    ),
    check(
      'invoice_pending_tax_attempts_created_by_check',
      sql`length(${t.createdBy}) between 3 and 320 and ${t.createdBy} ~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'`,
    ),
    check(
      'invoice_pending_tax_attempts_started_at_check',
      sql`isfinite(${t.startedAt})`,
    ),
  ],
);
export const invoicePendingTaxOutcomes = pgTable(
  'invoice_pending_tax_outcomes',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    attemptId: uuid('attempt_id').notNull(),
    status: text('status').notNull(),
    createdBy: text('created_by').notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    unique().on(t.tenantId, t.attemptId),
    foreignKey({
      columns: [t.tenantId, t.invoiceId, t.attemptId],
      foreignColumns: [
        invoicePendingTaxAttempts.tenantId,
        invoicePendingTaxAttempts.invoiceId,
        invoicePendingTaxAttempts.id,
      ],
    }),
    check(
      'invoice_pending_tax_outcomes_status_check',
      sql`${t.status} in ('provider_accepted','failed','unknown')`,
    ),
    check(
      'invoice_pending_tax_outcomes_created_by_check',
      sql`length(${t.createdBy}) between 3 and 320 and ${t.createdBy} ~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'`,
    ),
    check(
      'invoice_pending_tax_outcomes_finished_at_check',
      sql`isfinite(${t.finishedAt})`,
    ),
  ],
);
export const invoicePendingTaxSchema = {
  invoicePendingTaxAttempts,
  invoicePendingTaxOutcomes,
};
