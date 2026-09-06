# Production database roles and operator sequence

This contract replaces automatic production setup by `DatabaseService.onModuleInit`. No production role or database was created by this implementation. The PostgreSQL proof uses disposable roles and databases on the authorized loopback test server.

## Deployment boundary

Use a dedicated application database with application objects in `public`. The tested server is PostgreSQL 17. The operator scripts reject a superuser or a role that does not own the database and all its application tables. Do not use the cluster administrator as the migration login.

- `va_owner` owns the application database, schema objects, tables and routines. Its credentials belong only to an operator migration, initialization, bootstrap or restore job. They must not be mounted in the HTTP container.
- `va_runtime` is a separate login with no role memberships, including NOINHERIT memberships that would allow SET ROLE. It has no SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS attribute. It owns no application object. It receives CONNECT, schema USAGE and the explicit table/function permissions in `scripts/db-privileges.ts`.
- The runtime gets no database CREATE/TEMP, schema CREATE, table TRUNCATE/REFERENCES/TRIGGER/MAINTAIN, grant options, sequence access, or restore helper EXECUTE. No GRANT ALL ON FUNCTIONS is used. PUBLIC defaults and existing PUBLIC permissions are revoked by the operator grant step.
- Production startup only reads role, object ACL, migration ledger and initialization state. Unsafe role attributes, memberships, ownership or grants fail with `unsafe_runtime_database_role: <reason>`. An unapplied or unknown migration fails with `database_migrations_required`. Missing initialization fails with `database_initialization_required`. Startup does not repair grants, migrate, seed or perform restore.
- The committed numbered SQL files are applied in lexical order, including gaps in numbering. Do not use only the Drizzle metadata journal or a hand-picked migration subset. Readiness compares the complete filenames with `__vibeaccounting_migrations` and checks the required runtime tables. This is not a checksum-based migration integrity system.
- Only explicit `NODE_ENV=development` or `NODE_ENV=test` with a loopback database host preserves the old automatic setup. Missing, empty, unknown and production values take the restrictive path. There is no production bypass flag. Do not mislabel deployed environments as development or expose a privileged development API. This local convenience is not a secure production mode.

Role grants are checked at startup. An administrator can change them later; deployment monitoring and administrator access control remain required.

## One-time DBA preparation

These are commands for a separately authorized operator, not instructions for an automatic deployment to create roles. Choose the names deliberately and use a dedicated database. The examples use `va_owner`, `va_runtime` and `vibeaccounting`.

In an authenticated DBA psql session:

```sql
CREATE ROLE va_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE va_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE DATABASE vibeaccounting OWNER va_owner;
```

Set each login's distinct secret through the deployment secret manager or psql's interactive `\password va_owner` and `\password va_runtime`. Never put passwords in SQL files or command arguments. Restrict network access, require certificate-verifying TLS, and ensure the HTTP job can obtain only the runtime secret.

On PostgreSQL 17 the new database's `public` schema is owned by `pg_database_owner`; the database-owning operator has that capability implicitly. Do not grant that role, the operator role, or any predefined elevated role to the runtime. Existing installations need a separately reviewed DBA ownership transfer to the new operator, including database, schema, tables, sequences and routines. The scripts do not silently transfer ownership or repair arbitrary historic schemas.

## Fresh installation

Run these in the built API image or from the repository. The image and migration job must use the same reviewed release and numbered SQL files. Keep the API stopped until the grant step completes.

1. In a dedicated operator job, provide only its protected `MIGRATION_DATABASE_URL`. The scripts never fall back to the HTTP `DATABASE_URL` and do not load `.env` files.

```sh
# Repository, after npm run build --workspace apps/api:
node apps/api/dist/scripts/db-migrate.js
# Or development tooling:
npm run db:migrate --workspace apps/api
```

Expected stdout is `database_migrated_and_initialized`, after applying all missing migrations and seeding the required catalogs and initial cash account. Failures exit nonzero with `database_operator_migration_failed`; inspect the reviewed schema/owner state through operator tools, not by enabling HTTP privileges. The migration ledger records each SQL file in the same transaction as that file. The standalone initialization path holds an advisory lock across migration and seed setup.

2. In that same operator job, name the already existing runtime role explicitly:

```sh
DB_RUNTIME_ROLE=va_runtime node apps/api/dist/scripts/db-runtime-grants.js
# Or:
DB_RUNTIME_ROLE=va_runtime npm run db:grant-runtime --workspace apps/api
```

Expected stdout is `database_runtime_grants_verified`. The grant step is transactional, revokes PUBLIC and runtime rights, installs the reviewed permissions, and reads the effective target-role ACLs back before committing. It does not CREATE ROLE. Memberships, privilege-bearing role attributes, unexpected owners and unsafe residual column/default grants cause rejection and rollback. A failed step exits nonzero with `database_runtime_grants_failed`.

3. If this is the first installation, provision the first application owner using `auth/OPERATOR.md`. That stdin-only bootstrap is an operator action, not a signup endpoint or automatic startup task. A PostgreSQL role and an application owner are different identities.

4. End the operator job. Start a separate HTTP job with only runtime credentials in `DATABASE_URL`, `NODE_ENV=production`, and the normal application auth/configuration secrets. Do not pass `MIGRATION_DATABASE_URL` or an owner connection string to it.

```sh
# Repository layout; the HTTP environment was injected by its own secret scope.
NODE_ENV=production node apps/api/dist/src/main.js
# API image WORKDIR /app uses that same apps/api layout:
NODE_ENV=production node apps/api/dist/src/main.js
```

The image's operator commands are `node apps/api/dist/scripts/db-migrate.js` and `DB_RUNTIME_ROLE=va_runtime node apps/api/dist/scripts/db-runtime-grants.js`. Keep migration SQL and seed assets packaged for the operator command; the production HTTP command does not write them.

GET `/health` must return `{"ok":true,"db":true}`. Test an authenticated business write, then inspect its stored row and audit events using runtime credentials. The local regression uses an actual password session and a posted booking with immutable source evidence, not a mocked database or a substituted controller.

## Upgrade and restore

1. Take and verify the approved backup; stop the HTTP writers. Upgrade the operator and runtime artifacts together.
2. Run `db-migrate.js` as the database-owning operator with `MIGRATION_DATABASE_URL`. Already applied filenames remain unchanged. A migration failure rolls back that file and stops; do not mark it applied manually.
3. Run `db-runtime-grants.js` after every migration. New tables/functions receive no automatic runtime access. Review and update the explicit capability list when a new business feature needs access.
4. Start the separate runtime job and verify health and business writes. Restarting HTTP is not a migration strategy.

For a restore, follow `common/audit-restore-contract.md` using the owner on an empty fully migrated target. Replay original audit rows before `journal_begin_restore`, retain all triggers, and verify source equality plus enumerated restore observations. Apply runtime grants afterward. A runtime connection cannot activate that helper or gain its capability by `SET vibe.restore='on'`.

## Why some UPDATE grants remain

PostgreSQL requires UPDATE permission for existing `SELECT ... FOR UPDATE/FOR SHARE` statements and for the closing source table SHARE locks. The runtime therefore needs UPDATE on `tenants`, `asset_categories`, `asset_depreciations`, `asset_disposals`, `invoice_corrections`, `booking_evidence` and `booking_capture_policies`, in addition to ordinarily mutable business tables. Immutable accounting rows still have their existing database guards. The global asset catalog and tenant rows are not claimed to be immutable against stolen database credentials. The runtime receives no INSERT or DELETE on those two global tables. Removing these lock-required grants without changing the actual business SQL breaks documents/import/auth locking, asset creation and closing preparation.

Audit triggers and application audit writers run with invoker privileges. They require INSERT on `audit_events` and EXECUTE on specifically listed helper functions. Trigger invocation itself does not require a runtime grant on each trigger routine. The grant step does not convert triggers to SECURITY DEFINER and does not introduce privileged functions or cryptographic infrastructure.

## Expected negative results

Run destructive probes only in a disposable verification database. They are covered by `runtime-role.pg.spec.ts`.

| Attempt using the runtime login | Expected result |
| --- | --- |
| CREATE TABLE/SCHEMA/TEMP TABLE | SQLSTATE `42501` |
| ALTER TABLE bookings DISABLE TRIGGER ALL | SQLSTATE `42501` |
| CREATE OR REPLACE FUNCTION journal_restore_allowed | SQLSTATE `42501` |
| TRUNCATE bookings/audit_events | SQLSTATE `42501` |
| UPDATE/DELETE an existing posted booking | Existing immutable guard, SQLSTATE `23514` |
| UPDATE/DELETE audit_events; UPDATE migration ledger | SQLSTATE `42501` |
| SELECT journal_begin_restore('restore:unauthorized') | SQLSTATE `42501`, helper execution denied |
| SET session_replication_role='replica'; SET ROLE va_owner | SQLSTATE `42501` |
| SET LOCAL vibe.restore='on' then legacy INSERT | `journal_restore_allowed()` stays false; INSERT fails `23514`, `restricted_restore_required` |
| GRANT TRUNCATE ON bookings TO itself | PostgreSQL may only warn; readback must still show no TRUNCATE privilege |

## Protected history is not authenticated provenance

Existing posted/source rows and existing audit rows resist runtime UPDATE, DELETE, TRUNCATE and disabled-trigger/restore bypasses under the verified grants. That does not make a compromised database login harmless. The runtime can still perform allowed business mutations, read data across application tenants at the database layer, create identity/session records, set application-attribution GUCs and append audit rows with claimed actors, reasons or action labels. An appended `restore.*` label is not proof that the restricted restore helper ran. Authenticated HTTP guards are not a boundary against direct SQL using stolen runtime credentials.

The regression deliberately demonstrates that the runtime can append an untrusted actor claim while it cannot rewrite the original event set. There is no signing service, external witness or independent administrator audit chain here. Separate DBA logging, credential incident response, backup retention, tenant isolation policy, encryption and production deployment verification remain operator responsibilities.

## Verification

From the repository with the authorized disposable PostgreSQL control URL:

```sh
VA_ISO_DB=postgres://vibe@127.0.0.1:55435/closure_baseline \
  npm run test --workspace apps/api -- --runInBand src/database/runtime-role.pg.spec.ts
npm run typecheck --workspace apps/api
npm run build --workspace apps/api
```

The suite creates only random `va_runtime_*` databases and `va_owner_*`/`va_http_*` test roles, compiles the real application into a disposable tree, invokes the compiled standalone operator programs, starts the compiled real `main.js`, verifies fresh and upgraded health, signed password login, business posting/audits and the negative capability matrix, then drops its databases/roles and checks their absence. Its synthetic source document fixture does not claim antivirus verification. No deployed HTTPS, production role state or production migration is established by this local proof.

Parent integration requires package scripts `db:migrate = tsx scripts/db-migrate.ts` and `db:grant-runtime = tsx scripts/db-runtime-grants.ts`, the built operator scripts and `db-privileges.js` in build verification, and the full `dist`, seed and numbered SQL assets in the API image. Remove or explicitly redirect the obsolete `scripts/migrate.ts` entry; it must not call the HTTP lifecycle to perform operator work.
