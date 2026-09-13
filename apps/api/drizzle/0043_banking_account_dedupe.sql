-- Dedupe also belongs to the retained Fachkonto. A new connection/link or a
-- changed link identity must not evade imported-transaction uniqueness.
CREATE UNIQUE INDEX bank_transactions_imported_account_identity_unique
  ON bank_transactions(tenant_id,bank_account_id,identity_key) WHERE status='imported';
