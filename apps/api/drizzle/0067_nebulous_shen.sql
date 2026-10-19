ALTER TABLE "bank_sync_runs" DROP CONSTRAINT IF EXISTS "bank_sync_runs_status_check";--> statement-breakpoint
ALTER TABLE "articles" ADD COLUMN IF NOT EXISTS "idempotency_key" uuid;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "rationale" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "counterparty" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "total_amount" bigint;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "currency" text;--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN IF NOT EXISTS "idempotency_key" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "articles_tenant_idempotency_key_unique" ON "articles" USING btree ("tenant_id","idempotency_key") WHERE "articles"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "contacts_tenant_idempotency_key_unique" ON "contacts" USING btree ("tenant_id","idempotency_key") WHERE "contacts"."idempotency_key" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "bank_sync_runs" ADD CONSTRAINT "bank_sync_runs_status_check" CHECK ("bank_sync_runs"."status" IN ('preview','committed','failed','discarded'));--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_currency_check";--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_currency_check" CHECK ("documents"."currency" IS NULL OR "documents"."currency" ~ '^[A-Z]{3}$');
