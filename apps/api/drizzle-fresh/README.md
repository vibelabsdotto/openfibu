# Fresh database bootstrap

`drizzle-fresh/0000_fresh.sql` is an explicit schema-only baseline through
`0064_dumb_db_drop_guards`. It preserves the installed schema, not merely the
current TypeScript model. Reconciliation of model constraints is a separate task.

The capture used the designated development database after its entire Drizzle
ledger matched all 60 historical file hashes and journal timestamps. `pg_dump`
used the same exported snapshot. Application data, both migration ledgers,
ownership, privileges and comments were excluded. The baseline contains 60
application tables, 662 columns, 60 functions, 42 audit triggers, 492 constraints
and 198 indexes. Constraint deferrability and routine bodies are preserved.
The only extension dependency is PostgreSQL's default `plpgsql` in `pg_catalog`.
No environment-specific extension, owner or runtime role is installed by SQL.

## Lineages and upgrades

- Historical installations retain their complete existing ledger. No ledger
  backfill, squash or baseline marker is written to them.
- Only an application-empty `public` schema with no Drizzle ledger may start the
  fresh lineage. Unknown tables, types, routines or other non-extension schema
  objects fail closed. An empty or malformed existing ledger also fails closed.
- The official Drizzle migrator applies the fresh baseline at journal timestamp
  `60`, then runs the historical migration directory. Its timestamp cutoff skips
  historical files through 0064 and applies only the newer suffix.
- Add all future migrations to `drizzle/` using the existing generator workflow.
  Do not append files to `drizzle-fresh/`, regenerate the baseline, or edit applied
  historical SQL. Journal timestamps must increase strictly beyond `60`.
- Startup, operator completion and Z3 export recognize exact ordered hash and
  timestamp pairs. Startup and export require the complete current lineage;
  only the operator permits an exact recognized prefix before migration.
- The retired `__vibeaccounting_migrations` table is optional on fresh installs.
  Historical installations retain its read-only runtime permission.

The explicit operator commands and advisory lock remain unchanged. Production
startup does not migrate. Local development retains its existing setup behavior.
Both migration directories and journals ship in Nest build assets and Docker.

## Verification without a second database

The bounded local scripts under `.hermes/scripts/` use only the existing
`vibeaccounting_dev` on loopback port 55436. No service is started.

- `verify-fresh-baseline.mjs` relocates every `public` reference to a randomly
  named transaction-local schema and rejects global DDL. Official Drizzle
  transaction commands become savepoints inside one outer rollback. It compares
  the restored catalog against the live catalog, exercises an audit trigger,
  checks repeated migration and temporary suffix application, then compares live
  catalog, data, ledger and sequence fingerprints after rollback.
- `verify-migration-lineages.cjs` exercises the compiled production migration
  runner, startup validator and export file selector. SQL is relocated at the
  query boundary so Drizzle records the original artifact hashes. The historical
  suffix check reads the real historical ledger and unions it with a separate
  isolated ledger written only by Drizzle. It never writes public history.
  Both paths apply a temporary timestamp-61 suffix and rerun as no-ops. Unknown
  schema objects, edited timestamps, missing, duplicated, reordered and mixed
  histories are rejected. Temporary SQL never enters checked-in history.

These scripts roll back their own objects and do not migrate, seed or grant
privileges on the live application schema. A real deployment still requires its
normal operator role and separate runtime role. Create a backup only when Max explicitly requests that backup; a deployment or migration request is not backup approval.
