ALTER TABLE "invoice_corrections" ALTER COLUMN "finalized_xml" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_corrections" ALTER COLUMN "xml_sha256" DROP NOT NULL;