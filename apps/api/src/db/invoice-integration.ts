import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenants } from '../database/schema';
import { bookings, documents } from './ledger';
import { invoices, invoicePayments } from './sales';

/** Typed mirrors of 0036/0037. Transition and immutable guards are SQL-owned. */
const evidenceColumns = () => ({
  documentId: uuid('document_id').notNull(),
  documentSha256: text('document_sha256').notNull(),
  contentBase64: text('content_base64').notNull(),
  reason: text('reason').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`),
});
export const invoiceServiceContracts = pgTable(
  'invoice_service_contracts',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    idempotencyKey: uuid('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    initialState: jsonb('initial_state').notNull(),
    accountIds: jsonb('account_ids').notNull(),
    ...evidenceColumns(),
  },
  (t) => [
    unique().on(t.tenantId, t.id),
    unique().on(t.tenantId, t.invoiceId),
    unique().on(t.tenantId, t.idempotencyKey),
    foreignKey({
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    check(
      'invoice_service_contracts_request_hash_check',
      sql`${t.requestHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_service_contracts_initial_state_check',
      sql`jsonb_typeof(${t.initialState})='object'`,
    ),
    check(
      'invoice_service_contracts_account_ids_check',
      sql`jsonb_typeof(${t.accountIds})='object'`,
    ),
    check(
      'invoice_service_contracts_reason_check',
      sql`length(btrim(${t.reason})) BETWEEN 10 AND 4000`,
    ),
    check(
      'invoice_service_contracts_document_sha256_check',
      sql`${t.documentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_service_contracts_check',
      sql`${t.documentSha256}=encode(sha256(decode(${t.contentBase64},'base64')),'hex')`,
    ),
  ],
);
export const invoiceServiceEvents = pgTable(
  'invoice_service_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    invoiceId: uuid('invoice_id').notNull(),
    version: integer('version').notNull(),
    previousEventId: uuid('previous_event_id'),
    idempotencyKey: uuid('idempotency_key').notNull(),
    requestHash: text('request_hash').notNull(),
    command: jsonb('command').notNull(),
    state: jsonb('state').notNull(),
    pairs: jsonb('pairs').notNull(),
    taxFacts: jsonb('tax_facts').notNull(),
    postings: jsonb('postings').notNull(),
    sourceBankId: uuid('source_bank_id'),
    invoicePaymentId: uuid('invoice_payment_id'),
    ...evidenceColumns(),
  },
  (t) => [
    unique().on(t.tenantId, t.id),
    unique().on(t.tenantId, t.invoiceId, t.version),
    unique().on(t.tenantId, t.idempotencyKey),
    unique().on(t.tenantId, t.sourceBankId),
    unique().on(t.tenantId, t.invoicePaymentId),
    foreignKey({
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [
        invoiceServiceContracts.tenantId,
        invoiceServiceContracts.invoiceId,
      ],
    }),
    foreignKey({
      columns: [t.tenantId, t.previousEventId],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.sourceBankId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.invoicePaymentId],
      foreignColumns: [invoicePayments.tenantId, invoicePayments.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    check('invoice_service_events_version_check', sql`${t.version}>0`),
    check(
      'invoice_service_events_request_hash_check',
      sql`${t.requestHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_service_events_command_check',
      sql`jsonb_typeof(${t.command})='object' AND ${t.command}->>'type' IN ('receipt','complete','cancel','refund')`,
    ),
    check(
      'invoice_service_events_state_check',
      sql`jsonb_typeof(${t.state})='object'`,
    ),
    check(
      'invoice_service_events_pairs_check',
      sql`jsonb_typeof(${t.pairs})='array'`,
    ),
    check(
      'invoice_service_events_tax_facts_check',
      sql`jsonb_typeof(${t.taxFacts})='array'`,
    ),
    check(
      'invoice_service_events_postings_check',
      sql`jsonb_typeof(${t.postings})='array'`,
    ),
    check(
      'invoice_service_events_reason_check',
      sql`length(btrim(${t.reason})) BETWEEN 10 AND 4000`,
    ),
    check(
      'invoice_service_events_document_sha256_check',
      sql`${t.documentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_service_events_check',
      sql`(${t.command}->>'type'='receipt')=(${t.invoicePaymentId} IS NOT NULL)`,
    ),
    check(
      'invoice_service_events_check1',
      sql`(${t.command}->>'type' IN ('receipt','refund'))=(${t.sourceBankId} IS NOT NULL)`,
    ),
    check(
      'invoice_service_events_check2',
      sql`${t.documentSha256}=encode(sha256(decode(${t.contentBase64},'base64')),'hex')`,
    ),
    check(
      'invoice_service_events_check3',
      sql`jsonb_array_length(${t.pairs})=jsonb_array_length(${t.postings})`,
    ),
  ],
);
export const invoiceRequiredFieldRequests = pgTable(
  'invoice_required_field_requests',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    idempotencyKey: uuid('idempotency_key').notNull(),
    operation: text('operation').notNull(),
    requestHash: text('request_hash').notNull(),
    /** Live result; null once the draft was deleted (deleted_invoice_id). */
    invoiceId: uuid('invoice_id'),
    /** Result of a deleted draft. The key stays used: replay → 409. */
    deletedInvoiceId: uuid('deleted_invoice_id'),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.tenantId, t.idempotencyKey),
    foreignKey({
      columns: [t.tenantId, t.invoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    check(
      'invoice_required_field_requests_operation_check',
      sql`${t.operation} IN ('draft.create','template.copy')`,
    ),
    check(
      'invoice_required_field_requests_request_hash_check',
      sql`${t.requestHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'invoice_required_field_requests_result_check',
      sql`(${t.invoiceId} IS NULL) <> (${t.deletedInvoiceId} IS NULL) AND (${t.deletedInvoiceId} IS NULL) = (${t.deletedAt} IS NULL)`,
    ),
  ],
);
export const invoiceIntegrationSchema = {
  invoiceServiceContracts,
  invoiceServiceEvents,
  invoiceRequiredFieldRequests,
};
