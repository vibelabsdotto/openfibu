-- Reuse archived document originals, with ordered tenant-bound invoice links.
-- No historical invoice or original is rewritten.
CREATE TABLE invoice_attachments (
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL,
  document_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 20),
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  document_path text NOT NULL CHECK (document_path<>''),
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[a-f0-9]{64}$'),
  document_bytes integer NOT NULL CHECK (document_bytes BETWEEN 1 AND 20971520),
  media_type text NOT NULL CHECK (media_type IN ('application/pdf','text/xml','application/zip','image/jpeg','image/png','text/plain')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,invoice_id,document_id),
  UNIQUE (tenant_id,invoice_id,position),
  FOREIGN KEY (tenant_id,invoice_id) REFERENCES invoices(tenant_id,id),
  FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id)
);
CREATE INDEX invoice_attachments_document_idx ON invoice_attachments(tenant_id,document_id);

CREATE FUNCTION invoice_attachment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i invoices%ROWTYPE; d documents%ROWTYPE; t uuid; iid uuid;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.tenant_id,NEW.invoice_id,NEW.document_id) IS DISTINCT FROM (OLD.tenant_id,OLD.invoice_id,OLD.document_id) THEN
    RAISE EXCEPTION 'invoice_attachment_identity_locked' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN t:=OLD.tenant_id; iid:=OLD.invoice_id;
  ELSE t:=NEW.tenant_id; iid:=NEW.invoice_id; END IF;
  -- Same parent lock as draft updates/finalization closes the edit/freeze race.
  SELECT * INTO i FROM invoices WHERE tenant_id=t AND id=iid FOR UPDATE;
  IF NOT FOUND OR i.document_type<>'invoice' THEN
    RAISE EXCEPTION 'invoice_attachment_invoice_invalid' USING ERRCODE='23514';
  END IF;
  -- Restore only admits INSERT of the exported immutable relation.
  IF i.status<>'draft' AND NOT (TG_OP='INSERT' AND journal_restore_allowed()) THEN
    RAISE EXCEPTION 'invoice_attachments_locked' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  SELECT * INTO d FROM documents WHERE tenant_id=t AND id=NEW.document_id FOR SHARE;
  IF NOT FOUND OR d.path IS DISTINCT FROM NEW.document_path OR d.content_sha256 IS DISTINCT FROM NEW.document_sha256 OR d.bytes IS DISTINCT FROM NEW.document_bytes
    OR d.quarantined OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'
    OR d.extracted_json->'scan'->>'source_sha256' IS DISTINCT FROM NEW.document_sha256 THEN
    RAISE EXCEPTION 'invoice_attachment_original_invalid' USING ERRCODE='23514';
  END IF;
  IF NEW.document_bytes + (SELECT coalesce(sum(document_bytes),0) FROM invoice_attachments WHERE tenant_id=t AND invoice_id=iid AND document_id<>NEW.document_id)>20971520 THEN
    RAISE EXCEPTION 'invoice_attachments_too_large' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_attachments_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_attachments FOR EACH ROW EXECUTE FUNCTION invoice_attachment_guard();
CREATE TRIGGER invoice_attachments_no_truncate BEFORE TRUNCATE ON invoice_attachments FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation();

CREATE FUNCTION invoice_attachment_document_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM invoice_attachments WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) THEN
    IF TG_OP='DELETE' THEN
      RAISE EXCEPTION 'invoice_attachment_original_locked' USING ERRCODE='23514';
    END IF;
    IF (NEW.tenant_id,NEW.id,NEW.path,NEW.content_sha256,NEW.bytes) IS DISTINCT FROM (OLD.tenant_id,OLD.id,OLD.path,OLD.content_sha256,OLD.bytes) THEN
      RAISE EXCEPTION 'invoice_attachment_original_locked' USING ERRCODE='23514';
    END IF;
  END IF;
  -- Scan changes remain possible. A later quarantine blocks download/send,
  -- never silently replaces a finalized attachment or bypasses a failed scan.
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER documents_invoice_attachment_guard BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION invoice_attachment_document_guard();

CREATE FUNCTION invoice_attachment_finalize_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status='draft' AND NEW.status<>'draft' THEN
    PERFORM 1 FROM documents d JOIN invoice_attachments a ON a.tenant_id=d.tenant_id AND a.document_id=d.id
      WHERE a.tenant_id=NEW.tenant_id AND a.invoice_id=NEW.id FOR SHARE OF d;
    IF EXISTS(SELECT 1 FROM invoice_attachments a LEFT JOIN documents d ON d.tenant_id=a.tenant_id AND d.id=a.document_id
      WHERE a.tenant_id=NEW.tenant_id AND a.invoice_id=NEW.id AND (d.id IS NULL OR d.path IS DISTINCT FROM a.document_path OR d.content_sha256 IS DISTINCT FROM a.document_sha256
        OR d.bytes IS DISTINCT FROM a.document_bytes OR d.quarantined OR d.extracted_json->'scan'->>'status' IS DISTINCT FROM 'clean'
        OR d.extracted_json->'scan'->>'source_sha256' IS DISTINCT FROM a.document_sha256)) THEN
      RAISE EXCEPTION 'invoice_attachment_original_invalid' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoices_attachment_finalize_guard BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_attachment_finalize_guard();
