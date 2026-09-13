-- Additive editor data. Historical rows and archived bytes remain unchanged.
ALTER TABLE invoices ADD COLUMN document_settings jsonb CHECK (document_settings IS NULL OR jsonb_typeof(document_settings)='object');
ALTER TABLE invoices ADD COLUMN recipient jsonb CHECK (recipient IS NULL OR jsonb_typeof(recipient)='object');
ALTER TABLE invoice_items ADD COLUMN name text CHECK (name IS NULL OR length(name)<=300);
ALTER TABLE invoice_items ADD COLUMN discount jsonb CHECK (discount IS NULL OR jsonb_typeof(discount)='object');

CREATE FUNCTION invoice_editor_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='invoices' THEN
    IF OLD.status<>'draft' AND (NEW.document_settings,NEW.recipient) IS DISTINCT FROM (OLD.document_settings,OLD.recipient) THEN
      RAISE EXCEPTION 'invoice_editor_locked' USING ERRCODE='23514';
    END IF;
  ELSE
    -- Lock the parent as existing item guards do. No concurrent finalize/edit gap.
    PERFORM 1 FROM invoices WHERE tenant_id=OLD.tenant_id AND id=OLD.invoice_id FOR UPDATE;
    IF EXISTS(SELECT 1 FROM invoices WHERE tenant_id=OLD.tenant_id AND id=OLD.invoice_id AND status<>'draft') AND (NEW.name,NEW.discount) IS DISTINCT FROM (OLD.name,OLD.discount) THEN
      RAISE EXCEPTION 'invoice_editor_locked' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_editor_header_guard BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_editor_guard();
CREATE TRIGGER invoice_editor_item_guard BEFORE UPDATE ON invoice_items FOR EACH ROW EXECUTE FUNCTION invoice_editor_guard();
