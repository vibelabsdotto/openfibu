-- Credential containment migration. No business data or existing token rows
-- are deleted. Every pre-scope token is revoked and expired deliberately:
-- its historic owner/scopes cannot be trusted after the audit findings.
-- Operators must issue replacement scoped tokens from a verified session.
-- Ambiguous case-folded user identities fail migration for manual review;
-- never silently merge accounts or transfer ownership by email.
CREATE UNIQUE INDEX user_tenant_id_unique ON "user" (tenant_id, id);
CREATE UNIQUE INDEX user_email_lower_unique ON "user" (lower(email));
ALTER TABLE "user" ADD CONSTRAINT user_role_valid CHECK (role IN ('member', 'owner'));
-- A revocation epoch also rejects late-arriving pre-disable sessions after
-- re-enablement, even if an in-flight session insert raced with deletion.
ALTER TABLE "user" ADD COLUMN credentials_invalid_before timestamptz NOT NULL DEFAULT '1970-01-01 00:00:00+00';

ALTER TABLE api_tokens
  ADD COLUMN owner_user_id text,
  ADD COLUMN scopes text[],
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN revoked_at timestamptz;

UPDATE api_tokens token SET owner_user_id = member.id
FROM "user" member
WHERE token.tenant_id = member.tenant_id
  AND lower(token.owner_email) = lower(member.email);

UPDATE api_tokens SET scopes = ARRAY['read']::text[],
  expires_at = now(), revoked_at = now();
ALTER TABLE api_tokens ALTER COLUMN scopes SET NOT NULL;
ALTER TABLE api_tokens ALTER COLUMN expires_at SET NOT NULL;
-- No defaults: new writers must explicitly choose scope, owner and lifetime.
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_owner_tenant_fk
  FOREIGN KEY (tenant_id, owner_user_id) REFERENCES "user" (tenant_id, id) ON DELETE CASCADE;
-- Revoked orphan metadata is preserved, but may never be made usable.
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_bound_or_revoked
  CHECK (owner_user_id IS NOT NULL OR revoked_at IS NOT NULL);
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_scopes_valid
  CHECK (cardinality(scopes) BETWEEN 1 AND 3 AND scopes <@ ARRAY['read','write','admin']::text[] AND array_position(scopes, NULL) IS NULL);
ALTER TABLE api_tokens ADD CONSTRAINT api_tokens_expiry_finite CHECK (isfinite(expires_at));
CREATE INDEX api_tokens_owner_tenant_idx ON api_tokens (tenant_id, owner_user_id);

-- Revocation is terminal, and owner/tenant identity cannot be rebound.
CREATE FUNCTION preserve_api_token_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'api token identity is immutable' USING ERRCODE = '23503';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    RAISE EXCEPTION 'api token revocation is terminal' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER api_tokens_binding_guard BEFORE UPDATE ON api_tokens
  FOR EACH ROW EXECUTE FUNCTION preserve_api_token_binding();
