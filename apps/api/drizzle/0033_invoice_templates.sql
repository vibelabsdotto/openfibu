-- Templates are reusable work-in-progress, never invoice/booking records.
CREATE TABLE invoice_templates (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  contact_id uuid,
  buyer_snapshot jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(buyer_snapshot)='object'),
  notes text NOT NULL DEFAULT '' CHECK (length(notes)<=10000),
  items jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items)<=200),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,idempotency_key),
  FOREIGN KEY(tenant_id,contact_id) REFERENCES contacts(tenant_id,id)
);
CREATE INDEX invoice_templates_tenant_created ON invoice_templates(tenant_id,created_at,id);
ALTER TABLE invoices ADD COLUMN source_template_id uuid;
ALTER TABLE invoices ADD COLUMN template_month text;
ALTER TABLE invoices ADD COLUMN idempotency_key uuid;
ALTER TABLE invoices ADD COLUMN template_request_hash text;
ALTER TABLE invoices ADD CONSTRAINT invoice_source_template_tenant_fk FOREIGN KEY(tenant_id,source_template_id) REFERENCES invoice_templates(tenant_id,id);
ALTER TABLE invoices ADD CONSTRAINT invoice_template_request_unique UNIQUE(tenant_id,idempotency_key);
ALTER TABLE invoices ADD CONSTRAINT invoice_template_source_complete CHECK (
  (source_template_id IS NULL AND template_month IS NULL AND idempotency_key IS NULL AND template_request_hash IS NULL)
  OR (source_template_id IS NOT NULL AND template_month IS NOT NULL AND template_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND idempotency_key IS NOT NULL AND template_request_hash IS NOT NULL)
);
CREATE INDEX invoice_template_drafts ON invoices(tenant_id,source_template_id,created_at,id);

-- Request identities survive draft edits/cancellation. Otherwise a lost-response
-- retry after deletion could silently create a second invoice for the same key.
CREATE FUNCTION invoice_template_identity_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='invoice_templates' THEN
    IF TG_OP='DELETE' THEN RAISE EXCEPTION 'template_identity_locked' USING ERRCODE='23514'; END IF;
    IF (NEW.id,NEW.tenant_id,NEW.idempotency_key,NEW.request_hash) IS DISTINCT FROM
       (OLD.id,OLD.tenant_id,OLD.idempotency_key,OLD.request_hash) THEN
      RAISE EXCEPTION 'template_identity_locked' USING ERRCODE='23514';
    END IF;
  ELSE
    IF OLD.source_template_id IS NOT NULL THEN
      IF TG_OP='DELETE' THEN RAISE EXCEPTION 'template_draft_identity_locked' USING ERRCODE='23514'; END IF;
      IF (NEW.id,NEW.tenant_id,NEW.source_template_id,NEW.template_month,NEW.idempotency_key,NEW.template_request_hash) IS DISTINCT FROM
         (OLD.id,OLD.tenant_id,OLD.source_template_id,OLD.template_month,OLD.idempotency_key,OLD.template_request_hash) THEN
        RAISE EXCEPTION 'template_draft_identity_locked' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_template_identity BEFORE UPDATE OR DELETE ON invoice_templates FOR EACH ROW EXECUTE FUNCTION invoice_template_identity_guard();
CREATE TRIGGER invoice_source_template_identity BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_template_identity_guard();
