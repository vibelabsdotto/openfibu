# Backup, Z3 and restricted restore integration

## Implemented contract

`GET /v1/export/backup` and `GET /v1/export/z3` retain tenant isolation, actual global catalogs and auth exclusions. The complete reviewed business-table set is `BACKUP_TABLE_ORDER`. Both missing required tables and newly discovered tables fail closed. `quotes` and `quote_items` are not actual tables; quotes are rows of `invoices` and `invoice_items`. Both formats reject a mismatch between applied migration names and available migration files.

The allowlist includes `booking_evidence`, `booking_capture_policies`, `invoice_refunds`, `closing_records`, `closing_sources`, `closing_documents`, `closing_events` and `asset_disposals`. Masterdata migration 0024 adds no new table. Its nine audited entities remain included with their complete source history. All actual columns, composite FK component positions and deferrable relationships come from PostgreSQL metadata. Backup `manifest.relationships` and Z3 `bundle.beziehungen` carry the same FK set. Frozen refund allocations, disposal plans/snapshots, filing and closing snapshots, copied closing originals and finalized invoice/correction PDF/XML fields are data, never rebuilt during export.

### Exact flags and metadata

- `manifest.schema = 'vibeaccounting-backup/2'`, `tax_model_version='datev-v1'`, `tax_rule_version='datev-v1-2026.1'`.
- `manifest.backup_id` identifies this backup using a fresh UUID.
- `manifest.source_provenance` enumerates sorted original booking baseline IDs, actual `booking.db.insert` capture-event IDs and earlier `restore.*` observation IDs. Z3 exposes the same classification in `bundle.audit.source_provenance` and its manifest. These are retained source IDs, not inferred history. Baseline and restore observations never establish original capture time.
- `manifest.restore_audit.actor = 'current_user'` explicitly means the actual database role executing the restore, not the exporting HTTP user's identity.
- `manifest.restore_audit.reason = 'restore:<backup_id>; Fresh tenant backup replay with preserved source history'`.
- `manifest.restore_audit.source_events` is the exact source `audit_events` row count, including observations of any earlier restore.
- `manifest.restore_audit.observation_counts` enumerates each allowed `restore.<entity>.db.insert` count. It also includes `restore.number_range.allocate`, zero when the original ordinary reservation is reusable. An older high-water mark without that reservation generates a separately counted allocation observation.
- `rowCounts` and `manifest.row_counts` describe source rows. Restored audit total is source events plus the sum of expected observation counts, never simple whole-table source equality.
- Z3 `format = 'vibeaccounting-gobd-z3/2'` with the same tax-model/rule stamps; its manifest hashes every non-manifest bundle part. `bundle.audit.entity_links` documents masterdata root IDs and contact-child parent IDs. Deleted historical entities are not represented as guaranteed live FKs.
- Closing snapshots retain their producer flags unchanged, including `completed_hgb:false`, `submission_ready:false` and `taxonomy:null`. `approved_preparation` is an attributed preparation review, not legal completion or transmission.

All new tax fields, nulls and `tax_source_booking_id` are exported from actual columns, with the tenant-composite relationship and unchanged audit snapshots. `manual` sources contain net amounts; `manual-tax` rows are physical journal pairs and retain their source ID. No report or replay synthesizes additional VAT legs. WISO original keys, tax types and raw columns remain in their import audit event, separate from current tax context.

Missing tax-model columns, removed lifecycle values and older financial rows fail before replay SQL is generated with `incompatible_tax_model`. A target preflight is the first statement of `data.sql`. See `../common/audit-restore-contract.md` for the operator boundary: there is no SQL-upload/backup-import HTTP endpoint. Old self-contained dumps cannot be executed as current-model restores.

## Execution order

Run `body` only in an empty PostgreSQL database with the table-owning migration/restore principal. The body creates all source migration structures and starts a single READ COMMITTED transaction. Foreign keys remain active; only declared deferrable constraints are deferred to commit.

1. Replay the selected tenant, then every source audit row with original ID and complete original values. No restore label is applied to imported rows.
2. Execute `SELECT set_config('vibe.actor', current_user, true)` and the restricted `journal_begin_restore(reason)` helper from migration 0020.
3. Restore business rows in FK order. The audit prerequisite applies to every business table, including masterdata, filings and deterministic asset writers. Restore `chart_of_accounts` before capture policies, whose UUID-array account references have an insert guard rather than a catalog FK. Restore documents, bookings and booking-document links before booking evidence. Both new tables precede closing assessments. Their restore observations are explicitly counted as `restore.booking_evidence.db.insert` and `restore.booking_capture_policy.db.insert`.
4. Insert invoice parents temporarily as draft, insert their items, then restore the exact final status. Refund guards run after this status restoration. This does not disable any original, posting, item or audit trigger.
5. Replay each filing version together with its source links and ordered events. Replay closing records by version with their source links, copied documents and events.
6. Restore accounting period locks last, then commit. Deferred source-set and producer-cycle guards run normally. The capability, actor and reason are transaction-local.

Original documents remain byte-identical base64 parts with lengths and SHA-256. Copied `closing_documents.content_base64` and `booking_evidence.content_base64` stay in their immutable tables. Evidence retains the exact booking snapshot, original hash/length, reviewer, reason, kind, no-input-VAT declaration and timestamp. Policies retain all historical versions and their original owner/timestamp. PostgreSQL verifies evidence bytes, document identity and same-tenant links even in restricted restore mode. Restoring to a different upload volume is an explicit operator procedure; the exporter does not silently mutate retained source paths or rewrite protected document rows. Auth accounts/sessions/tokens are empty and must be provisioned separately.

## Verification scope

### Banking extension

Both exports include `bank_connections`, `bank_account_links`, `bank_sync_runs`, `bank_sources` and `bank_transactions` through the explicit column allowlist in `banking-export.ts`. Connection login IDs, bank parameters, selected TAN method/media, config/client objects and unknown future fields are never selected. JSON field descriptions omit those access columns too. Banking audit snapshots retain event IDs and financial data but omit nested access keys. This is a deliberate access-data projection, not a claim that credential-bearing snapshots are reproduced byte-for-byte.

SQL replay explicitly inserts connections with `status='disconnected'` and nullable access data set to SQL NULL, and links with `active=false`. It retains historical timestamps, balances, source IDs, exact decimal amounts, identities/fingerprints, bookings and original relations. Source rows are not updated. The original JSON export still describes historical status. Restore requires a new authenticated connection before any bank action.

Fallback dependencies put accounts/documents/connections before links, runs before sources, and sources plus bookings before transactions. The four row-audited Banking tables have explicit restore observation counts. Every source must reference a same-tenant bank-source document with matching format/hash; bank originals undergo bounded targeted content, byte-count and hash validation before export.

`banking-backup.pg.spec.ts` exercises the actual document transaction API, evidence insertion, rollback, source retention, secret-free SQL/JSON export and complete Banking restore into two random schemas on the exact approved local database. The independent restore oracle compares historical business rows with only the explicit disconnected/inactive access transformation, preserves source audit IDs and accounts for each restore observation. It does not contact a bank or test production R2 services.

`restore-proof.testing.ts` independently checks complete business rows, original audit IDs and separately counted restore observations. It remains test support, not part of the production build.

The general export, evidence replay and invoice integration suites have been removed under the approved test reduction. Only `../bookings/capital-classification-http.pg.spec.ts` retains a specific capital-classification replay with source equality and tamper rejection, using `restore-proof.testing.ts`. It does not establish full restore coverage for invoices, assets, closing records or every exported business type. The test scope is defined in `../../../../docs/CONTRACT.md`.

The retained capital suite creates its own temporary databases on the authorized Docker development PostgreSQL server. It must not restore into or change rights on the existing development database. Typecheck, lint, non-database tests and build are separate checks, not restore evidence.

## Technical writer and external scope

`GET /v1/export/datev` reads every journal candidate before role/status filtering and returns `409`, `error:'datev_export_blocked'` with per-source issues and the versioned reference mapping. Unknown cases, unsupported deduction combinations, unposted sources and technical components remain visible in the refusal. Manual taxable sources receive `datev_source_component_adapter_unsupported`: exporting a source through tax automation as well as its explicit tax pairs would double tax. When no source blocker applies, the endpoint still returns `datev_mapping_not_verified` because EXTF field mapping and actual DATEV acceptance are not approved. No CSV is emitted and no tax line is silently omitted.

Actual tax transmission remains excluded by the user. External DATEV acceptance stays open. No operational backup scheduling, encrypted offsite retention, key recovery, deployed runtime/owner credential separation, production restore drill, legal approval or global release is claimed by these tests.
