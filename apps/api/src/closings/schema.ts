import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenants } from '../database/schema';
import { bookings, documents } from '../db/ledger';

/** Runtime mirrors only. Migration 0021 owns functions, deferred set checks,
 * append-only/audit triggers and the actual DDL. Never generate a replacement
 * migration from a snapshot which cannot express those PostgreSQL guards. */
export const closingRecords = pgTable(
  'closing_records',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    year: integer('year').notNull(),
    version: integer('version').notNull(),
    replacesId: uuid('replaces_id'),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    snapshot: jsonb('snapshot').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    sourceHash: text('source_hash').notNull(),
  },
  (t) => [
    unique().on(t.tenantId, t.id),
    unique().on(t.tenantId, t.year, t.version),
    foreignKey({
      columns: [t.tenantId, t.replacesId],
      foreignColumns: [t.tenantId, t.id],
    }),
    uniqueIndex('closing_one_root')
      .on(t.tenantId, t.year)
      .where(sql`${t.replacesId} is null`),
    uniqueIndex('closing_one_successor')
      .on(t.tenantId, t.replacesId)
      .where(sql`${t.replacesId} is not null`),
    check('closing_records_year_check', sql`${t.year} between 1900 and 9998`),
    check('closing_records_version_check', sql`${t.version}>0`),
    check(
      'closing_records_reason_check',
      sql`length(btrim(${t.reason})) between 1 and 2000`,
    ),
    check(
      'closing_records_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
    check(
      'closing_records_snapshot_hash_check',
      sql`${t.snapshotHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'closing_records_source_hash_check',
      sql`${t.sourceHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'closing_records_check',
      sql`(${t.snapshot}->>'year')::integer is not distinct from ${t.year}
  and ${t.snapshot}->>'tenant_id' is not distinct from ${t.tenantId}::text
  and ${t.snapshot}->>'artifact_type' is not distinct from 'annual-close-preparation'
  and ${t.snapshot}->'completed_hgb' is not distinct from 'false'::jsonb
  and ${t.snapshot}->'submission_ready' is not distinct from 'false'::jsonb
  and ${t.snapshot}->'taxonomy' is not distinct from 'null'::jsonb
  and jsonb_typeof(${t.snapshot}->'blocking_issues') is not distinct from 'array'
  and jsonb_typeof(${t.snapshot}->'sources'->'bookings') is not distinct from 'array'
  and jsonb_typeof(${t.snapshot}->'decisions') is not distinct from 'array'`,
    ),
    check(
      'closing_records_check1',
      sql`${t.snapshotHash}=encode(sha256(convert_to(closing_canonical_json(${t.snapshot}),'UTF8')),'hex')`,
    ),
  ],
);
export const closingSources = pgTable(
  'closing_sources',
  {
    tenantId: uuid('tenant_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    bookingId: uuid('booking_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.closingId, t.bookingId] }),
    foreignKey({
      columns: [t.tenantId, t.closingId],
      foreignColumns: [closingRecords.tenantId, closingRecords.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
  ],
);
export const closingDocuments = pgTable(
  'closing_documents',
  {
    tenantId: uuid('tenant_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    documentId: uuid('document_id').notNull(),
    contentBase64: text('content_base64').notNull(),
    contentSha256: text('content_sha256').notNull(),
    bytes: integer('bytes').notNull(),
    metadata: jsonb('metadata').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.closingId, t.documentId] }),
    foreignKey({
      columns: [t.tenantId, t.closingId],
      foreignColumns: [closingRecords.tenantId, closingRecords.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    check(
      'closing_documents_content_sha256_check',
      sql`${t.contentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'closing_documents_bytes_check',
      sql`${t.bytes} between 1 and 26214400`,
    ),
    check(
      'closing_documents_check',
      sql`octet_length(decode(${t.contentBase64},'base64'))=${t.bytes}`,
    ),
    check(
      'closing_documents_check1',
      sql`encode(sha256(decode(${t.contentBase64},'base64')),'hex')=${t.contentSha256}`,
    ),
  ],
);
export const closingEvents = pgTable(
  'closing_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    type: text('type').notNull(),
    documentId: uuid('document_id').notNull(),
    reference: text('reference').notNull(),
    note: text('note').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    unique().on(t.tenantId, t.id),
    unique().on(t.tenantId, t.closingId),
    foreignKey({
      columns: [t.tenantId, t.closingId],
      foreignColumns: [closingRecords.tenantId, closingRecords.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.closingId, t.documentId],
      foreignColumns: [
        closingDocuments.tenantId,
        closingDocuments.closingId,
        closingDocuments.documentId,
      ],
    }),
    check(
      'closing_events_type_check',
      sql`${t.type} in ('approved_preparation','rejected')`,
    ),
    check(
      'closing_events_reference_check',
      sql`length(btrim(${t.reference})) between 1 and 200`,
    ),
    check(
      'closing_events_note_check',
      sql`length(btrim(${t.note})) between 1 and 2000`,
    ),
    check(
      'closing_events_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
  ],
);
export const closingSchema = {
  closingRecords,
  closingSources,
  closingDocuments,
  closingEvents,
};
