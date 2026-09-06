/**
 * Assets/Time drizzle-pg tables (CONTRACT §2: asset_categories, assets,
 * asset_depreciations, work_times, trips, tax_keys).
 *
 * Asset mappings include the real tenant-safe constraints from 0013/0018.
 * Shared asset_categories are deliberately global. Historical plan/journal
 * fields stay nullable; only an explicit reviewed plan supports posting.
 */
import type { ScheduleRow } from '../assets/depreciation';
import { bookings, chartOfAccounts, documents } from './ledger';
import { invoices } from './sales';
import {
  bigint,
  date,
  foreignKey,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const assetCategories = pgTable('asset_categories', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().default(''),
  name: text('name').notNull(),
  usefulLifeYears: numeric('useful_life_years'),
  depreciationMethod: text('depreciation_method').notNull().default('both'),
  notes: text('notes').notNull().default(''),
});

export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id').notNull(),
    inventoryNumber: text('inventory_number').notNull(),
    name: text('name').notNull(),
    categoryId: uuid('category_id'),
    acquiredAt: date('acquired_at').notNull(),
    cost: bigint('cost', { mode: 'number' }).notNull(),
    method: text('method').notNull().default('linear'),
    usefulLifeYears: numeric('useful_life_years'),
    parentId: uuid('parent_id'),
    bookingId: uuid('booking_id'),
    notes: text('notes').notNull().default(''),
    basisAmount: bigint('basis_amount', { mode: 'number' }),
    basisYear: integer('basis_year'),
    planVersion: integer('plan_version').notNull().default(1),
    disposalYear: integer('disposal_year'),
    disposalResidual: bigint('disposal_residual', { mode: 'number' }),
    decliningRatePct: numeric('declining_rate_pct'),
    fixedAssetCoaId: uuid('fixed_asset_coa_id'),
    depreciationCoaId: uuid('depreciation_coa_id'),
    planSnapshot: jsonb('plan_snapshot').$type<ScheduleRow[]>(),
  },
  (t) => [
    unique('assets_tenant_inventory_unique').on(t.tenantId, t.inventoryNumber),
    unique('assets_tenant_id_unique').on(t.tenantId, t.id),
    unique('assets_tenant_acquisition_unique').on(t.tenantId, t.bookingId),
    foreignKey({
      name: 'assets_category_fk',
      columns: [t.categoryId],
      foreignColumns: [assetCategories.id],
    }),
    foreignKey({
      name: 'assets_tenant_parent_fk',
      columns: [t.tenantId, t.parentId],
      foreignColumns: [t.tenantId, t.id],
    }),
    foreignKey({
      name: 'assets_tenant_fixed_coa_fk',
      columns: [t.tenantId, t.fixedAssetCoaId],
      foreignColumns: [chartOfAccounts.tenantId, chartOfAccounts.id],
    }),
    foreignKey({
      name: 'assets_tenant_depreciation_coa_fk',
      columns: [t.tenantId, t.depreciationCoaId],
      foreignColumns: [chartOfAccounts.tenantId, chartOfAccounts.id],
    }),
    foreignKey({
      name: 'assets_tenant_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
  ],
);

export const assetDepreciations = pgTable(
  'asset_depreciations',
  {
    assetId: uuid('asset_id').notNull(),
    tenantId: uuid('tenant_id').notNull(),
    bookingId: uuid('booking_id'),
    year: integer('year').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull().default(0),
    bookValueStart: bigint('book_value_start', { mode: 'number' })
      .notNull()
      .default(0),
    bookValueEnd: bigint('book_value_end', { mode: 'number' })
      .notNull()
      .default(0),
  },
  (t) => [
    primaryKey({ columns: [t.assetId, t.year] }),
    unique('asset_depreciations_tenant_booking_unique').on(
      t.tenantId,
      t.bookingId,
    ),
    foreignKey({
      name: 'asset_depreciations_tenant_asset_fk',
      columns: [t.tenantId, t.assetId],
      foreignColumns: [assets.tenantId, assets.id],
    }),
    foreignKey({
      name: 'asset_depreciations_tenant_booking_fk',
      columns: [t.tenantId, t.bookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
  ],
);

export const assetDisposals = pgTable(
  'asset_disposals',
  {
    id: uuid('id').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    assetId: uuid('asset_id').notNull(),
    disposedAt: date('disposed_at').notNull(),
    kind: text('kind').notNull(),
    reason: text('reason').notNull(),
    documentId: uuid('document_id').notNull(),
    documentSha256: text('document_sha256').notNull(),
    documentBytes: bigint('document_bytes', { mode: 'number' }).notNull(),
    residualCoaId: uuid('residual_coa_id').notNull(),
    saleInvoiceId: uuid('sale_invoice_id'),
    saleRevenueBookingId: uuid('sale_revenue_booking_id'),
    bookValueStart: bigint('book_value_start', { mode: 'number' }).notNull(),
    depreciationAmount: bigint('depreciation_amount', {
      mode: 'number',
    }).notNull(),
    residualBookValue: bigint('residual_book_value', {
      mode: 'number',
    }).notNull(),
    depreciationBookingId: uuid('depreciation_booking_id'),
    residualBookingId: uuid('residual_booking_id'),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique('asset_disposals_tenant_id_unique').on(t.tenantId, t.id),
    unique('asset_disposals_one_asset').on(t.tenantId, t.assetId),
    unique('asset_disposals_one_invoice').on(t.tenantId, t.saleInvoiceId),
    unique('asset_disposals_one_revenue').on(
      t.tenantId,
      t.saleRevenueBookingId,
    ),
    unique('asset_disposals_one_depreciation').on(
      t.tenantId,
      t.depreciationBookingId,
    ),
    unique('asset_disposals_one_residual').on(t.tenantId, t.residualBookingId),
    foreignKey({
      name: 'asset_disposals_tenant_asset_fk',
      columns: [t.tenantId, t.assetId],
      foreignColumns: [assets.tenantId, assets.id],
    }),
    foreignKey({
      name: 'asset_disposals_tenant_document_fk',
      columns: [t.tenantId, t.documentId],
      foreignColumns: [documents.tenantId, documents.id],
    }),
    foreignKey({
      name: 'asset_disposals_tenant_account_fk',
      columns: [t.tenantId, t.residualCoaId],
      foreignColumns: [chartOfAccounts.tenantId, chartOfAccounts.id],
    }),
    foreignKey({
      name: 'asset_disposals_tenant_invoice_fk',
      columns: [t.tenantId, t.saleInvoiceId],
      foreignColumns: [invoices.tenantId, invoices.id],
    }),
    foreignKey({
      name: 'asset_disposals_tenant_revenue_fk',
      columns: [t.tenantId, t.saleRevenueBookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      name: 'asset_disposals_tenant_depreciation_fk',
      columns: [t.tenantId, t.depreciationBookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
    foreignKey({
      name: 'asset_disposals_tenant_residual_fk',
      columns: [t.tenantId, t.residualBookingId],
      foreignColumns: [bookings.tenantId, bookings.id],
    }),
  ],
);
export type AssetDisposal = typeof assetDisposals.$inferSelect;

export const workTimes = pgTable('work_times', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  personName: text('person_name').notNull(),
  date: date('date').notNull(),
  kind: text('kind').notNull().default('work'),
  start: text('start').notNull().default(''),
  end: text('end').notNull().default(''),
  breakMinutes: integer('break_minutes').notNull().default(0),
  location: text('location').notNull().default(''),
  // Nullable customer ref (contacts slice owns contacts).
  contactId: uuid('contact_id'),
  notes: text('notes').notNull().default(''),
});

export const trips = pgTable('trips', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  driver: text('driver').notNull(),
  date: date('date').notNull(),
  startLocation: text('start_location').notNull(),
  destination: text('destination').notNull(),
  odometerStart: integer('odometer_start').notNull(),
  odometerEnd: integer('odometer_end').notNull(),
  // Nullable document ref (documents live in the ledger/documents slice).
  documentId: uuid('document_id'),
  notes: text('notes').notNull().default(''),
});

export const taxKeys = pgTable('tax_keys', {
  key: text('key').primaryKey(),
  taxRate: numeric('tax_rate'),
  taxType: text('tax_type'),
  description: text('description').notNull().default(''),
});

export type AssetCategory = typeof assetCategories.$inferSelect;
export type Asset = typeof assets.$inferSelect;
export type AssetDepreciation = typeof assetDepreciations.$inferSelect;
export type WorkTime = typeof workTimes.$inferSelect;
export type Trip = typeof trips.$inferSelect;
export type TaxKey = typeof taxKeys.$inferSelect;
