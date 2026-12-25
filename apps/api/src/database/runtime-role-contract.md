# Production database roles and upgrade job

Production setup runs in the standalone `db-upgrade` job, never in `DatabaseService.onModuleInit`. This code does not create database roles or databases. The general operator/runtime regression suite remains removed under the approved test reduction.

## Deployment boundary

Use a dedicated application database with application objects in `public`. Earlier operator verification used PostgreSQL 17; the current local test server uses PostgreSQL 16 and does not repeat that complete proof. The operator scripts reject a superuser or a role that does not own the database and all its application tables. Do not use the cluster administrator as the migration login.

- `va_owner` owns the application database, schema objects, tables and routines. Its credentials belong only to an operator migration, initialization, bootstrap or restore job. They must not be mounted in the HTTP container.
- `va_runtime` is a separate login with no role memberships, including NOINHERIT memberships that would allow SET ROLE. It has no SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS attribute. It owns no application object. It receives CONNECT, schema USAGE and the explicit table/function permissions in `scripts/db-privileges.ts`.
- The runtime gets no database CREATE/TEMP, schema CREATE, table TRUNCATE/REFERENCES/TRIGGER/MAINTAIN, grant options, sequence access, or restore helper EXECUTE. No GRANT ALL ON FUNCTIONS is used. PUBLIC defaults and existing PUBLIC permissions are revoked by the operator grant step.
- Production startup only reads role, object ACL, migration ledger and initialization state. Unsafe role attributes, memberships, ownership or grants fail with `unsafe_runtime_database_role: <reason>`. An unapplied or unknown migration fails with `database_migrations_required`. Missing initialization fails with `database_initialization_required`. Startup does not repair grants, migrate, seed or perform restore.
- The committed numbered SQL files are applied in lexical order, including gaps in numbering. Do not use only the Drizzle metadata journal or a hand-picked migration subset. Before any DDL, seed or grant write, setup inspects the existing ledger. Unknown applied filenames or a ledger that is not a prefix of the artifact's sorted migration files fail closed. An older artifact cannot migrate or seed a newer database. The standalone grant command requires the exact current ledger before changing ACLs. Empty migration assets are also rejected. This is not a checksum-based migration integrity system.
- All setup commands share the database-wide session advisory lock `hashtextextended('vibeaccounting:operator-init',0)`. One checked-out connection holds that lock and executes the migrations, seed, grants and readback. The lock spans the entire upgrade job, including the commits between phases. Local automatic setup and the compatibility commands use the same lock. The setup connection is destroyed on both success and failure so a pooled session cannot retain a lock or failed transaction. No automatic DDL retry is performed.
- Only explicit `NODE_ENV=development` or `NODE_ENV=test` with a loopback database host preserves automatic migration and seed setup. Missing, empty, unknown and production values take the restrictive path. There is no production bypass flag. Setup rejects a connection whose current schema is not `public`; it does not redirect an isolated test schema into `public`. Local setup does not grant a runtime role and retains its existing development-role compatibility. Do not mislabel deployed environments as development or expose a privileged development API. This local convenience is not a secure production mode.

Role grants are checked at startup. An administrator can change them later; deployment monitoring and administrator access control remain required.

## One-time DBA preparation

These are commands for a separately authorized operator, not instructions for an automatic deployment to create roles. Choose the names deliberately and use a dedicated database. The examples use `va_owner`, `va_runtime` and `openfibu`.

In an authenticated DBA psql session:

```sql
CREATE ROLE va_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE va_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE DATABASE openfibu OWNER va_owner;
```

Set each login's distinct secret through the deployment secret manager or psql's interactive `\password va_owner` and `\password va_runtime`. Never put passwords in SQL files or command arguments. Restrict network access, require certificate-verifying TLS, and ensure the HTTP job can obtain only the runtime secret.

On PostgreSQL 17 the new database's `public` schema is owned by `pg_database_owner`; the database-owning operator has that capability implicitly. Do not grant that role, the operator role, or any predefined elevated role to the runtime. Existing installations need a separately reviewed DBA ownership transfer to the new operator, including database, schema, tables, sequences and routines. The scripts do not silently transfer ownership or repair arbitrary historic schemas.

## Fresh installation and automatic deployment job

The operator job and HTTP image must use the same reviewed release and numbered SQL files. Deployment must wait for a successful job exit before starting HTTP. A failed job blocks rollout; restarting HTTP cannot repair it. Keep HTTP writers stopped during an upgrade. The advisory lock serializes setup jobs, not normal business writes.

1. In a dedicated operator job, inject the protected `MIGRATION_DATABASE_URL` for the non-superuser database owner and explicitly set `DB_RUNTIME_ROLE` to the existing separate runtime role. Both are required. The scripts never fall back to HTTP `DATABASE_URL`, do not load `.env` files and reject command-line arguments. They neither create roles nor bootstrap application users.

```sh
# Repository, after npm run build --workspace apps/api:
DB_RUNTIME_ROLE=va_runtime node apps/api/dist/scripts/db-upgrade.js
# API image WORKDIR /app uses the same apps/api layout.
# The deployment secret manager supplies MIGRATION_DATABASE_URL.
```

The final success line is `database_upgrade_verified`. The job applies pending SQL files, seeds the required tenant/catalogs and cash account, installs reviewed runtime grants, and reads the committed migration ledger, initialization state and target-role ACLs back before releasing the lock. Migration and seed progress messages contain only asset names and counts, not application rows. Failures exit nonzero with `database_upgrade_failed`; driver errors and credentials are not printed. Inspect the reviewed schema/owner state through operator tools, not by enabling HTTP privileges.

Each migration and its ledger entry commit in one transaction. Required seeds and their initialization check share a separate transaction. The grant phase remains transactional: it revokes PUBLIC and runtime rights, installs explicit permissions, and verifies effective target-role ACLs before commit, then reads those committed ACLs again. A failure does not undo earlier committed migration files. A seed or grant failure rolls back its own phase and fails the job. Memberships, privilege-bearing runtime role attributes, unexpected owners and unsafe residual column/default grants remain rejected.

2. If this is the first installation, provision the first application owner using `auth/OPERATOR.md`. That stdin-only bootstrap is an operator action, not a signup endpoint or automatic startup task. A PostgreSQL role and an application owner are different identities.

3. End the operator job. Start a separate HTTP job with only runtime credentials in `DATABASE_URL`, `NODE_ENV=production`, and the normal application auth/configuration secrets. Do not pass `MIGRATION_DATABASE_URL` or an owner connection string to it.

```sh
# Repository layout; the HTTP environment was injected by its own secret scope.
NODE_ENV=production node apps/api/dist/src/main.js
# API image WORKDIR /app uses that same apps/api layout:
NODE_ENV=production node apps/api/dist/src/main.js
```

Keep the compiled operator scripts, migration SQL and seed assets packaged in the image. The production HTTP command only checks readiness; it does not run an upgrade.

GET `/health` must return `{"ok":true,"db":true}`. Test an authenticated business write, then inspect its stored row and audit events using runtime credentials. This is an operator acceptance requirement, not a claim that the reduced local test set verifies real password login and production-role startup.

## Compatibility commands

Existing callers may still run these separately with the injected owner `MIGRATION_DATABASE_URL`:

```sh
node apps/api/dist/scripts/db-migrate.js
DB_RUNTIME_ROLE=va_runtime node apps/api/dist/scripts/db-runtime-grants.js
# Repository tooling remains available:
npm run db:migrate --workspace apps/api
DB_RUNTIME_ROLE=va_runtime npm run db:grant-runtime --workspace apps/api
```

`db:migrate` migrates and initializes without requiring or applying a runtime role. Its final success line remains `database_migrated_and_initialized`; failure is `database_operator_migration_failed`. `db:grant-runtime` requires `DB_RUNTIME_ROLE`, a current migration ledger and initialization, and installs the grants without migrations or seeds. Success remains `database_runtime_grants_verified`; failure is `database_runtime_grants_failed`. Each command holds the shared setup lock only for its own invocation. Use the single `db-upgrade.js` entry for deployment so there is no unlocked gap between migration and grants.

## Upgrade and restore

1. Create and verify a backup under your own operating procedure. Stop the HTTP writers within the approved upgrade window. Upgrade the operator and runtime artifacts together.
2. Run `db-upgrade.js` with `MIGRATION_DATABASE_URL` and explicit `DB_RUNTIME_ROLE`. Already applied filenames remain unchanged. A migration failure rolls back that file and stops; do not mark it applied manually or retry a nontransient DDL failure without fixing its cause.
3. Review and update the explicit capability list when a new business feature needs access. New tables/functions receive no blanket runtime grants.
4. Only after the job succeeds, start the separate runtime job and verify health and business writes. Restarting HTTP is not a migration strategy.

For a restore, follow `common/audit-restore-contract.md` using the owner on an empty fully migrated target. Replay original audit rows before `journal_begin_restore`, retain all triggers, and verify source equality plus enumerated restore observations. Apply runtime grants afterward. A runtime connection cannot activate that helper or gain its capability by `SET vibe.restore='on'`.

## Retained workflow removals

Migration `0053_workflow_removal.sql` adds only `workflow_removals`, not fields on business rows. Archive metadata therefore does not change existing `to_jsonb` originals or snapshot hashes. Runtime receives SELECT, INSERT and UPDATE on this sidecar, never DELETE/TRUNCATE. The reviewed `va_workflow_*`, `va_remove_workflow_record` and `va_restore_workflow_record` invoker functions are listed in `db-privileges.ts`, including `va_workflow_invoice_issued(uuid,jsonb)` from `0054`. No SECURITY DEFINER function or new owner-only restore capability is introduced. The runtime's bank-workflow recovery function is distinct from the forbidden `journal_begin_restore(text)` helper.

Database guards validate eligibility under the tenant journal lock, retain the full original row in audited markers, protect archived rows and nested contents against changes, and reject unknown or unreadable foreign-key dependencies. Draft bank withdrawal detaches active draft children rather than deleting them. Only an imported draft bank head can be explicitly restored, with timestamps and audit retained. A restored identity is never replaced by a new duplicate import.

Original files remain available through the existing download. Existing evidence links to archived documents remain valid, including generated posting evidence. Archive state is not an integrity failure. The API rejects new manual assignment to removed working records. Exact authenticated backup restore inserts markers after the complete business graph and before period locks; original audit events and archive timestamps are preserved, with normal restore observations. Public Dev grants must not be changed for verification.

## Why some UPDATE grants remain

Draft purge also grants DELETE on `booking_evidence`. This is not an ordinary
evidence-editing capability: migration `0058_draft_evidence_purge.sql` requires
the exact tenant/draft purge context and the complete existing purge admission.
A deferred constraint checks that the draft is actually gone and its purge
audit exists before commit. Standalone evidence deletion, every evidence UPDATE,
and deletion of posted/reversed/archived or otherwise protected sources remain
rejected. Each deleted draft-evidence row is retained in a new `booking_evidence.db.delete`
audit before-image with hash and size of its document, not the file; earlier audit
events and original documents remain unchanged. Existing backup export includes these audit rows.
No FK, restore permission, or general immutable-row guard is removed.

The runtime appends to `stored_files` and never changes or deletes a row there. Emptying
the file copies of older versions is the job of `files-move` with the operator role.

PostgreSQL requires UPDATE permission for existing `SELECT ... FOR UPDATE/FOR SHARE` statements and for the closing source table SHARE locks. The runtime therefore needs UPDATE on `tenants`, `asset_categories`, `asset_depreciations`, `asset_disposals`, `invoice_corrections`, `booking_evidence` and `booking_capture_policies`, in addition to ordinarily mutable business tables. Immutable accounting rows still have their existing database guards. The global asset catalog and tenant rows are not claimed to be immutable against stolen database credentials. The runtime receives no INSERT or DELETE on those two global tables. Removing these lock-required grants without changing the actual business SQL breaks documents/import/auth locking, asset creation and closing preparation.

Audit triggers and application audit writers run with invoker privileges. They require INSERT on `audit_events` and EXECUTE on specifically listed helper functions. Trigger invocation itself does not require a runtime grant on each trigger routine. The grant step does not convert triggers to SECURITY DEFINER and does not introduce privileged functions or cryptographic infrastructure.

Tax-supplement drafts receive SELECT, INSERT and UPDATE for versioned edits and
finalization. Their retained command table receives only SELECT and INSERT.
Neither table receives DELETE or TRUNCATE. The existing supplement archive and
delivery tables retain their SELECT/INSERT capabilities. Both new tables are
required by the same runtime catalog/ACL readiness check; no boot-time grants
or second readiness mechanism are introduced.

Retained closing and filing removals also lock their original roots with `SELECT ... FOR UPDATE`. `closing_records` and `filing_records` therefore use SELECT, INSERT and UPDATE, with no DELETE. Their immutable triggers still reject ordinary row UPDATEs. Archive markers do not change the roots, snapshots, hashes or events.

## Expected negative results

Run local destructive probes only inside a fresh verification-owned schema in the existing `vibeaccounting_dev` on loopback port 55436. Do not create another database or change database or `public` ACLs. Close the separate ephemeral LOGIN connections, drop only the owned schema and role, and read back their absence. The general automated privilege matrix has been removed; these expected results remain requirements, not complete current test coverage.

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
| SET LOCAL vibe.restore='on' then attempt restore-only archive state | `journal_restore_allowed()` stays false; live guards replace supplied archive timestamps and original-state claims. The removed legacy lifecycle is not a current restore probe. |
| GRANT TRUNCATE ON bookings TO itself | PostgreSQL may only warn; readback must still show no TRUNCATE privilege |

## Protected history is not authenticated provenance

Existing posted/source rows and existing audit rows resist runtime UPDATE, DELETE, TRUNCATE and disabled-trigger/restore bypasses under the verified grants. That does not make a compromised database login harmless. The runtime can still perform allowed business mutations, read data across application tenants at the database layer, create identity/session records, set application-attribution GUCs and append audit rows with claimed actors, reasons or action labels. An appended `restore.*` label is not proof that the restricted restore helper ran. Authenticated HTTP guards are not a boundary against direct SQL using stolen runtime credentials.

A runtime INSERT permission does not authenticate an appended actor claim. There is no signing service, external witness or independent administrator audit chain here. Separate DBA logging, credential incident response, backup retention, tenant isolation policy, encryption and production deployment verification remain operator responsibilities.

## Verification

The remaining application suites are not an execution test for compiled operator programs, a complete startup/upgrade matrix, password authentication, PG17 MAINTAIN privileges or deployed role separation. Database verification may use only the existing `vibeaccounting_dev`, without creating another database or changing its public grants. The current command and limits are in `../../../../AGENTS.md` and `../../../../docs/CONTRACT.md`. Typecheck, lint and build do not establish database execution or deployment acceptance.

The local retained-removal check uses a separate non-owner LOGIN, not owner `SET ROLE`, and imports the exact runtime capabilities into a fully migrated private schema. Its scope is private-schema equivalence, not production startup. Ambient database PUBLIC TEMP remains unchanged and makes the real `assertRuntimeRole` fail with `database_owner_create_or_temp`. Application identity is synthetic; trust authentication and direct service calls do not verify HTTP authorization or production credentials.

Migration `0055_workflow_consumers.sql` aligns the current closing source-hash projection with the API, including `tax_model_version` and `tax_rule_version`. New preparation and approval require the current calculator/tax version tuple; historical snapshots remain readable, and exact restricted restore preserves their original hash projection. The private-schema non-owner check now creates a closing through the real service before exercising removal and the independent immutable UPDATE and DELETE restrictions. Actual ExportService backup replay also preserves a service-created closing successor and its archived predecessor. This replaces the earlier SQL-compatible fixture workaround, not the production-startup and authentication limits above.

The same additive migration excludes removed drafts from live closing sources, allows only the validated self-FK `replaces_id` ancestry of closing/filing roots, and rejects new template JSON references to archived articles. It preserves routine OIDs, ACLs, fixed search paths and existing triggers. No new runtime function capability is required; a drifted prior routine body aborts the migration instead of silently widening its changes.

Packaging requires the existing `db:migrate = tsx scripts/db-migrate.ts` and `db:grant-runtime = tsx scripts/db-runtime-grants.ts`, the compiled `db-upgrade.js`, compatibility scripts and `db-privileges.js`, and the full `dist`, seed and numbered SQL assets in the API image. Deployment automation must inject owner credentials only into the upgrade job and gate HTTP startup on its successful exit. The obsolete `scripts/migrate.ts` compatibility entry must not call the HTTP lifecycle to perform operator work.
