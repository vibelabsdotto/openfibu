ALTER TABLE "bank_connections" DROP CONSTRAINT IF EXISTS "bank_connections_bank_id_check";--> statement-breakpoint
ALTER TABLE "bank_sources" DROP CONSTRAINT IF EXISTS "bank_sources_format_check";--> statement-breakpoint
ALTER TABLE "bank_connections" ADD CONSTRAINT "bank_connections_bank_id_check" CHECK ("bank_connections"."bank_id" ~ '^[0-9]{8}$' OR "bank_connections"."bank_id"='vivid');--> statement-breakpoint
ALTER TABLE "bank_sources" ADD CONSTRAINT "bank_sources_format_check" CHECK ("bank_sources"."format" IN ('camt','mt940','vivid'));