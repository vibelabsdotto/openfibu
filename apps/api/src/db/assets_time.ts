/**
 * Assets/Time drizzle-pg tables (CONTRACT §2: asset_categories, assets,
 * asset_depreciations, work_times, trips, tax_keys).
 *
 * Cross-slice references (category→categories, booking, contact, document)
 * are plain UUID columns WITHOUT drizzle .references(): the owning slices'
 * tables do not exist in this lane. The integrator (foundation slice) adds
 * real FK constraints in a later migration if desired — column names and
 * types are stable and match CONTRACT §2.
 */
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  bigint,
  date,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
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

export const assets = pgTable('assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull(),
  inventoryNumber: text('inventory_number').notNull().unique(),
  name: text('name').notNull(),
  // CONTRACT §2: category_id → categories (plain UUID; categories slice owns the table).
  categoryId: uuid('category_id'),
  acquiredAt: date('acquired_at').notNull(),
  cost: bigint('cost', { mode: 'number' }).notNull(),
  method: text('method').notNull().default('linear'),
  usefulLifeYears: numeric('useful_life_years'),
  parentId: uuid('parent_id').references((): AnyPgColumn => assets.id, {
    onDelete: 'set null',
  }),
  // Nullable booking ref (ledger slice owns bookings).
  bookingId: uuid('booking_id'),
  notes: text('notes').notNull().default(''),
});

export const assetDepreciations = pgTable(
  'asset_depreciations',
  {
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id, { onDelete: 'cascade' }),
    tenantId: uuid('tenant_id').notNull(),
    year: integer('year').notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull().default(0),
    bookValueStart: bigint('book_value_start', { mode: 'number' })
      .notNull()
      .default(0),
    bookValueEnd: bigint('book_value_end', { mode: 'number' })
      .notNull()
      .default(0),
  },
  (t) => [primaryKey({ columns: [t.assetId, t.year] })],
);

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
