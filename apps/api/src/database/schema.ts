import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  unique,
  uniqueIndex,
  pgTable,
  primaryKey,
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
// The versioned booking tax fields and capture constraints are declared in
// ledger.ts and installed by the empty-state migration 0050_tax_case_model.sql.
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
export * from '../db/legal-forms';
export * from '../db/stored-files';
export * from '../db/oauth';

import { filingSchema } from '../db/filings';
import { invoiceTaxSupplementSchema } from '../db/invoice-tax-supplements';
import { invoicePendingTaxSchema } from '../db/invoice-pending-tax';
import { invoiceIntegrationSchema } from '../db/invoice-integration';
import { bookingEvidenceSchema } from '../db/booking-evidence';
import { closingSchema } from '../closings/schema';
import { legalFormSchema } from '../db/legal-forms';
import { storedFileSchema } from '../db/stored-files';
import { oauthSchema } from '../db/oauth';

import {
  assetCategories,
  assetDepreciations,
  assetDisposals,
  assets,
  taxKeys,
} from '../db/assets_time';
import { bankAccounts, bookings, documents, ledgerSchema } from '../db/ledger';
import {
  companyDetails,
  contactAddresses,
  contacts,
  contactTypeLinks,
  invoiceCorrections,
  invoiceItems,
  invoiceAttachments,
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
    /** Set when the row is the connection of an OAuth app (/mcp), not a
     * token somebody can present. One live row per user and app. */
    oauthClientId: text('oauth_client_id'),
  },
  (table) => [
    uniqueIndex('api_tokens_oauth_live_unique')
      .on(table.ownerUserId, table.oauthClientId)
      .where(
        sql`${table.oauthClientId} is not null and ${table.revokedAt} is null`,
      ),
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

/** Owner-controlled tenant switches (migration 0052). A missing row means
 * registration_open=false; public signup only ever happens through an
 * explicit owner decision recorded here. */
export const tenantSettings = pgTable('tenant_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  registrationOpen: boolean('registration_open').notNull().default(false),
  /** Set once the owner finished or dismissed the guided setup. */
  onboardingCompletedAt: timestamp('onboarding_completed_at', {
    withTimezone: true,
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Bank connection metadata. Bank sessions are never persisted; logins, PINs and
// API keys only encrypted in bank_connection_credentials.
// Immutable source/history triggers and evidence FK deferral are in migration 0041.
export const bankConnections = pgTable(
  'bank_connections',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    name: text('name').notNull(),
    bankId: text('bank_id').notNull(),
    bankUrl: text('bank_url').notNull(),
    userId: text('user_id'),
    status: text('status', {
      enum: ['draft', 'connected', 'disconnected', 'error'],
    })
      .notNull()
      .default('draft'),
    bankingInfo: jsonb('banking_info').$type<Record<string, unknown>>(),
    selectedTanMethodId: integer('selected_tan_method_id'),
    selectedTanMediaName: text('selected_tan_media_name'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('bank_connections_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'bank_connections_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    index('bank_connections_tenant_created_idx').on(
      t.tenantId,
      t.createdAt,
      t.id,
    ),
    check('bank_connections_name_check', sql`btrim(${t.name})<>''`),
    check(
      'bank_connections_bank_id_check',
      sql`${t.bankId} ~ '^[0-9]{8}$' OR ${t.bankId}='vivid'`,
    ),
    check('bank_connections_bank_url_check', sql`btrim(${t.bankUrl})<>''`),
    check(
      'bank_connections_status_check',
      sql`${t.status} IN ('draft','connected','disconnected','error')`,
    ),
    check(
      'bank_connections_banking_info_check',
      sql`jsonb_typeof(${t.bankingInfo})='object'`,
    ),
  ],
);

// Stored bank access (FinTS login and PIN, Vivid API key). Only AES-256-GCM
// ciphertext; the key lives in server env (FINTS_CREDENTIALS_KEY), never here.
// Excluded from backup/Z3 like api_tokens.
export const bankConnectionCredentials = pgTable(
  'bank_connection_credentials',
  {
    connectionId: uuid('connection_id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    keyId: text('key_id').notNull(),
    sealed: text('sealed').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'bank_connection_credentials_connection_fkey',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [bankConnections.tenantId, bankConnections.id],
    }),
    check(
      'bank_connection_credentials_key_id_check',
      sql`${t.keyId} ~ '^[0-9a-f]{16}$'`,
    ),
    check(
      'bank_connection_credentials_sealed_check',
      sql`${t.sealed} LIKE 'v1.%'`,
    ),
  ],
);

export const bankAccountLinks = pgTable(
  'bank_account_links',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    connectionId: uuid('connection_id').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    accountKey: text('account_key').notNull(),
    accountIdentity: text('account_identity').notNull(),
    accountNumber: text('account_number').notNull().default(''),
    subAccount: text('sub_account').notNull().default(''),
    iban: text('iban').notNull().default(''),
    bic: text('bic').notNull().default(''),
    name: text('name').notNull().default(''),
    holder: text('holder').notNull().default(''),
    currency: text('currency').notNull().default('EUR'),
    canSync: boolean('can_sync').notNull().default(false),
    canBalance: boolean('can_balance').notNull().default(false),
    active: boolean('active').notNull().default(true),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    balanceEur: text('balance_eur'),
    balanceAsOf: timestamp('balance_as_of', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('bank_account_links_tenant_id_unique').on(t.tenantId, t.id),
    unique('bank_account_links_account_scope_unique').on(
      t.tenantId,
      t.id,
      t.bankAccountId,
      t.accountIdentity,
    ),
    foreignKey({
      name: 'bank_account_links_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'bank_account_links_connection_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [bankConnections.tenantId, bankConnections.id],
    }),
    foreignKey({
      name: 'bank_account_links_bank_account_fk',
      columns: [t.tenantId, t.bankAccountId],
      foreignColumns: [bankAccounts.tenantId, bankAccounts.id],
    }),
    index('bank_account_links_connection_idx').on(t.tenantId, t.connectionId),
    uniqueIndex('bank_account_links_active_account_unique')
      .on(t.tenantId, t.bankAccountId)
      .where(sql`${t.active}`),
    uniqueIndex('bank_account_links_active_key_unique')
      .on(t.tenantId, t.connectionId, t.accountKey)
      .where(sql`${t.active}`),
    check(
      'bank_account_links_account_key_check',
      sql`btrim(${t.accountKey})<>''`,
    ),
    check(
      'bank_account_links_account_identity_check',
      sql`btrim(${t.accountIdentity})<>''`,
    ),
    check(
      'bank_account_links_currency_check',
      sql`${t.currency} ~ '^[A-Z]{3}$'`,
    ),
  ],
);

export const bankSyncRuns = pgTable(
  'bank_sync_runs',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    connectionId: uuid('connection_id').notNull(),
    status: text('status', {
      enum: ['preview', 'committed', 'failed', 'discarded'],
    })
      .notNull()
      .default('preview'),
    version: integer('version').notNull().default(1),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    commitHash: text('commit_hash'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    committedAt: timestamp('committed_at', { withTimezone: true }),
  },
  (t) => [
    unique('bank_sync_runs_tenant_id_unique').on(t.tenantId, t.id),
    foreignKey({
      name: 'bank_sync_runs_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'bank_sync_runs_connection_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [bankConnections.tenantId, bankConnections.id],
    }),
    index('bank_sync_runs_tenant_created_idx').on(
      t.tenantId,
      t.createdAt,
      t.id,
    ),
    index('bank_sync_runs_connection_idx').on(t.tenantId, t.connectionId),
    check(
      'bank_sync_runs_status_check',
      sql`${t.status} IN ('preview','committed','failed','discarded')`,
    ),
    check('bank_sync_runs_version_check', sql`${t.version}>0`),
    check(
      'bank_sync_runs_commit_hash_check',
      sql`${t.commitHash} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      'bank_sync_runs_dates_check',
      sql`isfinite(${t.fromDate}) AND isfinite(${t.toDate}) AND ${t.fromDate}<=${t.toDate}`,
    ),
    check(
      'bank_sync_runs_commit_check',
      sql`(${t.status}='committed' AND ${t.commitHash} IS NOT NULL AND ${t.committedAt} IS NOT NULL) OR (${t.status}<>'committed' AND ${t.commitHash} IS NULL AND ${t.committedAt} IS NULL)`,
    ),
  ],
);

export const bankSources = pgTable(
  'bank_sources',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    runId: uuid('run_id').notNull(),
    documentId: uuid('document_id').notNull(),
    sourceKey: text('source_key').notNull(),
    accountLinkId: uuid('account_link_id').notNull(),
    sha256: text('sha256').notNull(),
    format: text('format', { enum: ['camt', 'mt940', 'vivid'] }).notNull(),
  },
  (t) => [
    unique('bank_sources_tenant_id_unique').on(t.tenantId, t.id),
    unique('bank_sources_run_key_unique').on(t.tenantId, t.runId, t.sourceKey),
    unique('bank_sources_scope_unique').on(
      t.tenantId,
      t.runId,
      t.accountLinkId,
      t.id,
    ),
    foreignKey({
      name: 'bank_sources_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'bank_sources_run_fk',
      columns: [t.tenantId, t.runId],
      foreignColumns: [bankSyncRuns.tenantId, bankSyncRuns.id],
    }),
    foreignKey({
      name: 'bank_sources_document_fk',
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    foreignKey({
      name: 'bank_sources_account_link_fk',
      columns: [t.tenantId, t.accountLinkId],
      foreignColumns: [bankAccountLinks.tenantId, bankAccountLinks.id],
    }),
    index('bank_sources_document_idx').on(t.tenantId, t.documentId),
    index('bank_sources_account_link_idx').on(t.tenantId, t.accountLinkId),
    check('bank_sources_source_key_check', sql`btrim(${t.sourceKey})<>''`),
    check('bank_sources_sha256_check', sql`${t.sha256} ~ '^[a-f0-9]{64}$'`),
    check(
      'bank_sources_format_check',
      sql`${t.format} IN ('camt','mt940','vivid')`,
    ),
  ],
);

export const bankTransactions = pgTable(
  'bank_transactions',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    runId: uuid('run_id').notNull(),
    accountLinkId: uuid('account_link_id').notNull(),
    bankAccountId: uuid('bank_account_id').notNull(),
    accountIdentity: text('account_identity').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceEntryKey: text('source_entry_key').notNull(),
    identityKey: text('identity_key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    bankReference: text('bank_reference'),
    bookingDate: date('booking_date').notNull(),
    valueDate: date('value_date'),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    amountDecimal: text('amount_decimal').notNull(),
    currency: text('currency').notNull(),
    counterpartyName: text('counterparty_name').notNull().default(''),
    counterpartyIban: text('counterparty_iban').notNull().default(''),
    purpose: text('purpose').notNull().default(''),
    booked: boolean('booked').notNull(),
    status: text('status', {
      enum: ['new', 'duplicate', 'review', 'unsupported', 'imported'],
    })
      .notNull()
      .default('new'),
    reviewReason: text('review_reason'),
    bookingId: uuid('booking_id'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('bank_transactions_tenant_id_unique').on(t.tenantId, t.id),
    unique('bank_transactions_source_entry_unique').on(
      t.tenantId,
      t.sourceId,
      t.sourceEntryKey,
    ),
    foreignKey({
      name: 'bank_transactions_tenant_id_fkey',
      columns: [t.tenantId],
      foreignColumns: [tenants.id],
    }),
    foreignKey({
      name: 'bank_transactions_run_fk',
      columns: [t.tenantId, t.runId],
      foreignColumns: [bankSyncRuns.tenantId, bankSyncRuns.id],
    }),
    foreignKey({
      name: 'bank_transactions_account_link_fk',
      columns: [
        t.tenantId,
        t.accountLinkId,
        t.bankAccountId,
        t.accountIdentity,
      ],
      foreignColumns: [
        bankAccountLinks.tenantId,
        bankAccountLinks.id,
        bankAccountLinks.bankAccountId,
        bankAccountLinks.accountIdentity,
      ],
    }),
    foreignKey({
      name: 'bank_transactions_bank_account_fk',
      columns: [t.tenantId, t.bankAccountId],
      foreignColumns: [bankAccounts.tenantId, bankAccounts.id],
    }),
    foreignKey({
      name: 'bank_transactions_source_fk',
      columns: [t.tenantId, t.runId, t.accountLinkId, t.sourceId],
      foreignColumns: [
        bankSources.tenantId,
        bankSources.runId,
        bankSources.accountLinkId,
        bankSources.id,
      ],
    }),
    foreignKey({
      name: 'bank_transactions_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    uniqueIndex('bank_transactions_imported_identity_unique')
      .on(t.tenantId, t.accountIdentity, t.identityKey)
      .where(sql`${t.status}='imported'`),
    uniqueIndex('bank_transactions_imported_account_identity_unique')
      .on(t.tenantId, t.bankAccountId, t.identityKey)
      .where(sql`${t.status}='imported'`),
    uniqueIndex('bank_transactions_booking_unique')
      .on(t.tenantId, t.bookingId)
      .where(sql`${t.bookingId} IS NOT NULL`),
    index('bank_transactions_run_idx').on(
      t.tenantId,
      t.runId,
      t.createdAt,
      t.id,
    ),
    index('bank_transactions_fingerprint_idx').on(
      t.tenantId,
      t.accountIdentity,
      t.fingerprint,
    ),
    check(
      'bank_transactions_account_identity_check',
      sql`btrim(${t.accountIdentity})<>''`,
    ),
    check(
      'bank_transactions_source_entry_key_check',
      sql`btrim(${t.sourceEntryKey})<>''`,
    ),
    check(
      'bank_transactions_identity_key_check',
      sql`btrim(${t.identityKey})<>''`,
    ),
    check(
      'bank_transactions_fingerprint_check',
      sql`btrim(${t.fingerprint})<>''`,
    ),
    check(
      'bank_transactions_booking_date_check',
      sql`isfinite(${t.bookingDate})`,
    ),
    check('bank_transactions_value_date_check', sql`isfinite(${t.valueDate})`),
    check(
      'bank_transactions_currency_check',
      sql`${t.currency} ~ '^[A-Z]{3}$'`,
    ),
    check(
      'bank_transactions_status_check',
      sql`${t.status} IN ('new','duplicate','review','unsupported','imported')`,
    ),
    check(
      'bank_transactions_amount_check',
      sql`CASE WHEN length(${t.amountDecimal})<=100 AND ${t.amountDecimal} ~ '^-?[0-9]+([.][0-9]+)?$' THEN round(${t.amountDecimal}::numeric*10000)=${t.amount}::numeric ELSE false END`,
    ),
    check(
      'bank_transactions_imported_check',
      sql`(${t.status}='imported' AND ${t.bookingId} IS NOT NULL AND ${t.booked} AND ${t.currency}='EUR') OR (${t.status}<>'imported' AND ${t.bookingId} IS NULL)`,
    ),
  ],
);

export const bankingSchema = {
  bankConnections,
  bankAccountLinks,
  bankSyncRuns,
  bankSources,
  bankTransactions,
};
export type BankConnectionRow = typeof bankConnections.$inferSelect;
export type BankAccountLinkRow = typeof bankAccountLinks.$inferSelect;
export type BankSyncRunRow = typeof bankSyncRuns.$inferSelect;
export type BankSourceRow = typeof bankSources.$inferSelect;
export type BankTransactionRow = typeof bankTransactions.$inferSelect;

/** Retained workflow state never adds columns to hashed business originals. */
export const workflowRemovals = pgTable(
  'workflow_removals',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    entityKind: text('entity_kind').notNull(),
    entityId: uuid('entity_id').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    actor: text('actor').notNull(),
    originalState: jsonb('original_state').notNull(),
    restoredAt: timestamp('restored_at', { withTimezone: true }),
    restoredBy: text('restored_by'),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.entityKind, t.entityId] })],
);

/** Full schema — used for the drizzle instance. */
export const databaseSchema = {
  user,
  session,
  account,
  verification,
  apiTokens,
  tenants,
  tenantSettings,
  workflowRemovals,
  ...ledgerSchema,
  ...bankingSchema,
  ...filingSchema,
  ...invoiceTaxSupplementSchema,
  ...invoicePendingTaxSchema,
  ...invoiceIntegrationSchema,
  ...bookingEvidenceSchema,
  ...closingSchema,
  ...legalFormSchema,
  ...storedFileSchema,
  ...oauthSchema,
  assetCategories,
  assets,
  assetDepreciations,
  assetDisposals,
  taxKeys,
  contacts,
  contactAddresses,
  companyDetails,
  personDetails,
  contactTypeLinks,
  personRoles,
  invoices,
  invoiceItems,
  invoiceAttachments,
  invoiceTemplates,
  invoicePayments,
  invoiceRefunds,
  reminders,
  invoiceCorrections,
};

export type ApiTokenRow = typeof apiTokens.$inferSelect;
