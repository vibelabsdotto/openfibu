# Backup, Z3 and restricted restore integration

## Implemented contract

`GET /v1/export/backup` and `GET /v1/export/z3` retain tenant isolation, actual global catalogs and auth exclusions. The complete reviewed business-table set is `BACKUP_TABLE_ORDER`. Both missing required tables and newly discovered tables fail closed. `quotes` and `quote_items` are not actual tables; quotes are rows of `invoices` and `invoice_items`. Both formats reject a mismatch between applied migration names and available migration files.

The allowlist includes `booking_evidence`, `booking_capture_policies`, `invoice_refunds`, `closing_records`, `closing_sources`, `closing_documents`, `closing_events` and `asset_disposals`. Masterdata migration 0024 adds no new table. Its nine audited entities remain included with their complete source history. All actual columns, composite FK component positions and deferrable relationships come from PostgreSQL metadata. Backup `manifest.relationships` and Z3 `bundle.beziehungen` carry the same FK set. Frozen refund allocations, disposal plans/snapshots, filing and closing snapshots, copied closing originals and finalized invoice/correction PDF/XML fields are data, never rebuilt during export.

### Exact flags and metadata

- `manifest.schema = 'vibeaccounting-backup/1'`.
- `manifest.backup_id` identifies this backup using a fresh UUID.
- `manifest.source_provenance` enumerates sorted original booking baseline IDs, actual `booking.db.insert` capture-event IDs and earlier `restore.*` observation IDs. Z3 exposes the same classification in `bundle.audit.source_provenance` and its manifest. These are retained source IDs, not inferred history. Baseline and restore observations never establish original capture time.
- `manifest.restore_audit.actor = 'current_user'` explicitly means the actual database role executing the restore, not the exporting HTTP user's identity.
- `manifest.restore_audit.reason = 'restore:<backup_id>; Fresh tenant backup replay with preserved source history'`.
- `manifest.restore_audit.source_events` is the exact source `audit_events` row count, including observations of any earlier restore.
- `manifest.restore_audit.observation_counts` enumerates each allowed `restore.<entity>.db.insert` count. It also includes `restore.number_range.allocate`, zero when the original ordinary reservation is reusable. An older high-water mark without that reservation generates a separately counted allocation observation.
- `rowCounts` and `manifest.row_counts` describe source rows. Restored audit total is source events plus the sum of expected observation counts, never simple whole-table source equality.
- Z3 `format = 'vibeaccounting-gobd-z3/1'`; its manifest hashes every non-manifest bundle part. `bundle.audit.entity_links` documents masterdata root IDs and contact-child parent IDs. Deleted historical entities are not represented as guaranteed live FKs.
- Closing snapshots retain their producer flags unchanged, including `completed_hgb:false`, `submission_ready:false` and `taxonomy:null`. `approved_preparation` is an attributed preparation review, not legal completion or transmission.

## Execution order

Run `body` only in an empty PostgreSQL database with the table-owning migration/restore principal. The body creates all source migration structures and starts a single READ COMMITTED transaction. Foreign keys remain active; only declared deferrable constraints are deferred to commit.

1. Replay the selected tenant, then every source audit row with original ID and complete original values. No restore label is applied to imported rows.
2. Execute `SELECT set_config('vibe.actor', current_user, true)` and the restricted `journal_begin_restore(reason)` helper from migration 0020.
3. Restore business rows in FK order. The audit prerequisite applies to every business table, including masterdata, filings and deterministic asset writers. Restore `chart_of_accounts` before capture policies, whose UUID-array account references have an insert guard rather than a catalog FK. Restore documents, bookings and booking-document links before booking evidence. Both new tables precede closing assessments. Their restore observations are explicitly counted as `restore.booking_evidence.db.insert` and `restore.booking_capture_policy.db.insert`.
4. Insert invoice parents temporarily as draft, insert their items, then restore the exact final status. Refund guards run after this status restoration. This does not disable any original, posting, item or audit trigger.
5. Replay each filing version together with its source links and ordered events. Replay closing records by version with their source links, copied documents and events.
6. Restore accounting period locks last, then commit. Deferred source-set and producer-cycle guards run normally. The capability, actor and reason are transaction-local.

Original documents remain byte-identical base64 parts with lengths and SHA-256. Copied `closing_documents.content_base64` and `booking_evidence.content_base64` stay in their immutable tables. Evidence retains the exact booking snapshot, original hash/length, reviewer, reason, kind, no-input-VAT declaration and timestamp. Policies retain all historical versions and their original owner/timestamp. PostgreSQL verifies evidence bytes, document identity and same-tenant links even in restricted restore mode. Restoring to a different upload volume is an explicit operator procedure; the exporter does not silently mutate retained source paths or rewrite protected document rows. Auth accounts/sessions/tokens are empty and must be provisioned separately.

## Verification and current blocker

Run the parent-provided isolated gate:

```sh
node .hermes/scripts/script-closure-gates.cjs --testPathPattern=export
```

`restore-proof.testing.ts` independently enumerates expected audit producers. It reads original source IDs back exactly, compares complete PostgreSQL text rows for every business table, compares every extra event's entity, actor, reason and before/after snapshot, checks exact action counts and total count, and detects unknown extra actions. The workflow suite re-exports a restored database and repeats the proof, preserving prior restore observations as original source history. The runtime proof uses a real NOINHERIT non-owner role, direct helper denial, forged GUCs, a full-schema TEMP bookings shadow and rejected legacy insertion. It checks capability reset before any explicit reset command, then verifies a normal post-restore audit action.

The prior complete stable green gate before adding the real invoiced-sale case is `.hermes/reports/evidence/closure-2026-09-05/gates/0e72a10482424218abc84eea3743afab/summary.json`: 52 passed, zero failed, zero skipped, no source changes during execution. Its `export-workflow-proof.json` contains the exact source ID sets and all observations for two successive restores. That fixture covers real HTTP mixed-rate credit/refunds including overpayment, actual annual depreciation and scrapping, versioned filings/closing rejections, masterdata service history, originals and auth exclusions. A separate legacy fixture covers explicit legacy restore and number-allocation observations.

The evidence-specific suite `booking-evidence-export.pg.spec.ts` is independent of the sale producer so that an unrelated producer failure cannot mask evidence recovery. It requires isolated PostgreSQL and actual AuthGuard HTTP. The source includes a genuinely pre-0013 booking; migration 0013 creates its baseline. Reviews added later remain dated additions. The suite proves all three review kinds, two policy versions, four exact review rows, four links, two original files, exact source audit replay and two consecutive fresh restores. It also rejects an in-place repeat, changed/missing files, foreign HTTP evidence, altered embedded bytes, foreign replay document IDs and foreign policy-array accounts. Failed replay leaves no target tables. A real non-owner role cannot activate restore, forge settings, evade the guard with a TEMP shadow or mutate retained evidence/policies. The evidence file is emitted only after all preceding proof assertions succeeded.

Stable evidence-only gate: `.hermes/reports/evidence/closure-2026-09-05/gates/17f42fdf95044092a4e085de38b960ab/summary.json`, six passed, zero failed/skipped, no source drift. The later full owned gate is `.hermes/reports/evidence/closure-2026-09-05/gates/d2a1705a18f94c5fb64c4ddf1cdeff77/summary.json`, 54 passed, four failed, zero skipped. Its only source drift was parent-owned `database/schema.ts`; none of the export files changed during the run. Its `booking-evidence-export-proof.json` records the source manifest, full audit ID sets, snapshots and controls. The evidence restore retained 21 source audit events and added exactly 18 observations, giving 39; the second restore retained those 39 and added another 18, giving 57. Both original files were 117 bytes and compared byte-for-byte, with their per-file hashes in the proof. Synthetic scanner metadata is explicitly fixture-only, not an AV-engine proof.

API typecheck, scoped export ESLint and API build passed. The build verifier checked 26 production artifacts. The combined producer suite still has an external producer blocker, so these results are not an all-workflow release claim.

**Current candidate is not fully green.** The added real invoiced-sale test is intentionally kept as a required success assertion. The actual invoice producer uses `DEBTOR_ACCOUNT_NUMBER = '10000'` in `invoices/invoice-math.ts`. The latest `0023_asset_disposals.sql` sale-source guard requires `rev.coa_id` to resolve to account `1200`. The real HTTP call returns `409 asset_disposal_sale_evidence_invalid`. The exporter must not alter immutable invoice postings, fabricate a sale source or weaken the assertion. The invoice/disposal producer owners must reconcile the supported account mapping, then rerun all export tests with all migrations. The additional approved-preparation restore case follows the sale fixture and has not yet executed successfully on this candidate.

This blocker is separate from the demonstrated scrapping/refund/filing/closing-rejection restores. An older green report must not be described as verification of the added sale and approved-preparation cases.

## Technical writer and external scope

`GET /v1/export/datev` remains blocked with `409`, `error:'datev_mapping_not_verified'`. The technical DATEV writer is **disabled/unverified**, not complete and not accepted. Retained low-level CSV helpers do not establish a trustworthy EXTF writer. This lane has no reviewed replacement field mapping, automatic-tax-account policy, reversal mapping or genuine DATEV import acceptance evidence. Endpoint refusal is only a fail-closed regression test, never DATEV success evidence.

Actual tax transmission remains excluded by the user. External DATEV acceptance stays open. No operational backup scheduling, encrypted offsite retention, key recovery, deployed runtime/owner credential separation, production restore drill, legal approval or global release is claimed by these tests.
