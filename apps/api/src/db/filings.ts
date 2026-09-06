import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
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
import { bookings, documents } from './ledger';
import { tenants } from '../database/schema';

// Column/relationship model for migration 0017. Its deferred source-set and
// immutable-event triggers remain authoritative; do not regenerate that SQL.
export const filingRecords = pgTable(
  'filing_records',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    kind: text('kind').notNull(),
    period: text('period').notNull(),
    method: text('method').notNull(),
    version: integer('version').notNull(),
    replacesId: uuid('replaces_id'),
    reason: text('reason').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    snapshot: jsonb('snapshot').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
  },
  (t) => [
    unique().on(t.tenantId, t.id),
    unique().on(t.tenantId, t.kind, t.period, t.version),
    foreignKey({
      columns: [t.tenantId, t.replacesId],
      foreignColumns: [t.tenantId, t.id],
    }),
    uniqueIndex('filing_records_one_root')
      .on(t.tenantId, t.kind, t.period)
      .where(sql`${t.replacesId} is null`),
    uniqueIndex('filing_records_one_successor')
      .on(t.tenantId, t.replacesId)
      .where(sql`${t.replacesId} is not null`),
    index('filing_records_list').on(
      t.tenantId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    check('filing_records_kind_check', sql`${t.kind} = 'ustva'`),
    check(
      'filing_records_period_check',
      sql`${t.period} ~ '^2026-(0[1-9]|1[0-2]|Q[1-4])$'`,
    ),
    check('filing_records_method_check', sql`${t.method} in ('soll', 'ist')`),
    check('filing_records_version_check', sql`${t.version} > 0`),
    check(
      'filing_records_reason_check',
      sql`length(btrim(${t.reason})) between 1 and 2000`,
    ),
    check(
      'filing_records_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
    check(
      'filing_records_snapshot_check',
      sql`jsonb_typeof(${t.snapshot}) = 'object'`,
    ),
    check(
      'filing_records_snapshot_hash_check',
      sql`${t.snapshotHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'filing_records_check',
      sql`${t.id} is distinct from ${t.replacesId}`,
    ),
    check(
      'filing_records_check1',
      sql`(${t.snapshot}->>'period') is not distinct from ${t.period} and (${t.snapshot}->>'method') is not distinct from ${t.method} and (${t.snapshot}->>'snapshot_hash') is not distinct from ${t.snapshotHash} and jsonb_typeof(${t.snapshot}->'source_rows') is not distinct from 'array'`,
    ),
  ],
);

export const filingSources = pgTable(
  'filing_sources',
  {
    tenantId: uuid('tenant_id').notNull(),
    filingId: uuid('filing_id').notNull(),
    bookingId: uuid('booking_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.filingId, t.bookingId] }),
    foreignKey({
      columns: [t.tenantId, t.filingId],
      foreignColumns: [filingRecords.tenantId, filingRecords.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
  ],
);

export const filingEvents = pgTable(
  'filing_events',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    filingId: uuid('filing_id').notNull(),
    type: text('type').notNull(),
    documentId: uuid('document_id').notNull(),
    documentSha256: text('document_sha256').notNull(),
    documentBytes: bigint('document_bytes', { mode: 'number' }).notNull(),
    reference: text('reference').notNull(),
    note: text('note').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    unique().on(t.tenantId, t.id),
    foreignKey({
      columns: [t.tenantId, t.filingId],
      foreignColumns: [filingRecords.tenantId, filingRecords.id],
    }),
    foreignKey({
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    uniqueIndex('filing_events_one_submission')
      .on(t.tenantId, t.filingId)
      .where(sql`${t.type} = 'submitted'`),
    uniqueIndex('filing_events_one_terminal')
      .on(t.tenantId, t.filingId)
      .where(sql`${t.type} in ('accepted', 'rejected')`),
    index('filing_events_history').on(
      t.tenantId,
      t.filingId,
      t.createdAt,
      t.id,
    ),
    check(
      'filing_events_type_check',
      sql`${t.type} in ('submitted', 'accepted', 'rejected')`,
    ),
    check(
      'filing_events_document_sha256_check',
      sql`${t.documentSha256} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'filing_events_document_bytes_check',
      sql`${t.documentBytes} between 1 and 26214400`,
    ),
    check(
      'filing_events_reference_check',
      sql`length(btrim(${t.reference})) between 1 and 200`,
    ),
    check(
      'filing_events_note_check',
      sql`length(btrim(${t.note})) between 1 and 2000`,
    ),
    check(
      'filing_events_created_by_check',
      sql`length(btrim(${t.createdBy})) between 1 and 320`,
    ),
  ],
);

export const filingSchema = { filingRecords, filingSources, filingEvents };
