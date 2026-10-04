# Restricted restore and audit contract

The restricted restore mechanism originates in `drizzle/0020_core_followup.sql`; the current tax-model constraints also apply. This file describes the exporter integration contract.

## Tax-model cutover

Current packages declare `manifest.schema='vibeaccounting-backup/2'`, `tax_model_version='datev-v1'` and `tax_rule_version='datev-v1-2026.1'`. Before any replay, reject older financial packages with `incompatible_tax_model`. Do not restamp missing fields, convert null rates to zero, map historical categories or translate capital decisions into new tax cases.

The exporter checks the actual booking-column set even when it is empty. It validates every booking before emitting backup or Z3 data. The SQL statement builder repeats the row check and rejects unequal column sets rather than silently dropping fields. Generated `data.sql` starts with a target-schema preflight before its first INSERT. Full replay remains one transaction with constraints, audit history and original bytes intact.

There is no HTTP backup-import endpoint or general SQL-upload executor. Historical self-contained SQL dumps are not input to the current application. An operator must inspect their manifest before executing anything, use the matching old application in an isolated environment for historical inspection, and never run an old dump into the current schema. A new-model replay drill has not been run under this task's no-test/no-database restriction.

## Required order on one client

1. Create an empty target and apply all numbered migrations with constraints and triggers enabled. Use the table-owning migration/restore principal, not the runtime principal.
2. Begin the restore transaction. Insert the source tenant and prerequisite un-audited identity rows as necessary.
3. Replay every original `audit_events` row with its exact ID and all original values. Do this **before** enabling restore mode. A previous restore's observation events, if present in the source, are also original source data and must be replayed unchanged.
4. Execute `SELECT journal_begin_restore('restore:<backup identifier>; <reviewed reason>')`. The nonempty reason must identify this restore. Public execution is revoked. The function requires actual current-role membership in the `bookings` table-owner role. A runtime role cannot activate it by setting a custom GUC. Runtime credentials must not inherit table ownership.
5. Insert business data in FK/guard-compatible order. All existing business constraints still apply. Only `draft`, `posted` and `reversed` are accepted. Restore mode does not admit a removed lifecycle value or an older tax model. Every newly generated audit row receives a fresh UUID in the central BEFORE INSERT trigger, including deterministic `INSERT ... ON CONFLICT DO NOTHING` writers. This happens only after restore activation, never while importing original audit rows. Every newly generated audit row, including filings or assets whose triggers do not call `journal_row_audit`, receives `action = 'restore.' + original_generated_action`, the supplied restore reason, and the restore actor from transaction-local `vibe.actor`, otherwise the actual database role. The generated before/after snapshots and timestamps remain present.
6. Commit. The restore flag, reason and actor are transaction-local and reset. All subsequent normal writes produce ordinary events. On any failure, roll back the entire restore transaction.

The helper does not disable triggers, permit posted-row UPDATE/DELETE, waive closed periods, or bypass invoice-item guards. Restore accounting periods after bookings. The exporter remains responsible for invoice-item ordering and whole-business-object restoration under the existing immutable-original rules.

Tax-supplement working drafts and their commands are part of the same business
graph. Restore `invoice_tax_supplements` before
`invoice_tax_supplement_drafts`, then restore
`invoice_tax_supplement_draft_commands`. Preserve the exact original number,
date and PDF hash, draft status/version, finalized supplement ID, command
request/outcome JSON and actor/timestamps. Do not finalize drafts, regenerate
PDFs or replay commands as new application actions during restore. Validate
the tenant/invoice/draft relationships and any finalized supplement link
against the restored rows through their composite FKs, then compare every
restored field with its source. The current API has no general restore writer
or draft-specific replay validator; this remains an operator validation
requirement, not a completed restore drill.

## Mandatory proof

- Compare every non-audit business table's restored rows with the source, including values and relationships, not only counts.
- Capture the complete source audit ID set before restore. Read those exact IDs back from the target and compare every field. No source audit event may be missing, changed or duplicated.
- Compute extras as target IDs minus source IDs. Every extra must have an allowed, explicitly enumerated `restore.*` action, the exact restore reason and restore actor, a real target entity, and an expected before/after snapshot. Prove the exact extra count per originating audited table/action. Do not accept an arbitrary number of prefixed rows or ignore the audit table.
- The target audit count must equal the source audit count plus the enumerated observation count. Original source events that already start with `restore.` remain in the source set and are not new observations.
- Check that normal application changes after commit no longer receive restore labels. Check that a least-privilege runtime role cannot call the helper or forge authorization through `SET vibe.restore='on'`.
- A restored number range may reuse an already imported original `number_range.allocate` reservation only when tenant, emitted kind/number, range ID and sequence match. Its row-insert restore observation still gets recorded. No number or audit event is silently discarded.

The general export/replay and runtime-role suites have been removed under the approved test reduction. `../bookings/capital-classification-http.pg.spec.ts` retains a particular capital replay, source-row equality, restore-observation and restricted-role case. It does not establish restoration of every business data type or the complete operator privilege matrix above. The current verification scope and database restrictions are defined in `../../../../docs/CONTRACT.md`.

This does not establish deployed runtime/owner credential separation, independent database-administrator logging, an approved emergency procedure, or historical audit recovery before the original baseline migration. A role with arbitrary audit INSERT can still add misleading history; a table owner can replace functions or disable triggers. Restricted restore is not an audit anti-forgery mechanism.
