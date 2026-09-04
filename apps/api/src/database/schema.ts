import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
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

import {
  assetCategories,
  assetDepreciations,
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
  invoiceItems,
  invoicePayments,
  invoices,
  personDetails,
  personRoles,
  reminders,
} from '../db/sales';

// Personal access tokens for CLI/agents (CONTRACT §2 `api_tokens` +
// §1 token format `va_<48 hex>`). Tenant-scoped; owner sowie Rolle stehen
// auf der zugehörigen `user`-Zeile (owner_email → user.email).
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    ownerEmail: text('owner_email').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [index('api_tokens_owner_email_idx').on(table.ownerEmail)],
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
  assetCategories,
  assets,
  assetDepreciations,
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
  invoicePayments,
  reminders,
};

export type ApiTokenRow = typeof apiTokens.$inferSelect;
