CREATE TABLE "closing_inputs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"data" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "closing_inputs_version_unique" UNIQUE("tenant_id","year","kind","version"),
	CONSTRAINT "closing_inputs_year_check" CHECK ("closing_inputs"."year" between 1900 and 9998),
	CONSTRAINT "closing_inputs_kind_check" CHECK (btrim("closing_inputs"."kind")<>''),
	CONSTRAINT "closing_inputs_version_check" CHECK ("closing_inputs"."version">0),
	CONSTRAINT "closing_inputs_data_check" CHECK (jsonb_typeof("closing_inputs"."data")='object')
);
--> statement-breakpoint
CREATE TABLE "closing_item_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"booking_id" uuid,
	"document_id" uuid,
	CONSTRAINT "closing_item_links_booking_unique" UNIQUE("tenant_id","item_id","booking_id"),
	CONSTRAINT "closing_item_links_document_unique" UNIQUE("tenant_id","item_id","document_id"),
	CONSTRAINT "closing_item_links_target_check" CHECK (num_nonnulls("closing_item_links"."booking_id", "closing_item_links"."document_id")=1)
);
--> statement-breakpoint
CREATE TABLE "closing_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"item_key" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "closing_items_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "closing_items_key_unique" UNIQUE("tenant_id","year","item_key"),
	CONSTRAINT "closing_items_year_check" CHECK ("closing_items"."year" between 1900 and 9998),
	CONSTRAINT "closing_items_key_check" CHECK (btrim("closing_items"."item_key")<>''),
	CONSTRAINT "closing_items_status_check" CHECK ("closing_items"."status" in ('open','done','not_applicable')),
	CONSTRAINT "closing_items_reason_check" CHECK ("closing_items"."status"<>'not_applicable' or btrim("closing_items"."reason")<>'')
);
--> statement-breakpoint
CREATE TABLE "closing_submissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"closing_id" uuid NOT NULL,
	"recipient" text NOT NULL,
	"kind" text NOT NULL,
	"submitted_on" date NOT NULL,
	"document_id" uuid NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"snapshot" jsonb NOT NULL,
	"snapshot_hash" text NOT NULL,
	"replaces_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "closing_submissions_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "closing_submissions_replaces_unique" UNIQUE("tenant_id","replaces_id"),
	CONSTRAINT "closing_submissions_text_check" CHECK (btrim("closing_submissions"."recipient")<>'' and btrim("closing_submissions"."kind")<>''),
	CONSTRAINT "closing_submissions_hash_check" CHECK ("closing_submissions"."snapshot_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "booking_spheres" (
	"tenant_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"sphere" text NOT NULL,
	"assigned_by" text NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_spheres_tenant_id_booking_id_pk" PRIMARY KEY("tenant_id","booking_id"),
	CONSTRAINT "booking_spheres_sphere_check" CHECK ("booking_spheres"."sphere" IN ('ideal','assets','purpose','business'))
);
--> statement-breakpoint
CREATE TABLE "charitable_reserves" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"kind" text NOT NULL,
	"purpose" text DEFAULT '' NOT NULL,
	"amount" bigint NOT NULL,
	"planned_until" integer,
	"release_of" uuid,
	"note" text DEFAULT '' NOT NULL,
	"basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charitable_reserves_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "charitable_reserves_kind_check" CHECK ("charitable_reserves"."kind" IN ('project','replacement','free','shareholding','assets','foundation')),
	CONSTRAINT "charitable_reserves_amount_check" CHECK ("charitable_reserves"."amount">0),
	CONSTRAINT "charitable_reserves_year_check" CHECK ("charitable_reserves"."year" BETWEEN 1900 AND 9999)
);
--> statement-breakpoint
CREATE TABLE "community_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"kind" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"positions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reserve_amount" bigint DEFAULT 0 NOT NULL,
	"allocations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"report" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resolved_on" date,
	"note" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_plans_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "community_plans_version_unique" UNIQUE("tenant_id","year","kind","version"),
	CONSTRAINT "community_plans_kind_check" CHECK ("community_plans"."kind" IN ('budget','statement')),
	CONSTRAINT "community_plans_status_check" CHECK ("community_plans"."status" IN ('draft','resolved','void')),
	CONSTRAINT "community_plans_values_check" CHECK ("community_plans"."version">0 AND "community_plans"."year" BETWEEN 1900 AND 9999 AND jsonb_typeof("community_plans"."positions")='array' AND jsonb_typeof("community_plans"."allocations")='array' AND jsonb_typeof("community_plans"."report")='object'),
	CONSTRAINT "community_plans_resolved_check" CHECK ("community_plans"."status"<>'resolved' OR "community_plans"."resolved_on" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "company_partners" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"role" text NOT NULL,
	"name" text NOT NULL,
	"contact_id" uuid,
	"natural_person" boolean DEFAULT true NOT NULL,
	"managing" boolean DEFAULT false NOT NULL,
	"member_number" text DEFAULT '' NOT NULL,
	"account_digit" integer,
	"accounts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"contribution" bigint DEFAULT 0 NOT NULL,
	"contribution_paid" bigint,
	"liability_amount" bigint,
	"share_parts" bigint,
	"share_count" integer,
	"loss_participation" boolean DEFAULT true NOT NULL,
	"unit_label" text DEFAULT '' NOT NULL,
	"unit_count" numeric(12, 4),
	"fee_amount" bigint,
	"fee_interval" text,
	"joined_on" date,
	"left_on" date,
	"extras" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_partners_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "company_partners_role_check" CHECK ("company_partners"."role" IN ('owner','general_partner','limited_partner','shareholder','member','unit_owner','silent')),
	CONSTRAINT "company_partners_name_check" CHECK (btrim("company_partners"."name")<>''),
	CONSTRAINT "company_partners_digit_check" CHECK ("company_partners"."account_digit" IS NULL OR "company_partners"."account_digit" BETWEEN 0 AND 9),
	CONSTRAINT "company_partners_amounts_check" CHECK ("company_partners"."contribution">=0 AND ("company_partners"."contribution_paid" IS NULL OR "company_partners"."contribution_paid">=0) AND ("company_partners"."liability_amount" IS NULL OR "company_partners"."liability_amount">=0) AND ("company_partners"."share_parts" IS NULL OR "company_partners"."share_parts">=0) AND ("company_partners"."share_count" IS NULL OR "company_partners"."share_count">=0) AND ("company_partners"."unit_count" IS NULL OR "company_partners"."unit_count">=0) AND ("company_partners"."fee_amount" IS NULL OR "company_partners"."fee_amount">=0)),
	CONSTRAINT "company_partners_fee_interval_check" CHECK ("company_partners"."fee_interval" IS NULL OR "company_partners"."fee_interval" IN ('monthly','quarterly','half_yearly','yearly')),
	CONSTRAINT "company_partners_dates_check" CHECK ("company_partners"."joined_on" IS NULL OR "company_partners"."left_on" IS NULL OR "company_partners"."joined_on"<="company_partners"."left_on"),
	CONSTRAINT "company_partners_json_check" CHECK (jsonb_typeof("company_partners"."accounts")='object' AND jsonb_typeof("company_partners"."extras")='object')
);
--> statement-breakpoint
CREATE TABLE "company_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"valid_from" date NOT NULL,
	"legal_form" text NOT NULL,
	"activity" text NOT NULL,
	"profit_method" text NOT NULL,
	"founded_on" date,
	"fiscal_year_start_month" integer DEFAULT 1 NOT NULL,
	"vat_status" text NOT NULL,
	"vat_method" text NOT NULL,
	"vat_period" text NOT NULL,
	"vat_extension" boolean DEFAULT false NOT NULL,
	"trade_tax_rate" numeric(6, 2),
	"municipality" text DEFAULT '' NOT NULL,
	"federal_state" text,
	"tax_office" text DEFAULT '' NOT NULL,
	"tax_advisor" boolean DEFAULT false NOT NULL,
	"charitable" boolean DEFAULT false NOT NULL,
	"charitable_notice_kind" text,
	"charitable_notice_date" date,
	"charitable_purposes" text DEFAULT '' NOT NULL,
	"corporate_tax_option" boolean DEFAULT false NOT NULL,
	"in_formation" boolean DEFAULT false NOT NULL,
	"in_liquidation" boolean DEFAULT false NOT NULL,
	"register_type" text,
	"register_court" text DEFAULT '' NOT NULL,
	"register_number" text DEFAULT '' NOT NULL,
	"registered_office" text DEFAULT '' NOT NULL,
	"management" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"supervisory_board_chair" text DEFAULT '' NOT NULL,
	"share_capital" bigint,
	"reserve_rate" numeric(7, 4),
	"reserve_minimum" bigint,
	"reserve_cap_rate" numeric(7, 4),
	"size_class" text,
	"extras" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_profiles_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "company_profiles_tenant_valid_from_unique" UNIQUE("tenant_id","valid_from"),
	CONSTRAINT "company_profiles_legal_form_check" CHECK (btrim("company_profiles"."legal_form")<>''),
	CONSTRAINT "company_profiles_activity_check" CHECK ("company_profiles"."activity" IN ('commercial','freelance','agriculture','asset_management','nonprofit','public','community')),
	CONSTRAINT "company_profiles_profit_method_check" CHECK ("company_profiles"."profit_method" IN ('euer','balance','records')),
	CONSTRAINT "company_profiles_fiscal_year_check" CHECK ("company_profiles"."fiscal_year_start_month" BETWEEN 1 AND 12),
	CONSTRAINT "company_profiles_vat_status_check" CHECK ("company_profiles"."vat_status" IN ('regular','small_business','exempt')),
	CONSTRAINT "company_profiles_vat_method_check" CHECK ("company_profiles"."vat_method" IN ('soll','ist')),
	CONSTRAINT "company_profiles_vat_period_check" CHECK ("company_profiles"."vat_period" IN ('monthly','quarterly','yearly')),
	CONSTRAINT "company_profiles_trade_tax_rate_check" CHECK ("company_profiles"."trade_tax_rate" IS NULL OR "company_profiles"."trade_tax_rate" BETWEEN 0 AND 2000),
	CONSTRAINT "company_profiles_federal_state_check" CHECK ("company_profiles"."federal_state" IS NULL OR "company_profiles"."federal_state" IN ('BW','BY','BE','BB','HB','HH','HE','MV','NI','NW','RP','SL','SN','ST','SH','TH')),
	CONSTRAINT "company_profiles_charitable_notice_check" CHECK ("company_profiles"."charitable_notice_kind" IS NULL OR "company_profiles"."charitable_notice_kind" IN ('exemption','determination')),
	CONSTRAINT "company_profiles_register_type_check" CHECK ("company_profiles"."register_type" IS NULL OR "company_profiles"."register_type" IN ('HRA','HRB','GnR','PR','GsR','VR','StiftR')),
	CONSTRAINT "company_profiles_amounts_check" CHECK (("company_profiles"."share_capital" IS NULL OR "company_profiles"."share_capital">=0) AND ("company_profiles"."reserve_minimum" IS NULL OR "company_profiles"."reserve_minimum">=0) AND ("company_profiles"."reserve_rate" IS NULL OR "company_profiles"."reserve_rate" BETWEEN 0 AND 100) AND ("company_profiles"."reserve_cap_rate" IS NULL OR "company_profiles"."reserve_cap_rate" BETWEEN 0 AND 100)),
	CONSTRAINT "company_profiles_size_class_check" CHECK ("company_profiles"."size_class" IS NULL OR "company_profiles"."size_class" IN ('micro','small','medium','large')),
	CONSTRAINT "company_profiles_json_check" CHECK (jsonb_typeof("company_profiles"."management")='array' AND jsonb_typeof("company_profiles"."extras")='object'),
	CONSTRAINT "company_profiles_dates_check" CHECK (isfinite("company_profiles"."valid_from") AND ("company_profiles"."founded_on" IS NULL OR isfinite("company_profiles"."founded_on")))
);
--> statement-breakpoint
CREATE TABLE "deadline_states" (
	"tenant_id" uuid NOT NULL,
	"deadline_key" text NOT NULL,
	"period" text NOT NULL,
	"done_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_by" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	CONSTRAINT "deadline_states_tenant_id_deadline_key_period_pk" PRIMARY KEY("tenant_id","deadline_key","period"),
	CONSTRAINT "deadline_states_key_check" CHECK (btrim("deadline_states"."deadline_key")<>'' AND btrim("deadline_states"."period")<>'')
);
--> statement-breakpoint
CREATE TABLE "donation_receipt_bookings" (
	"tenant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	CONSTRAINT "donation_receipt_bookings_tenant_id_receipt_id_booking_id_pk" PRIMARY KEY("tenant_id","receipt_id","booking_id")
);
--> statement-breakpoint
CREATE TABLE "donation_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"number" text,
	"kind" text NOT NULL,
	"collective" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"contact_id" uuid,
	"partner_id" uuid,
	"donor_name" text NOT NULL,
	"donor_address" text DEFAULT '' NOT NULL,
	"amount" bigint NOT NULL,
	"donated_on" date,
	"period_from" date,
	"period_to" date,
	"content" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"issued_on" date,
	"issued_by" text,
	"pdf_b64" text,
	"pdf_sha256" text,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	"void_reason" text DEFAULT '' NOT NULL,
	"replaces_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "donation_receipts_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "donation_receipts_number_unique" UNIQUE("tenant_id","number"),
	CONSTRAINT "donation_receipts_kind_check" CHECK ("donation_receipts"."kind" IN ('money','goods','waiver')),
	CONSTRAINT "donation_receipts_status_check" CHECK ("donation_receipts"."status" IN ('draft','issued','void')),
	CONSTRAINT "donation_receipts_issued_check" CHECK ("donation_receipts"."status"='draft' OR ("donation_receipts"."number" IS NOT NULL AND "donation_receipts"."issued_on" IS NOT NULL)),
	CONSTRAINT "donation_receipts_donor_check" CHECK (btrim("donation_receipts"."donor_name")<>''),
	CONSTRAINT "donation_receipts_amount_check" CHECK ("donation_receipts"."amount">0)
);
--> statement-breakpoint
CREATE TABLE "fee_run_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"partner_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"booking_id" uuid,
	"payment_booking_id" uuid,
	"paid_on" date,
	"note" text DEFAULT '' NOT NULL,
	CONSTRAINT "fee_run_items_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "fee_run_items_partner_unique" UNIQUE("tenant_id","run_id","partner_id"),
	CONSTRAINT "fee_run_items_amount_check" CHECK ("fee_run_items"."amount">=0)
);
--> statement-breakpoint
CREATE TABLE "fee_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"label" text NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"due_on" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"plan_id" uuid,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fee_runs_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "fee_runs_kind_check" CHECK ("fee_runs"."kind" IN ('membership','housing','share')),
	CONSTRAINT "fee_runs_status_check" CHECK ("fee_runs"."status" IN ('draft','posted','reversed')),
	CONSTRAINT "fee_runs_label_check" CHECK (btrim("fee_runs"."label")<>''),
	CONSTRAINT "fee_runs_period_check" CHECK ("fee_runs"."period_from"<="fee_runs"."period_to")
);
--> statement-breakpoint
CREATE TABLE "profit_appropriation_bookings" (
	"tenant_id" uuid NOT NULL,
	"appropriation_id" uuid NOT NULL,
	"booking_id" uuid NOT NULL,
	"partner_id" uuid,
	"purpose" text DEFAULT '' NOT NULL,
	CONSTRAINT "profit_appropriation_bookings_tenant_id_appropriation_id_booking_id_pk" PRIMARY KEY("tenant_id","appropriation_id","booking_id")
);
--> statement-breakpoint
CREATE TABLE "profit_appropriations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"fiscal_year" integer NOT NULL,
	"kind" text DEFAULT 'annual' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"result_amount" bigint NOT NULL,
	"basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"distribution" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resolved_on" date,
	"paid_on" date,
	"note" text DEFAULT '' NOT NULL,
	"reversal_of" uuid,
	"reversal_reason" text DEFAULT '' NOT NULL,
	"posted_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profit_appropriations_tenant_id_unique" UNIQUE("tenant_id","id"),
	CONSTRAINT "profit_appropriations_year_check" CHECK ("profit_appropriations"."fiscal_year" BETWEEN 1900 AND 9999),
	CONSTRAINT "profit_appropriations_kind_check" CHECK ("profit_appropriations"."kind" IN ('annual','interim','distribution','reserve')),
	CONSTRAINT "profit_appropriations_status_check" CHECK ("profit_appropriations"."status" IN ('draft','posted','reversed')),
	CONSTRAINT "profit_appropriations_json_check" CHECK (jsonb_typeof("profit_appropriations"."basis")='object' AND jsonb_typeof("profit_appropriations"."distribution") IN ('array','object'))
);
--> statement-breakpoint
ALTER TABLE "number_ranges" DROP CONSTRAINT IF EXISTS "number_ranges_values_check";--> statement-breakpoint
ALTER TABLE "closing_records" DROP CONSTRAINT IF EXISTS "closing_records_check";--> statement-breakpoint
ALTER TABLE "tenant_settings" ADD COLUMN "onboarding_completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "closing_inputs" ADD CONSTRAINT "closing_inputs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closing_item_links" ADD CONSTRAINT "closing_item_links_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."closing_items"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closing_item_links" ADD CONSTRAINT "closing_item_links_booking_fk" FOREIGN KEY ("tenant_id","booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closing_item_links" ADD CONSTRAINT "closing_item_links_document_fk" FOREIGN KEY ("tenant_id","document_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closing_items" ADD CONSTRAINT "closing_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closing_submissions" ADD CONSTRAINT "closing_submissions_closing_fk" FOREIGN KEY ("tenant_id","closing_id") REFERENCES "public"."closing_records"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closing_submissions" ADD CONSTRAINT "closing_submissions_document_fk" FOREIGN KEY ("tenant_id","closing_id","document_id") REFERENCES "public"."closing_documents"("tenant_id","closing_id","document_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "closing_submissions" ADD CONSTRAINT "closing_submissions_replaces_fk" FOREIGN KEY ("tenant_id","replaces_id") REFERENCES "public"."closing_submissions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_spheres" ADD CONSTRAINT "booking_spheres_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_spheres" ADD CONSTRAINT "booking_spheres_booking_fk" FOREIGN KEY ("tenant_id","booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charitable_reserves" ADD CONSTRAINT "charitable_reserves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charitable_reserves" ADD CONSTRAINT "charitable_reserves_release_fk" FOREIGN KEY ("tenant_id","release_of") REFERENCES "public"."charitable_reserves"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_plans" ADD CONSTRAINT "community_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_partners" ADD CONSTRAINT "company_partners_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_partners" ADD CONSTRAINT "company_partners_contact_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_profiles" ADD CONSTRAINT "company_profiles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deadline_states" ADD CONSTRAINT "deadline_states_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donation_receipt_bookings" ADD CONSTRAINT "donation_receipt_bookings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donation_receipt_bookings" ADD CONSTRAINT "donation_receipt_bookings_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."donation_receipts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donation_receipt_bookings" ADD CONSTRAINT "donation_receipt_bookings_booking_fk" FOREIGN KEY ("tenant_id","booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donation_receipts" ADD CONSTRAINT "donation_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donation_receipts" ADD CONSTRAINT "donation_receipts_contact_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donation_receipts" ADD CONSTRAINT "donation_receipts_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."company_partners"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "donation_receipts" ADD CONSTRAINT "donation_receipts_replaces_fk" FOREIGN KEY ("tenant_id","replaces_id") REFERENCES "public"."donation_receipts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_run_items" ADD CONSTRAINT "fee_run_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_run_items" ADD CONSTRAINT "fee_run_items_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."fee_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_run_items" ADD CONSTRAINT "fee_run_items_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."company_partners"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_run_items" ADD CONSTRAINT "fee_run_items_booking_fk" FOREIGN KEY ("tenant_id","booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_run_items" ADD CONSTRAINT "fee_run_items_payment_fk" FOREIGN KEY ("tenant_id","payment_booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_runs" ADD CONSTRAINT "fee_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_runs" ADD CONSTRAINT "fee_runs_plan_fk" FOREIGN KEY ("tenant_id","plan_id") REFERENCES "public"."community_plans"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_appropriation_bookings" ADD CONSTRAINT "profit_appropriation_bookings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_appropriation_bookings" ADD CONSTRAINT "profit_appropriation_bookings_parent_fk" FOREIGN KEY ("tenant_id","appropriation_id") REFERENCES "public"."profit_appropriations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_appropriation_bookings" ADD CONSTRAINT "profit_appropriation_bookings_booking_fk" FOREIGN KEY ("tenant_id","booking_id") REFERENCES "public"."bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_appropriation_bookings" ADD CONSTRAINT "profit_appropriation_bookings_partner_fk" FOREIGN KEY ("tenant_id","partner_id") REFERENCES "public"."company_partners"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_appropriations" ADD CONSTRAINT "profit_appropriations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profit_appropriations" ADD CONSTRAINT "profit_appropriations_reversal_fk" FOREIGN KEY ("tenant_id","reversal_of") REFERENCES "public"."profit_appropriations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "charitable_reserves_year_idx" ON "charitable_reserves" USING btree ("tenant_id","year");--> statement-breakpoint
CREATE INDEX "company_partners_contact_idx" ON "company_partners" USING btree ("tenant_id","contact_id");--> statement-breakpoint
CREATE INDEX "donation_receipt_bookings_booking_idx" ON "donation_receipt_bookings" USING btree ("tenant_id","booking_id");--> statement-breakpoint
CREATE INDEX "fee_run_items_booking_idx" ON "fee_run_items" USING btree ("tenant_id","booking_id");--> statement-breakpoint
CREATE INDEX "fee_run_items_payment_idx" ON "fee_run_items" USING btree ("tenant_id","payment_booking_id");--> statement-breakpoint
CREATE INDEX "profit_appropriation_bookings_booking_idx" ON "profit_appropriation_bookings" USING btree ("tenant_id","booking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "profit_appropriations_one_reversal_unique" ON "profit_appropriations" USING btree ("tenant_id","reversal_of") WHERE "profit_appropriations"."reversal_of" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "profit_appropriations_one_annual_unique" ON "profit_appropriations" USING btree ("tenant_id","fiscal_year") WHERE "profit_appropriations"."kind"='annual' AND "profit_appropriations"."status" IN ('draft','posted') AND "profit_appropriations"."reversal_of" IS NULL;--> statement-breakpoint
ALTER TABLE "number_ranges" ADD CONSTRAINT "number_ranges_values_check" CHECK ("number_ranges"."kind" IN ('invoice', 'quote', 'receipt', 'donation') AND "number_ranges"."current" >= 0 AND ("number_ranges"."year" IS NULL OR "number_ranges"."year" BETWEEN 1900 AND 9999));--> statement-breakpoint
ALTER TABLE "closing_records" ADD CONSTRAINT "closing_records_check" CHECK (("closing_records"."snapshot"->>'year')::integer is not distinct from "closing_records"."year"
  and "closing_records"."snapshot"->>'tenant_id' is not distinct from "closing_records"."tenant_id"::text
  and (("closing_records"."snapshot"->>'artifact_type' is not distinct from 'annual-close-preparation'
    and "closing_records"."snapshot"->'completed_hgb' is not distinct from 'false'::jsonb
    and "closing_records"."snapshot"->'submission_ready' is not distinct from 'false'::jsonb
    and "closing_records"."snapshot"->'taxonomy' is not distinct from 'null'::jsonb)
   or ("closing_records"."snapshot"->>'artifact_type' is not distinct from 'annual-close'
    and jsonb_typeof("closing_records"."snapshot"->'completed_hgb') is not distinct from 'boolean'
    and jsonb_typeof("closing_records"."snapshot"->'submission_ready') is not distinct from 'boolean'))
  and jsonb_typeof("closing_records"."snapshot"->'blocking_issues') is not distinct from 'array'
  and jsonb_typeof("closing_records"."snapshot"->'sources'->'bookings') is not distinct from 'array'
  and jsonb_typeof("closing_records"."snapshot"->'decisions') is not distinct from 'array');