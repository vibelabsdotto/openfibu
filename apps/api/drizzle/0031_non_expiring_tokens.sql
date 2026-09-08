-- Explicit NULL denotes an unlimited lifetime for newly issued API tokens.
-- Preserve all existing expiry/revocation values, binding guards and the
-- finite timestamp check (PostgreSQL CHECK permits NULL).
ALTER TABLE api_tokens ALTER COLUMN expires_at DROP NOT NULL;
