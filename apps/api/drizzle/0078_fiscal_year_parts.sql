-- Two fiscal years can end in one calendar year (short year after a change or
-- a dissolution). `part` is their place; everything stored so far is place 0.
ALTER TABLE "asset_depreciations" ADD COLUMN IF NOT EXISTS "part" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "closing_inputs" ADD COLUMN IF NOT EXISTS "part" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "closing_items" ADD COLUMN IF NOT EXISTS "part" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "closing_records" ADD COLUMN IF NOT EXISTS "part" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "profit_appropriations" ADD COLUMN IF NOT EXISTS "fiscal_year_part" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "asset_depreciations" DROP CONSTRAINT IF EXISTS "asset_depreciations_asset_id_year_pk";--> statement-breakpoint
ALTER TABLE "asset_depreciations" DROP CONSTRAINT IF EXISTS "asset_depreciations_asset_id_year_part_pk";--> statement-breakpoint
ALTER TABLE "asset_depreciations" ADD CONSTRAINT "asset_depreciations_asset_id_year_part_pk" PRIMARY KEY("asset_id","year","part");--> statement-breakpoint
ALTER TABLE "closing_inputs" DROP CONSTRAINT IF EXISTS "closing_inputs_version_unique";--> statement-breakpoint
ALTER TABLE "closing_inputs" ADD CONSTRAINT "closing_inputs_version_unique" UNIQUE("tenant_id","year","part","kind","version");--> statement-breakpoint
ALTER TABLE "closing_items" DROP CONSTRAINT IF EXISTS "closing_items_key_unique";--> statement-breakpoint
ALTER TABLE "closing_items" ADD CONSTRAINT "closing_items_key_unique" UNIQUE("tenant_id","year","part","item_key");--> statement-breakpoint
ALTER TABLE "closing_records" DROP CONSTRAINT IF EXISTS "closing_records_tenant_id_year_version_key";--> statement-breakpoint
ALTER TABLE "closing_records" DROP CONSTRAINT IF EXISTS "closing_records_tenant_id_year_version_unique";--> statement-breakpoint
ALTER TABLE "closing_records" DROP CONSTRAINT IF EXISTS "closing_records_tenant_year_version_key";--> statement-breakpoint
ALTER TABLE "closing_records" ADD CONSTRAINT "closing_records_tenant_year_version_key" UNIQUE("tenant_id","year","part","version");--> statement-breakpoint
DROP INDEX IF EXISTS "closing_one_root";--> statement-breakpoint
CREATE UNIQUE INDEX "closing_one_root" ON "closing_records" USING btree ("tenant_id","year","part") WHERE "closing_records"."replaces_id" is null;--> statement-breakpoint
DROP INDEX IF EXISTS "profit_appropriations_one_annual_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "profit_appropriations_one_annual_unique" ON "profit_appropriations" USING btree ("tenant_id","fiscal_year","fiscal_year_part") WHERE "profit_appropriations"."kind"='annual' AND "profit_appropriations"."status" IN ('draft','posted') AND "profit_appropriations"."reversal_of" IS NULL;
