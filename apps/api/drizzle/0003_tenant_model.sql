-- Phase Tenant (P0-01-Rest, P1-15): Mandanten-Modell.
-- * `tenants` + genau ein Bootstrap-Mandant (Name via DO-Block, ID per
--   gen_random_uuid; Laufzeit löst ihn über `order by created_at limit 1`).
-- * `tenant_id` auf allen Fachtabellen (NOT NULL, per-Mandant-FKs).
--   Referenzkataloge ohne PII (asset_categories, tax_keys) bleiben global.
-- * `user`: tenant_id + role (owner|member) + disabled.
-- * `api_tokens`: tenant_id (Informationsspalte, gesetzt bei Vergabe).
CREATE TABLE IF NOT EXISTS tenants (
  id uuid PRIMARY KEY NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$
DECLARE
  t uuid;
BEGIN
  INSERT INTO tenants (name) VALUES ('VibeLabs') RETURNING id INTO t;

  ALTER TABLE "user" ADD COLUMN tenant_id uuid;
  UPDATE "user" SET tenant_id = t WHERE tenant_id IS NULL;
  ALTER TABLE "user" ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE "user" ADD CONSTRAINT user_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE "user" ADD COLUMN role text NOT NULL DEFAULT 'member';
  ALTER TABLE "user" ADD COLUMN disabled boolean NOT NULL DEFAULT false;

  -- Fachtabellen (jeweils: Spalte, Backfill, NOT NULL, FK).
  ALTER TABLE chart_of_accounts ADD COLUMN tenant_id uuid;
  ALTER TABLE bank_accounts ADD COLUMN tenant_id uuid;
  ALTER TABLE categories ADD COLUMN tenant_id uuid;
  ALTER TABLE articles ADD COLUMN tenant_id uuid;
  ALTER TABLE number_ranges ADD COLUMN tenant_id uuid;
  ALTER TABLE documents ADD COLUMN tenant_id uuid;
  ALTER TABLE bookings ADD COLUMN tenant_id uuid;
  ALTER TABLE booking_documents ADD COLUMN tenant_id uuid;
  ALTER TABLE assets ADD COLUMN tenant_id uuid;
  ALTER TABLE asset_depreciations ADD COLUMN tenant_id uuid;
  ALTER TABLE work_times ADD COLUMN tenant_id uuid;
  ALTER TABLE trips ADD COLUMN tenant_id uuid;
  ALTER TABLE contacts ADD COLUMN tenant_id uuid;
  ALTER TABLE contact_addresses ADD COLUMN tenant_id uuid;
  ALTER TABLE company_details ADD COLUMN tenant_id uuid;
  ALTER TABLE person_details ADD COLUMN tenant_id uuid;
  ALTER TABLE contact_type_links ADD COLUMN tenant_id uuid;
  ALTER TABLE person_roles ADD COLUMN tenant_id uuid;
  ALTER TABLE invoices ADD COLUMN tenant_id uuid;
  ALTER TABLE invoice_items ADD COLUMN tenant_id uuid;
  ALTER TABLE invoice_payments ADD COLUMN tenant_id uuid;
  ALTER TABLE reminders ADD COLUMN tenant_id uuid;
  ALTER TABLE accounting_periods ADD COLUMN tenant_id uuid;
  ALTER TABLE audit_events ADD COLUMN tenant_id uuid;
  ALTER TABLE api_tokens ADD COLUMN tenant_id uuid;

  UPDATE chart_of_accounts SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE bank_accounts SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE categories SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE articles SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE number_ranges SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE documents SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE bookings SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE booking_documents SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE assets SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE asset_depreciations SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE work_times SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE trips SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE contacts SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE contact_addresses SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE company_details SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE person_details SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE contact_type_links SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE person_roles SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE invoices SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE invoice_items SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE invoice_payments SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE reminders SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE accounting_periods SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE audit_events SET tenant_id = t WHERE tenant_id IS NULL;
  UPDATE api_tokens SET tenant_id = t WHERE tenant_id IS NULL;

  ALTER TABLE chart_of_accounts ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE bank_accounts ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE categories ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE articles ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE number_ranges ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE documents ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE bookings ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE booking_documents ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE assets ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE asset_depreciations ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE work_times ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE trips ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE contacts ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE contact_addresses ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE company_details ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE person_details ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE contact_type_links ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE person_roles ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE invoices ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE invoice_items ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE invoice_payments ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE reminders ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE accounting_periods ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE audit_events ALTER COLUMN tenant_id SET NOT NULL;
  ALTER TABLE api_tokens ALTER COLUMN tenant_id SET NOT NULL;

  ALTER TABLE chart_of_accounts ADD CONSTRAINT chart_of_accounts_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE categories ADD CONSTRAINT categories_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE articles ADD CONSTRAINT articles_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE number_ranges ADD CONSTRAINT number_ranges_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE documents ADD CONSTRAINT documents_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE booking_documents ADD CONSTRAINT booking_documents_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE assets ADD CONSTRAINT assets_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE asset_depreciations ADD CONSTRAINT asset_depreciations_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE work_times ADD CONSTRAINT work_times_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE trips ADD CONSTRAINT trips_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE contacts ADD CONSTRAINT contacts_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE contact_addresses ADD CONSTRAINT contact_addresses_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE company_details ADD CONSTRAINT company_details_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE person_details ADD CONSTRAINT person_details_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE contact_type_links ADD CONSTRAINT contact_type_links_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE person_roles ADD CONSTRAINT person_roles_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE invoices ADD CONSTRAINT invoices_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE invoice_payments ADD CONSTRAINT invoice_payments_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE reminders ADD CONSTRAINT reminders_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE accounting_periods ADD CONSTRAINT accounting_periods_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE audit_events ADD CONSTRAINT audit_events_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
  ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_tenant_fk
    FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE RESTRICT;
END $$;
--> statement-breakpoint
CREATE INDEX bookings_tenant_idx ON bookings (tenant_id);
--> statement-breakpoint
CREATE INDEX invoices_tenant_idx ON invoices (tenant_id);
--> statement-breakpoint
CREATE INDEX contacts_tenant_idx ON contacts (tenant_id);
--> statement-breakpoint
CREATE INDEX documents_tenant_idx ON documents (tenant_id);
--> statement-breakpoint
CREATE INDEX audit_events_tenant_idx ON audit_events (tenant_id);
