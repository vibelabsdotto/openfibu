import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { account, session, user, verification } from './schema-auth';

// ---------------------------------------------------------------------------
// Foundation schema (CONTRACT §2): Better Auth tables + api_tokens owned
// here; all domain tables live in their slice files under `src/db/` and are
// re-exported below. `src/db/ledger.ts` (ledger slice) and
// `src/db/assets_time.ts` (assets/time slice) already exist on disk, so
// their defs are the single source of truth — no local duplicates.
// ---------------------------------------------------------------------------

export * from './schema-auth';
export * from '../db/ledger';
export * from '../db/assets_time';
export * from '../db/sales';
export * from '../db/filings';
export * from '../db/invoice-tax-supplements';
export * from '../db/invoice-pending-tax';
export * from '../db/invoice-integration';
export * from '../db/booking-evidence';
export * from '../closings/schema';

import { filingSchema } from '../db/filings';
import { invoiceTaxSupplementSchema } from '../db/invoice-tax-supplements';
import { invoicePendingTaxSchema } from '../db/invoice-pending-tax';
import { invoiceIntegrationSchema } from '../db/invoice-integration';
import { bookingEvidenceSchema } from '../db/booking-evidence';
import { closingSchema } from '../closings/schema';

import {
  assetCategories,
  assetDepreciations,
  assetDisposals,
  assets,
  taxKeys,
  trips,
  workTimes,
} from '../db/assets_time';
import { ledgerSchema } from '../db/ledger';
import {
  companyDetails,
  contactAddresses,
  contacts,
  contactTypeLinks,
  invoiceCorrections,
  invoiceItems,
  invoiceTemplates,
  invoicePayments,
  invoiceRefunds,
  invoices,
  personDetails,
  personRoles,
  reminders,
} from '../db/sales';

// Personal access tokens for CLI/agents (CONTRACT §2 `api_tokens` +
// §1 token format `va_<48 hex>`). Owner identity is the composite
// (tenant_id, owner_user_id) FK. owner_email is only a display snapshot.
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    ownerEmail: text('owner_email').notNull(),
    // NULL is retained only for irrevocably revoked legacy orphan records.
    ownerUserId: text('owner_user_id'),
    scopes: text('scopes').array().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [
    index('api_tokens_owner_email_idx').on(table.ownerEmail),
    index('api_tokens_owner_tenant_idx').on(table.tenantId, table.ownerUserId),
    foreignKey({
      name: 'api_tokens_owner_tenant_fk',
      columns: [table.tenantId, table.ownerUserId],
      foreignColumns: [user.tenantId, user.id],
    }).onDelete('cascade'),
    check(
      'api_tokens_bound_or_revoked',
      sql`${table.ownerUserId} is not null or ${table.revokedAt} is not null`,
    ),
    check(
      'api_tokens_scopes_valid',
      sql`cardinality(${table.scopes}) between 1 and 3 and ${table.scopes} <@ ARRAY['read','write','admin']::text[] and array_position(${table.scopes}, NULL) is null`,
    ),
    check('api_tokens_expiry_finite', sql`isfinite(${table.expiresAt})`),
  ],
);

/** Mandanten (P0-01-Rest). Operativ ein Mandant; Modell trägt mehrere. */
export const tenants = pgTable('tenants', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Full schema — used for the drizzle instance. */
export const databaseSchema = {
  user,
  session,
  account,
  verification,
  apiTokens,
  tenants,
  ...ledgerSchema,
  ...filingSchema,
  ...invoiceTaxSupplementSchema,
  ...invoicePendingTaxSchema,
  ...invoiceIntegrationSchema,
  ...bookingEvidenceSchema,
  ...closingSchema,
  assetCategories,
  assets,
  assetDepreciations,
  assetDisposals,
  workTimes,
  trips,
  taxKeys,
  contacts,
  contactAddresses,
  companyDetails,
  personDetails,
  contactTypeLinks,
  personRoles,
  invoices,
  invoiceItems,
  invoiceTemplates,
  invoicePayments,
  invoiceRefunds,
  reminders,
  invoiceCorrections,
};

export type ApiTokenRow = typeof apiTokens.$inferSelect;
