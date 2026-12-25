import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
  unique,
} from 'drizzle-orm/pg-core';
import { tenants } from '../database/schema';
import { bookings, documents } from './ledger';

/** Typed mirror of 0026. Its immutable/deferred guards remain SQL-owned. */
export const bookingEvidence = pgTable(
  'booking_evidence',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    bookingId: uuid('booking_id').notNull(),
    kind: text('kind').notNull(),
    documentId: uuid('document_id').notNull(),
    documentSha256: text('document_sha256').notNull(),
    documentBytes: integer('document_bytes').notNull(),
    /** Only files from before 0080 that `files-move` has not moved yet. */
    contentBase64: text('content_base64'),
    bookingSnapshot: jsonb('booking_snapshot').notNull(),
    reason: text('reason').notNull().default(''),
    noInputVat: boolean('no_input_vat').notNull().default(false),
    reviewedBy: text('reviewed_by').notNull(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('booking_evidence_booking_idx').on(t.tenantId, t.bookingId),
    index('booking_evidence_document_idx').on(t.tenantId, t.documentId),
    unique('booking_evidence_scope_identity').on(
      t.tenantId,
      t.bookingId,
      t.documentId,
      t.id,
    ),
    foreignKey({
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    check(
      'booking_evidence_kind_check',
      sql`${t.kind} in ('original','internal_exception','capture_review')`,
    ),
    check(
      'booking_evidence_document_sha256_check',
      sql`${t.documentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'booking_evidence_document_bytes_check',
      sql`${t.documentBytes} between 1 and 26214400`,
    ),
    check('booking_evidence_reason_check', sql`length(${t.reason})<=4000`),
    check(
      'booking_evidence_reviewed_by_check',
      sql`btrim(${t.reviewedBy})<>''`,
    ),
    check(
      'booking_evidence_check',
      sql`${t.kind}='original' or length(btrim(${t.reason})) between 10 and 4000`,
    ),
    check(
      'booking_evidence_check1',
      sql`${t.kind}<>'internal_exception' or ${t.noInputVat}`,
    ),
  ],
);

export const bookingCapturePolicies = pgTable(
  'booking_capture_policies',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    generalCaptureDays: integer('general_capture_days').notNull(),
    draftPostDays: integer('draft_post_days').notNull(),
    cashCoaIds: uuid('cash_coa_ids').array().notNull(),
    timezone: text('timezone').notNull(),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    index('booking_capture_policy_time_idx').on(t.tenantId, t.createdAt),
    check(
      'booking_capture_policies_general_capture_days_check',
      sql`${t.generalCaptureDays} between 0 and 366`,
    ),
    check(
      'booking_capture_policies_draft_post_days_check',
      sql`${t.draftPostDays} between 1 and 366`,
    ),
    check(
      'booking_capture_policies_cash_coa_ids_check',
      sql`array_position(${t.cashCoaIds},NULL) is null`,
    ),
    check(
      'booking_capture_policies_reason_check',
      sql`length(btrim(${t.reason})) between 10 and 4000`,
    ),
    check(
      'booking_capture_policies_created_by_check',
      sql`btrim(${t.createdBy})<>''`,
    ),
  ],
);

/** Typed mirror of 0030; append-only/source validation is SQL-owned. */
export const bookingCapitalClassifications = pgTable(
  'booking_capital_classifications',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    bookingId: uuid('booking_id').notNull(),
    documentId: uuid('document_id').notNull(),
    evidenceId: uuid('evidence_id').notNull(),
    previousCategory: text('previous_category').notNull(),
    effectiveCategory: text('effective_category').notNull(),
    sourceSnapshot: jsonb('source_snapshot').notNull(),
    sourceHash: text('source_hash').notNull(),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    unique('booking_capital_classifications_tenant_id_booking_id_key').on(
      t.tenantId,
      t.bookingId,
    ),
    foreignKey({
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.bookingId, t.documentId, t.evidenceId],
      foreignColumns: [
        bookingEvidence.tenantId,
        bookingEvidence.bookingId,
        bookingEvidence.documentId,
        bookingEvidence.id,
      ],
    }),
    check(
      'booking_capital_classifications_previous_category_check',
      sql`${t.previousCategory}='exempt-review'`,
    ),
    check(
      'booking_capital_classifications_effective_category_check',
      sql`${t.effectiveCategory}='non-taxable-capital'`,
    ),
    check(
      'booking_capital_classifications_source_snapshot_check',
      sql`jsonb_typeof(${t.sourceSnapshot})='object'`,
    ),
    check(
      'booking_capital_classifications_source_hash_check',
      sql`${t.sourceHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'booking_capital_classifications_reason_check',
      sql`length(btrim(${t.reason})) between 10 and 2000`,
    ),
    check(
      'booking_capital_classifications_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
  ],
);

export const bookingEvidenceSchema = {
  bookingCapitalClassifications,
  bookingEvidence,
  bookingCapturePolicies,
};
