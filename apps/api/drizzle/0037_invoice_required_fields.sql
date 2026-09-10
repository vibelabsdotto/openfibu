-- Nullable business fields preserve incomplete historical drafts and originals.
-- Item service-period columns are exclusively supplied by migration 0036.
CREATE FUNCTION invoice_payment_terms_valid(value jsonb, reusable boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE kind text; due text;
BEGIN
  IF value IS NULL THEN RETURN true; END IF;
  IF jsonb_typeof(value) <> 'object' THEN RETURN false; END IF;
  kind := value->>'kind';
  IF value ? 'text' AND (jsonb_typeof(value->'text') <> 'string' OR length(btrim(value->>'text')) NOT BETWEEN 1 AND 2000) THEN RETURN false; END IF;
  IF kind = 'relative' THEN
    RETURN coalesce(value - ARRAY['kind','anchor','days','text'] = '{}'::jsonb
      AND value->>'anchor' = 'issue_date' AND jsonb_typeof(value->'days')='number'
      AND (value->>'days')::numeric BETWEEN 0 AND 3650
      AND (value->>'days')::numeric = trunc((value->>'days')::numeric),false);
  END IF;
  IF kind NOT IN ('fixed','custom') OR kind IS NULL OR value - ARRAY['kind','due_date','text'] <> '{}'::jsonb THEN RETURN false; END IF;
  IF kind='fixed' AND reusable THEN RETURN false; END IF;
  IF kind='custom' AND (NOT value ? 'text' OR jsonb_typeof(value->'text') <> 'string' OR length(btrim(value->>'text')) NOT BETWEEN 1 AND 2000) THEN RETURN false; END IF;
  IF reusable AND value ? 'due_date' THEN RETURN false; END IF;
  IF kind='fixed' OR value ? 'due_date' THEN
    due := value->>'due_date';
    RETURN coalesce(jsonb_typeof(value->'due_date')='string' AND due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND due >= '0001-01-01' AND to_char(due::date,'YYYY-MM-DD')=due,false);
  END IF;
  RETURN true;
EXCEPTION WHEN OTHERS THEN RETURN false;
END $$;
ALTER TABLE invoices ADD COLUMN payment_terms jsonb CHECK (invoice_payment_terms_valid(payment_terms,false));
ALTER TABLE invoices ADD COLUMN seller_contact_id uuid;
ALTER TABLE invoices ADD COLUMN draft_version integer NOT NULL DEFAULT 1 CHECK (draft_version>0);
ALTER TABLE invoices ADD CONSTRAINT invoice_required_seller_tenant_fk FOREIGN KEY(tenant_id,seller_contact_id) REFERENCES contacts(tenant_id,id);
ALTER TABLE invoice_templates ADD COLUMN payment_terms jsonb CHECK (invoice_payment_terms_valid(payment_terms,true));
ALTER TABLE invoice_items ADD COLUMN tax_exemption_reason text CHECK (tax_exemption_reason IS NULL OR length(btrim(tax_exemption_reason)) BETWEEN 1 AND 2000);

-- Direct draft creation has its own request identity; template-origin columns retain their existing meaning.
CREATE TABLE invoice_required_field_requests (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  idempotency_key uuid NOT NULL,
  operation text NOT NULL CHECK(operation IN ('draft.create','template.copy')),
  request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  invoice_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id,idempotency_key),
  FOREIGN KEY(tenant_id,invoice_id) REFERENCES invoices(tenant_id,id)
);
CREATE FUNCTION invoice_required_fields_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='invoice_required_field_requests' THEN
    RAISE EXCEPTION 'invoice_request_identity_locked' USING ERRCODE='23514';
  ELSIF TG_TABLE_NAME='invoices' THEN
    IF OLD.status <> 'draft' AND (NEW.payment_terms,NEW.seller_contact_id,NEW.draft_version) IS DISTINCT FROM (OLD.payment_terms,OLD.seller_contact_id,OLD.draft_version) THEN
      RAISE EXCEPTION 'invoice_required_fields_locked' USING ERRCODE='23514';
    END IF;
  ELSIF TG_TABLE_NAME='invoice_items' THEN
    IF EXISTS(SELECT 1 FROM invoices WHERE tenant_id=OLD.tenant_id AND id=OLD.invoice_id AND status<>'draft') AND NEW.tax_exemption_reason IS DISTINCT FROM OLD.tax_exemption_reason THEN
      RAISE EXCEPTION 'invoice_required_fields_locked' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_required_request_guard BEFORE UPDATE OR DELETE ON invoice_required_field_requests FOR EACH ROW EXECUTE FUNCTION invoice_required_fields_guard();
CREATE TRIGGER invoice_required_header_guard BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_required_fields_guard();
CREATE TRIGGER invoice_required_item_guard BEFORE UPDATE ON invoice_items FOR EACH ROW EXECUTE FUNCTION invoice_required_fields_guard();
