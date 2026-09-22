ALTER TABLE "bookings" DROP CONSTRAINT "bookings_tax_capture_check";--> statement-breakpoint
ALTER TABLE "bookings" DROP CONSTRAINT "bookings_tax_version_check";--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_tax_version_check" CHECK ("bookings"."tax_model_version" = 'datev-v1' AND "bookings"."tax_rule_version" IN ('datev-v1-2026.1','datev-v1-2026.2'));