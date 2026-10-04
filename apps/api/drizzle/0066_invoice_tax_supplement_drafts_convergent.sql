-- Additive, convergent DDL for the draft schema introduced by immutable 0065.
-- drizzle-kit cannot express IF NOT EXISTS for tables or catalog-guarded FKs.
-- Existing tables must have the canonical 0065 shape. This does not adopt a
-- database with missing migration history or rewrite an applied ledger entry.
CREATE TABLE IF NOT EXISTS "public"."invoice_tax_supplement_draft_commands" (
  "id" uuid PRIMARY KEY NOT NULL,
  "tenant_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL,
  "draft_id" uuid NOT NULL,
  "idempotency_key" uuid NOT NULL,
  "operation" text NOT NULL,
  "request" jsonb NOT NULL,
  "outcome" jsonb NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "tax_supplement_draft_commands_key_unique" UNIQUE("tenant_id","idempotency_key"),
  CONSTRAINT "tax_supplement_draft_commands_operation_check" CHECK ("operation" in ('create','update','finalize'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "public"."invoice_tax_supplement_drafts" (
  "id" uuid PRIMARY KEY NOT NULL,
  "tenant_id" uuid NOT NULL,
  "invoice_id" uuid NOT NULL,
  "original_number" text NOT NULL,
  "original_issue_date" date NOT NULL,
  "original_pdf_sha256" text NOT NULL,
  "kind" text NOT NULL,
  "value" text NOT NULL,
  "reason" text NOT NULL,
  "number_assignment_confirmed" boolean NOT NULL,
  "voluntary" boolean NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "finalized_supplement_id" uuid,
  CONSTRAINT "tax_supplement_drafts_invoice_unique" UNIQUE("tenant_id","invoice_id"),
  CONSTRAINT "tax_supplement_drafts_identity_unique" UNIQUE("tenant_id","invoice_id","id"),
  CONSTRAINT "tax_supplement_drafts_kind_check" CHECK ("kind" in ('tax_number','vat_id')),
  CONSTRAINT "tax_supplement_drafts_status_check" CHECK ("status" in ('draft','finalized')),
  CONSTRAINT "tax_supplement_drafts_version_check" CHECK ("version" > 0)
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.invoice_tax_supplement_draft_commands'::regclass AND conname = 'invoice_tax_supplement_draft_commands_tenant_id_tenants_id_fk') THEN
    ALTER TABLE "public"."invoice_tax_supplement_draft_commands" ADD CONSTRAINT "invoice_tax_supplement_draft_commands_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.invoice_tax_supplement_draft_commands'::regclass AND conname = 'tax_supplement_draft_commands_draft_fk') THEN
    ALTER TABLE "public"."invoice_tax_supplement_draft_commands" ADD CONSTRAINT "tax_supplement_draft_commands_draft_fk" FOREIGN KEY ("tenant_id","invoice_id","draft_id") REFERENCES "public"."invoice_tax_supplement_drafts"("tenant_id","invoice_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.invoice_tax_supplement_drafts'::regclass AND conname = 'invoice_tax_supplement_drafts_tenant_id_tenants_id_fk') THEN
    ALTER TABLE "public"."invoice_tax_supplement_drafts" ADD CONSTRAINT "invoice_tax_supplement_drafts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.invoice_tax_supplement_drafts'::regclass AND conname = 'tax_supplement_drafts_invoice_fk') THEN
    ALTER TABLE "public"."invoice_tax_supplement_drafts" ADD CONSTRAINT "tax_supplement_drafts_invoice_fk" FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "public"."invoices"("tenant_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.invoice_tax_supplement_drafts'::regclass AND conname = 'tax_supplement_drafts_archive_fk') THEN
    ALTER TABLE "public"."invoice_tax_supplement_drafts" ADD CONSTRAINT "tax_supplement_drafts_archive_fk" FOREIGN KEY ("tenant_id","invoice_id","finalized_supplement_id") REFERENCES "public"."invoice_tax_supplements"("tenant_id","invoice_id","id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;