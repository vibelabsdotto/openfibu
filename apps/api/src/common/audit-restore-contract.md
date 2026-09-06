# Restricted restore and audit contract

Authoritative implementation is `drizzle/0020_core_followup.sql`. This file freezes the exporter integration contract. It supersedes the earlier `.db.restore_insert` note in `bookings/AUDIT.md`.

## Required order on one client

1. Create an empty target and apply all numbered migrations with constraints and triggers enabled. Use the table-owning migration/restore principal, not the runtime principal.
2. Begin the restore transaction. Insert the source tenant and prerequisite un-audited identity rows as necessary.
3. Replay every original `audit_events` row with its exact ID and all original values. Do this **before** enabling restore mode. A previous restore's observation events, if present in the source, are also original source data and must be replayed unchanged.
4. Execute `SELECT journal_begin_restore('restore:<backup identifier>; <reviewed reason>')`. The nonempty reason must identify this restore. Public execution is revoked. The function requires actual current-role membership in the `bookings` table-owner role. A runtime role cannot activate it by setting a custom GUC. Runtime credentials must not inherit table ownership.
5. Insert business data in FK/guard-compatible order. All existing business constraints still apply. `legacy` INSERT is allowed only through this explicit restricted capability. Every newly generated audit row receives a fresh UUID in the central BEFORE INSERT trigger, including deterministic `INSERT ... ON CONFLICT DO NOTHING` writers. This happens only after restore activation, never while importing original audit rows. Every newly generated audit row, including filings or assets whose triggers do not call `journal_row_audit`, receives `action = 'restore.' + original_generated_action`, the supplied restore reason, and the restore actor from transaction-local `vibe.actor`, otherwise the actual database role. The generated before/after snapshots and timestamps remain present.
6. Commit. The restore flag, reason and actor are transaction-local and reset. All subsequent normal writes produce ordinary events. On any failure, roll back the entire restore transaction.

The helper does not disable triggers, permit posted-row UPDATE/DELETE, waive closed periods, or bypass invoice-item guards. Restore accounting periods after bookings. The exporter remains responsible for invoice-item ordering and whole-business-object restoration under the existing immutable-original rules.

## Mandatory proof

- Compare every non-audit business table's restored rows with the source, including values and relationships, not only counts.
- Capture the complete source audit ID set before restore. Read those exact IDs back from the target and compare every field. No source audit event may be missing, changed or duplicated.
- Compute extras as target IDs minus source IDs. Every extra must have an allowed, explicitly enumerated `restore.*` action, the exact restore reason and restore actor, a real target entity, and an expected before/after snapshot. Prove the exact extra count per originating audited table/action. Do not accept an arbitrary number of prefixed rows or ignore the audit table.
- The target audit count must equal the source audit count plus the enumerated observation count. Original source events that already start with `restore.` remain in the source set and are not new observations.
- Check that normal application changes after commit no longer receive restore labels. Check that a least-privilege runtime role cannot call the helper or forge authorization through `SET vibe.restore='on'`.
- A restored number range may reuse an already imported original `number_range.allocate` reservation only when tenant, emitted kind/number, range ID and sequence match. Its row-insert restore observation still gets recorded. No number or audit event is silently discarded.

`bookings-postgres.spec.ts` covers exact preservation of existing source audit rows, a restored full-row snapshot, central labelling of a non-core audit writer, legacy capability checks, transaction reset, and runtime role denial. Parent/export owns fresh backup replay with exact whole-database equality and enumerated observation proof.

This does not establish deployed runtime/owner credential separation, independent database-administrator logging, an approved emergency procedure, or historical audit recovery before the original baseline migration.
