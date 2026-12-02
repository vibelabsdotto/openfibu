CREATE TABLE "bank_connection_credentials" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"key_id" text NOT NULL,
	"sealed" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_connection_credentials_key_id_check" CHECK ("bank_connection_credentials"."key_id" ~ '^[0-9a-f]{16}$'),
	CONSTRAINT "bank_connection_credentials_sealed_check" CHECK ("bank_connection_credentials"."sealed" LIKE 'v1.%')
);
--> statement-breakpoint
ALTER TABLE "bank_connection_credentials" ADD CONSTRAINT "bank_connection_credentials_connection_fkey" FOREIGN KEY ("tenant_id","connection_id") REFERENCES "public"."bank_connections"("tenant_id","id") ON DELETE no action ON UPDATE no action;