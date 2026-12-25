-- The two database roles of docs/SELF-HOSTING.md, see
-- apps/api/src/database/runtime-role-contract.md for what each may do.
-- Runs before every start: a missing role is created, attributes and
-- passwords follow .env, data stays untouched.
\getenv owner_password DB_OWNER_PASSWORD
\getenv runtime_password DB_RUNTIME_PASSWORD

BEGIN;

SELECT format('CREATE ROLE %I', name)
FROM unnest(ARRAY['openfibu_owner', 'openfibu_runtime']) AS name
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = name)
\gexec

ALTER ROLE openfibu_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'owner_password';
ALTER ROLE openfibu_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'runtime_password';

SELECT format('ALTER DATABASE %I OWNER TO openfibu_owner', current_database())
\gexec

COMMIT;
