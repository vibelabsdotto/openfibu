import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { tenants } from '../database/schema';

/**
 * Files OpenFibu made itself: issued invoices, corrections, tax supplements,
 * donation receipts and what was handed in with a closing. The bytes are in the
 * document storage. A row names its file by SHA-256 (`pdf_sha256`,
 * `xml_sha256`), so rows inside frozen snapshots and hashes keep their shape.
 * Uploaded files keep their place in `documents`.
 */
export const storedFiles = pgTable(
  'stored_files',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    sha256: text('sha256').notNull(),
    bytes: bigint('bytes', { mode: 'number' }).notNull(),
    mediaType: text('media_type').notNull(),
    path: text('path').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.sha256] }),
    unique('stored_files_path_unique').on(t.path),
    check('stored_files_sha256_check', sql`${t.sha256} ~ '^[a-f0-9]{64}$'`),
    check('stored_files_bytes_check', sql`${t.bytes} > 0`),
    check('stored_files_path_check', sql`${t.path} <> ''`),
  ],
);

export const storedFileSchema = { storedFiles };
