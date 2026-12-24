import { sql } from 'drizzle-orm';
import {
  check,
  date,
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

/** closing_records, _sources, _documents and _events are runtime mirrors. Migration 0021 owns functions, deferred set checks,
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
    /** Place among the fiscal years ending in `year`. */
    part: integer('part').notNull().default(0),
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
    unique('closing_records_tenant_year_version_key').on(
      t.tenantId,
      t.year,
      t.part,
      t.version,
    ),
    foreignKey({
      columns: [t.tenantId, t.replacesId],
      foreignColumns: [t.tenantId, t.id],
    }),
    uniqueIndex('closing_one_root')
      .on(t.tenantId, t.year, t.part)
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
  and ((${t.snapshot}->>'artifact_type' is not distinct from 'annual-close-preparation'
    and ${t.snapshot}->'completed_hgb' is not distinct from 'false'::jsonb
    and ${t.snapshot}->'submission_ready' is not distinct from 'false'::jsonb
    and ${t.snapshot}->'taxonomy' is not distinct from 'null'::jsonb)
   or (${t.snapshot}->>'artifact_type' is not distinct from 'annual-close'
    and jsonb_typeof(${t.snapshot}->'completed_hgb') is not distinct from 'boolean'
    and jsonb_typeof(${t.snapshot}->'submission_ready') is not distinct from 'boolean'))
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
/** Work list of a fiscal year (calendar year in which it ends). */
export const closingItems = pgTable(
  'closing_items',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    year: integer('year').notNull(),
    /** Place among the fiscal years ending in `year`. */
    part: integer('part').notNull().default(0),
    itemKey: text('item_key').notNull(),
    status: text('status').notNull().default('open'),
    reason: text('reason').notNull().default(''),
    updatedBy: text('updated_by').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('closing_items_tenant_id_unique').on(t.tenantId, t.id),
    unique('closing_items_key_unique').on(
      t.tenantId,
      t.year,
      t.part,
      t.itemKey,
    ),
    check('closing_items_year_check', sql`${t.year} between 1900 and 9998`),
    check('closing_items_key_check', sql`btrim(${t.itemKey})<>''`),
    check(
      'closing_items_status_check',
      sql`${t.status} in ('open','done','not_applicable')`,
    ),
    check(
      'closing_items_reason_check',
      sql`${t.status}<>'not_applicable' or btrim(${t.reason})<>''`,
    ),
  ],
);

/** Bookings and documents a work list item refers to. */
export const closingItemLinks = pgTable(
  'closing_item_links',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    itemId: uuid('item_id').notNull(),
    bookingId: uuid('booking_id'),
    documentId: uuid('document_id'),
  },
  (t) => [
    foreignKey({
      name: 'closing_item_links_item_fk',
      columns: [t.tenantId, t.itemId],
      foreignColumns: [closingItems.tenantId, closingItems.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'closing_item_links_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'closing_item_links_document_fk',
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }).onDelete('cascade'),
    unique('closing_item_links_booking_unique').on(
      t.tenantId,
      t.itemId,
      t.bookingId,
    ),
    unique('closing_item_links_document_unique').on(
      t.tenantId,
      t.itemId,
      t.documentId,
    ),
    check(
      'closing_item_links_target_check',
      sql`num_nonnulls(${t.bookingId}, ${t.documentId})=1`,
    ),
  ],
);

/** Inputs for forms, notes and the resolution. A change is a new version. */
export const closingInputs = pgTable(
  'closing_inputs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    year: integer('year').notNull(),
    /** Place among the fiscal years ending in `year`. */
    part: integer('part').notNull().default(0),
    kind: text('kind').notNull(),
    version: integer('version').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('closing_inputs_version_unique').on(
      t.tenantId,
      t.year,
      t.part,
      t.kind,
      t.version,
    ),
    check('closing_inputs_year_check', sql`${t.year} between 1900 and 9998`),
    check('closing_inputs_kind_check', sql`btrim(${t.kind})<>''`),
    check('closing_inputs_version_check', sql`${t.version}>0`),
    check('closing_inputs_data_check', sql`jsonb_typeof(${t.data})='object'`),
  ],
);

/** What was handed in to whom, tied to the frozen closing version. The proof
 * is copied into closing_documents like the evidence of closing_events. */
export const closingSubmissions = pgTable(
  'closing_submissions',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    closingId: uuid('closing_id').notNull(),
    recipient: text('recipient').notNull(),
    kind: text('kind').notNull(),
    submittedOn: date('submitted_on').notNull(),
    documentId: uuid('document_id').notNull(),
    reference: text('reference').notNull().default(''),
    note: text('note').notNull().default(''),
    /** Exactly what was handed in: values, file names and hashes. */
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    replacesId: uuid('replaces_id'),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('closing_submissions_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'closing_submissions_closing_fk',
      columns: [t.tenantId, t.closingId],
      foreignColumns: [closingRecords.tenantId, closingRecords.id],
    }),
    foreignKey({
      name: 'closing_submissions_document_fk',
      columns: [t.tenantId, t.closingId, t.documentId],
      foreignColumns: [
        closingDocuments.tenantId,
        closingDocuments.closingId,
        closingDocuments.documentId,
      ],
    }),
    foreignKey({
      name: 'closing_submissions_replaces_fk',
      columns: [t.tenantId, t.replacesId],
      foreignColumns: [t.tenantId, t.id],
    }),
    unique('closing_submissions_replaces_unique').on(t.tenantId, t.replacesId),
    check(
      'closing_submissions_text_check',
      sql`btrim(${t.recipient})<>'' and btrim(${t.kind})<>''`,
    ),
    check(
      'closing_submissions_hash_check',
      sql`${t.snapshotHash} ~ '^[a-f0-9]{64}$'`,
    ),
  ],
);

export const closingSchema = {
  closingItems,
  closingItemLinks,
  closingInputs,
  closingSubmissions,
  closingRecords,
  closingSources,
  closingDocuments,
  closingEvents,
};
