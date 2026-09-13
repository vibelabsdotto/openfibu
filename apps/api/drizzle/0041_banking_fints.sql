-- FinTS previews and original-source history. Additive, no historical rewrite.
-- PIN/TAN/client objects must never reach this schema. banking_info contains
-- only explicitly scrubbed bank parameters; connection rows are not row-audited.
ALTER TABLE bank_accounts ADD CONSTRAINT bank_accounts_tenant_id_unique UNIQUE (tenant_id,id);
ALTER TABLE bookings ADD COLUMN bank_account_id uuid;
ALTER TABLE bookings ADD CONSTRAINT bookings_tenant_bank_account_fk
  FOREIGN KEY (tenant_id,bank_account_id) REFERENCES bank_accounts(tenant_id,id);
CREATE INDEX bookings_tenant_bank_account_idx ON bookings(tenant_id,bank_account_id);
ALTER TABLE documents ADD COLUMN kind text NOT NULL DEFAULT 'document'
  CONSTRAINT documents_kind_check CHECK (kind IN ('document','bank_source'));

-- Omit the newly added NULL key from legacy snapshot encodings. Without this,
-- adding a nullable column would invalidate existing manual evidence and capital
-- decisions despite leaving every original journal/evidence row unchanged.
CREATE OR REPLACE FUNCTION booking_evidence_snapshot(b bookings) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT (to_jsonb(b)-ARRAY['status','posted_at','updated_at','reversed_by'])
    - CASE WHEN b.bank_account_id IS NULL THEN ARRAY['bank_account_id'] ELSE ARRAY[]::text[] END
$$;
CREATE OR REPLACE FUNCTION capital_classification_snapshot(b bookings,e booking_evidence) RETURNS jsonb LANGUAGE sql STABLE SET timezone='UTC' AS $$
  SELECT jsonb_build_object('version',1,'booking',to_jsonb(b)
    - CASE WHEN b.bank_account_id IS NULL THEN ARRAY['bank_account_id'] ELSE ARRAY[]::text[] END,
    'evidence',to_jsonb(e)-'content_base64',
    'accounts',(SELECT jsonb_agg(jsonb_build_object('id',a.id,'tenant_id',a.tenant_id,'framework',a.framework,'number',a.number) ORDER BY a.id)
      FROM chart_of_accounts a WHERE a.tenant_id=b.tenant_id AND a.id IN (b.coa_id,b.counter_coa_id)))
$$;

CREATE TABLE bank_connections (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL CHECK (btrim(name)<>''),
  bank_id text NOT NULL CHECK (bank_id ~ '^[0-9]{8}$'),
  bank_url text NOT NULL CHECK (btrim(bank_url)<>''),
  user_id text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','connected','disconnected','error')),
  banking_info jsonb CHECK (jsonb_typeof(banking_info)='object'),
  selected_tan_method_id integer,
  selected_tan_media_name text,
  last_sync_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_connections_tenant_id_unique UNIQUE (tenant_id,id)
);
CREATE INDEX bank_connections_tenant_created_idx ON bank_connections(tenant_id,created_at,id);

CREATE TABLE bank_account_links (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  account_key text NOT NULL CHECK (btrim(account_key)<>''),
  account_identity text NOT NULL CHECK (btrim(account_identity)<>''),
  account_number text NOT NULL DEFAULT '',
  sub_account text NOT NULL DEFAULT '',
  iban text NOT NULL DEFAULT '',
  bic text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  holder text NOT NULL DEFAULT '',
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency ~ '^[A-Z]{3}$'),
  can_sync boolean NOT NULL DEFAULT false,
  can_balance boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  last_sync_at timestamptz,
  balance_eur text,
  balance_as_of timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_account_links_tenant_id_unique UNIQUE (tenant_id,id),
  CONSTRAINT bank_account_links_account_scope_unique UNIQUE (tenant_id,id,bank_account_id,account_identity),
  CONSTRAINT bank_account_links_connection_fk FOREIGN KEY (tenant_id,connection_id) REFERENCES bank_connections(tenant_id,id),
  CONSTRAINT bank_account_links_bank_account_fk FOREIGN KEY (tenant_id,bank_account_id) REFERENCES bank_accounts(tenant_id,id)
);
CREATE INDEX bank_account_links_connection_idx ON bank_account_links(tenant_id,connection_id);
CREATE UNIQUE INDEX bank_account_links_active_account_unique ON bank_account_links(tenant_id,bank_account_id) WHERE active;
CREATE UNIQUE INDEX bank_account_links_active_key_unique ON bank_account_links(tenant_id,connection_id,account_key) WHERE active;

CREATE TABLE bank_sync_runs (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  connection_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview','committed','failed')),
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  from_date date NOT NULL,
  to_date date NOT NULL,
  commit_hash text CHECK (commit_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz,
  CONSTRAINT bank_sync_runs_tenant_id_unique UNIQUE (tenant_id,id),
  CONSTRAINT bank_sync_runs_connection_fk FOREIGN KEY (tenant_id,connection_id) REFERENCES bank_connections(tenant_id,id),
  CONSTRAINT bank_sync_runs_dates_check CHECK (isfinite(from_date) AND isfinite(to_date) AND from_date<=to_date),
  CONSTRAINT bank_sync_runs_commit_check CHECK (
    (status='committed' AND commit_hash IS NOT NULL AND committed_at IS NOT NULL)
    OR (status<>'committed' AND commit_hash IS NULL AND committed_at IS NULL))
);
CREATE INDEX bank_sync_runs_tenant_created_idx ON bank_sync_runs(tenant_id,created_at,id);
CREATE INDEX bank_sync_runs_connection_idx ON bank_sync_runs(tenant_id,connection_id);

CREATE TABLE bank_sources (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  run_id uuid NOT NULL,
  document_id uuid NOT NULL,
  source_key text NOT NULL CHECK (btrim(source_key)<>''),
  account_link_id uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  format text NOT NULL CHECK (format IN ('camt','mt940')),
  CONSTRAINT bank_sources_tenant_id_unique UNIQUE (tenant_id,id),
  CONSTRAINT bank_sources_run_key_unique UNIQUE (tenant_id,run_id,source_key),
  CONSTRAINT bank_sources_scope_unique UNIQUE (tenant_id,run_id,account_link_id,id),
  CONSTRAINT bank_sources_run_fk FOREIGN KEY (tenant_id,run_id) REFERENCES bank_sync_runs(tenant_id,id),
  CONSTRAINT bank_sources_document_fk FOREIGN KEY (tenant_id,document_id) REFERENCES documents(tenant_id,id),
  CONSTRAINT bank_sources_account_link_fk FOREIGN KEY (tenant_id,account_link_id) REFERENCES bank_account_links(tenant_id,id)
);
CREATE INDEX bank_sources_document_idx ON bank_sources(tenant_id,document_id);
CREATE INDEX bank_sources_account_link_idx ON bank_sources(tenant_id,account_link_id);

CREATE TABLE bank_transactions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  run_id uuid NOT NULL,
  account_link_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  account_identity text NOT NULL CHECK (btrim(account_identity)<>''),
  source_id uuid NOT NULL,
  source_entry_key text NOT NULL CHECK (btrim(source_entry_key)<>''),
  identity_key text NOT NULL CHECK (btrim(identity_key)<>''),
  fingerprint text NOT NULL CHECK (btrim(fingerprint)<>''),
  bank_reference text,
  booking_date date NOT NULL CHECK (isfinite(booking_date)),
  value_date date CHECK (isfinite(value_date)),
  amount bigint NOT NULL,
  amount_decimal text NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  counterparty_name text NOT NULL DEFAULT '',
  counterparty_iban text NOT NULL DEFAULT '',
  purpose text NOT NULL DEFAULT '',
  booked boolean NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','duplicate','review','unsupported','imported')),
  review_reason text,
  booking_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_transactions_tenant_id_unique UNIQUE (tenant_id,id),
  CONSTRAINT bank_transactions_source_entry_unique UNIQUE (tenant_id,source_id,source_entry_key),
  CONSTRAINT bank_transactions_run_fk FOREIGN KEY (tenant_id,run_id) REFERENCES bank_sync_runs(tenant_id,id),
  CONSTRAINT bank_transactions_account_link_fk FOREIGN KEY (tenant_id,account_link_id,bank_account_id,account_identity)
    REFERENCES bank_account_links(tenant_id,id,bank_account_id,account_identity),
  CONSTRAINT bank_transactions_bank_account_fk FOREIGN KEY (tenant_id,bank_account_id) REFERENCES bank_accounts(tenant_id,id),
  CONSTRAINT bank_transactions_source_fk FOREIGN KEY (tenant_id,run_id,account_link_id,source_id)
    REFERENCES bank_sources(tenant_id,run_id,account_link_id,id),
  CONSTRAINT bank_transactions_booking_fk FOREIGN KEY (tenant_id,booking_id) REFERENCES bookings(tenant_id,id),
  CONSTRAINT bank_transactions_amount_check CHECK (CASE
    WHEN length(amount_decimal)<=100 AND amount_decimal ~ '^-?[0-9]+([.][0-9]+)?$'
    THEN round(amount_decimal::numeric*10000)=amount::numeric ELSE false END),
  CONSTRAINT bank_transactions_imported_check CHECK (
    (status='imported' AND booking_id IS NOT NULL AND booked AND currency='EUR')
    OR (status<>'imported' AND booking_id IS NULL))
);
CREATE UNIQUE INDEX bank_transactions_imported_identity_unique
  ON bank_transactions(tenant_id,account_identity,identity_key) WHERE status='imported';
CREATE UNIQUE INDEX bank_transactions_booking_unique ON bank_transactions(tenant_id,booking_id) WHERE booking_id IS NOT NULL;
CREATE INDEX bank_transactions_run_idx ON bank_transactions(tenant_id,run_id,created_at,id);
CREATE INDEX bank_transactions_fingerprint_idx ON bank_transactions(tenant_id,account_identity,fingerprint);

CREATE FUNCTION banking_connection_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'bank_connection_delete_forbidden' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF (NEW.id,NEW.tenant_id,NEW.bank_id,NEW.bank_url,NEW.created_at) IS DISTINCT FROM
     (OLD.id,OLD.tenant_id,OLD.bank_id,OLD.bank_url,OLD.created_at) THEN
    RAISE EXCEPTION 'bank_connection_identity_immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_connections_guard BEFORE UPDATE OR DELETE ON bank_connections FOR EACH ROW EXECUTE FUNCTION banking_connection_guard();

CREATE FUNCTION banking_account_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'bank_account_link_delete_forbidden' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF TG_OP='UPDATE' AND (NEW.id,NEW.tenant_id,NEW.connection_id,NEW.bank_account_id,NEW.account_key,NEW.account_identity,
      NEW.account_number,NEW.sub_account,NEW.iban,NEW.currency,NEW.created_at) IS DISTINCT FROM
      (OLD.id,OLD.tenant_id,OLD.connection_id,OLD.bank_account_id,OLD.account_key,OLD.account_identity,
      OLD.account_number,OLD.sub_account,OLD.iban,OLD.currency,OLD.created_at) THEN
    RAISE EXCEPTION 'bank_account_link_identity_immutable' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM bank_accounts WHERE tenant_id=NEW.tenant_id AND id=NEW.bank_account_id AND NOT is_cash) THEN
    RAISE EXCEPTION 'bank_account_link_non_cash_required' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_account_links_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_account_links FOR EACH ROW EXECUTE FUNCTION banking_account_link_guard();

CREATE FUNCTION banking_run_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'bank_sync_run_delete_forbidden' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-ARRAY['status','version','commit_hash','committed_at']) IS DISTINCT FROM
       (to_jsonb(OLD)-ARRAY['status','version','commit_hash','committed_at']) THEN
      RAISE EXCEPTION 'bank_sync_run_identity_immutable' USING ERRCODE='23514'; END IF;
    IF (OLD.status<>'preview' AND NEW IS DISTINCT FROM OLD) OR NEW.version<OLD.version THEN
      RAISE EXCEPTION 'bank_sync_run_invalid_transition' USING ERRCODE='23514'; END IF;
  ELSIF NEW.status<>'preview' AND NOT journal_restore_allowed() THEN
    RAISE EXCEPTION 'bank_sync_run_preview_required' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_sync_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_sync_runs FOR EACH ROW EXECUTE FUNCTION banking_run_guard();

CREATE FUNCTION banking_source_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r bank_sync_runs%ROWTYPE; l bank_account_links%ROWTYPE; d documents%ROWTYPE;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'bank_source_immutable' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  SELECT * INTO r FROM bank_sync_runs WHERE tenant_id=NEW.tenant_id AND id=NEW.run_id FOR SHARE;
  IF NOT FOUND OR (r.status<>'preview' AND NOT journal_restore_allowed()) THEN
    RAISE EXCEPTION 'bank_source_run_invalid' USING ERRCODE='23514'; END IF;
  SELECT * INTO l FROM bank_account_links WHERE tenant_id=NEW.tenant_id AND id=NEW.account_link_id FOR SHARE;
  IF NOT FOUND OR l.connection_id<>r.connection_id THEN
    RAISE EXCEPTION 'bank_source_account_scope_invalid' USING ERRCODE='23514'; END IF;
  SELECT * INTO d FROM documents WHERE tenant_id=NEW.tenant_id AND id=NEW.document_id FOR SHARE;
  IF NOT FOUND OR d.content_sha256 IS DISTINCT FROM NEW.sha256 OR d.path='' OR d.bytes<=0 OR d.quarantined
    OR d.kind<>'bank_source' OR d.original_format IS DISTINCT FROM NEW.format THEN
    RAISE EXCEPTION 'bank_source_original_invalid' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_sources_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_sources FOR EACH ROW EXECUTE FUNCTION banking_source_guard();

CREATE FUNCTION banking_transaction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r bank_sync_runs%ROWTYPE; b bookings%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'bank_transaction_delete_forbidden' USING ERRCODE='23514'; END IF;
  PERFORM journal_lock_tenant(NEW.tenant_id);
  IF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-ARRAY['status','booking_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','booking_id']) THEN
      RAISE EXCEPTION 'bank_transaction_source_immutable' USING ERRCODE='23514'; END IF;
    IF OLD.status='imported' AND NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'bank_transaction_import_immutable' USING ERRCODE='23514'; END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT
      (OLD.status IN ('new','review') AND NEW.status IN ('duplicate','imported')) THEN
      RAISE EXCEPTION 'bank_transaction_not_importable' USING ERRCODE='23514'; END IF;
  ELSIF NEW.status='imported' AND NOT journal_restore_allowed() THEN
    RAISE EXCEPTION 'bank_transaction_preview_required' USING ERRCODE='23514';
  END IF;
  SELECT * INTO r FROM bank_sync_runs WHERE tenant_id=NEW.tenant_id AND id=NEW.run_id FOR SHARE;
  IF NOT FOUND OR (r.status<>'preview' AND NOT journal_restore_allowed() AND (TG_OP='INSERT' OR NEW IS DISTINCT FROM OLD)) THEN
    RAISE EXCEPTION 'bank_transaction_run_invalid' USING ERRCODE='23514'; END IF;
  IF NEW.status='imported' THEN
    SELECT * INTO b FROM bookings WHERE tenant_id=NEW.tenant_id AND id=NEW.booking_id FOR SHARE;
    IF NOT FOUND OR b.type<>'bank' OR b.parent_booking_id IS NOT NULL OR b.bank_account_id IS DISTINCT FROM NEW.bank_account_id
      OR b.amount<>NEW.amount OR b.currency<>NEW.currency OR b.booking_date<>NEW.booking_date THEN
      RAISE EXCEPTION 'bank_transaction_booking_invalid' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bank_transactions_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_transactions FOR EACH ROW EXECUTE FUNCTION banking_transaction_guard();

-- The document link can be inserted before or after the import row, but must
-- exist when the transaction commits. Restore uses the same checked relation.
CREATE FUNCTION banking_import_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM bank_transactions t JOIN bank_sources s ON s.tenant_id=t.tenant_id AND s.id=t.source_id
    WHERE t.tenant_id=NEW.tenant_id AND t.id=NEW.id AND t.status='imported'
      AND NOT EXISTS(SELECT 1 FROM booking_documents d WHERE d.tenant_id=t.tenant_id AND d.booking_id=t.booking_id AND d.document_id=s.document_id)) THEN
    RAISE EXCEPTION 'bank_transaction_document_link_required' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER bank_transactions_evidence_guard AFTER INSERT OR UPDATE ON bank_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION banking_import_evidence_guard();

CREATE FUNCTION banking_original_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM journal_lock_tenant(OLD.tenant_id);
  IF TG_TABLE_NAME='documents' THEN
    IF EXISTS(SELECT 1 FROM bank_sources WHERE tenant_id=OLD.tenant_id AND document_id=OLD.id) AND
      (TG_OP='DELETE' OR (to_jsonb(NEW)-ARRAY['info','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['info','updated_at'])) THEN
      RAISE EXCEPTION 'bank_source_document_immutable' USING ERRCODE='23514'; END IF;
  ELSIF TG_TABLE_NAME='bookings' THEN
    IF EXISTS(SELECT 1 FROM bank_transactions WHERE tenant_id=OLD.tenant_id AND booking_id=OLD.id) AND
      (TG_OP='DELETE' OR (NEW.id,NEW.tenant_id,NEW.type,NEW.parent_booking_id,NEW.bank_account_id,NEW.amount,NEW.currency,NEW.booking_date,NEW.foreign_iban)
      IS DISTINCT FROM (OLD.id,OLD.tenant_id,OLD.type,OLD.parent_booking_id,OLD.bank_account_id,OLD.amount,OLD.currency,OLD.booking_date,OLD.foreign_iban)) THEN
      RAISE EXCEPTION 'bank_import_booking_immutable' USING ERRCODE='23514'; END IF;
  ELSE
    IF EXISTS(SELECT 1 FROM bank_transactions t JOIN bank_sources s ON s.tenant_id=t.tenant_id AND s.id=t.source_id
      WHERE t.tenant_id=OLD.tenant_id AND t.booking_id=OLD.booking_id AND s.document_id=OLD.document_id)
      AND (TG_OP='DELETE' OR NEW IS DISTINCT FROM OLD) THEN
      RAISE EXCEPTION 'bank_import_document_link_immutable' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER banking_original_document_guard BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION banking_original_guard();
CREATE TRIGGER banking_original_booking_guard BEFORE UPDATE OR DELETE ON bookings FOR EACH ROW EXECUTE FUNCTION banking_original_guard();
CREATE TRIGGER banking_original_link_guard BEFORE UPDATE OR DELETE ON booking_documents FOR EACH ROW EXECUTE FUNCTION banking_original_guard();

DO $$ DECLARE tab text; routine record; BEGIN
  FOREACH tab IN ARRAY ARRAY['bank_connections','bank_account_links','bank_sync_runs','bank_sources','bank_transactions'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION journal_reject_mutation()',tab||'_no_truncate',tab);
    EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC',current_schema(),tab);
  END LOOP;
  FOREACH tab IN ARRAY ARRAY['bank_account_links','bank_sync_runs','bank_sources','bank_transactions'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION journal_row_audit(%L)',tab||'_audit',tab,tab);
  END LOOP;
  FOR routine IN SELECT p.oid::regprocedure AS identity FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname=current_schema() AND (p.proname LIKE 'banking\_%' ESCAPE '\'
      OR p.proname IN ('booking_evidence_snapshot','capital_classification_snapshot')) LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path TO %I, pg_catalog, pg_temp',routine.identity,current_schema());
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',routine.identity);
  END LOOP;
END $$;
-- Runtime permissions remain explicitly owned by scripts/db-privileges.ts.
-- All five tables need SELECT/INSERT/UPDATE, no DELETE/TRUNCATE/DDL rights.
-- Trigger functions are invoker-rights, never SECURITY DEFINER/restore bypasses.
