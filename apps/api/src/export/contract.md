# GoBD-Z3-Export

## Implemented contract

`GET /v1/export/z3` returns the complete tenant dataset for the auditor
(JSON bundle: data description, master data incl. history, journal,
audit events, relationships, original documents and issued files as base64,
manifest with SHA-256). Tenant isolation, actual global catalogs and auth exclusions
hold. The complete reviewed business-table set is `BACKUP_TABLE_ORDER`.
Missing required tables and newly discovered tables fail closed. `quotes`
and `quote_items` are not actual tables; quotes are rows of `invoices`
and `invoice_items`. The ledger must exactly match the hashes and timestamps
of either the historical chain or the fresh baseline plus its shared historical
suffix. Partial, unknown, mixed and future lineages fail closed. The manifest
records `migration_lineage`, `migration_journal` and lineage-specific
`migrations_version`; schema SQL comes only from that recognized lineage.

The allowlist includes `booking_evidence`, `booking_capture_policies`,
`invoice_refunds`, `closing_records`, `closing_sources`,
`closing_documents`, `closing_events`, `closing_items`, `closing_item_links`,
`closing_inputs`, `closing_submissions`, the legal form tables of
`src/db/legal-forms.ts` and `asset_disposals`. All actual
columns, composite FK component positions and deferrable relationships
come from PostgreSQL metadata. Z3 `bundle.beziehungen` carries the FK
set. Frozen refund allocations, disposal plans/snapshots, filing and
closing snapshots, copied closing originals and finalized
invoice/correction PDF/XML fields are data, never rebuilt during export.

### Exact flags and metadata

- Z3 `format = 'vibeaccounting-gobd-z3/2'` with `tax_model_version='datev-v1'`,
  `tax_rule_version='datev-v1-2026.1'`; its manifest hashes every
  non-manifest bundle part. `bundle.audit.entity_links` documents masterdata
  root IDs and contact-child parent IDs. Deleted historical entities are not
  represented as guaranteed live FKs.
- `bundle.audit.source_provenance` enumerates sorted original booking
  baseline IDs, actual `booking.db.insert` capture-event IDs and earlier
  `restore.*` observation IDs. These are retained source IDs, not inferred
  history. Baseline and restore observations never establish original
  capture time.
- Closing snapshots retain their producer flags unchanged, including
  `completed_hgb:false`, `submission_ready:false` and `taxonomy:null`.
  `approved_preparation` is an attributed preparation review, not legal
  completion or transmission.

All new tax fields, nulls and `tax_source_booking_id` are exported from
actual columns, with the tenant-composite relationship and unchanged audit
snapshots. `manual` sources contain net amounts; `manual-tax` rows are
physical journal pairs and retain their source ID. No report synthesizes
additional VAT legs.

Missing tax-model columns, removed lifecycle values and older financial
rows fail with `incompatible_tax_model`. See
`../common/audit-restore-contract.md` for the operator boundary: there is
no SQL-upload/backup-import HTTP endpoint.

Columns added by migration 0067 are exported unchanged like every other
column: `documents.counterparty`, `documents.total_amount` (scale 10000,
in `documents.currency`), `documents.currency`, `bookings.rationale`,
`contacts.idempotency_key` and `articles.idempotency_key`. `FIELD_MEANINGS`
in `export-backup.ts` adds their business meaning to the Z3 field
description. Idempotency keys are deliberately kept, not excluded: a
restore replays them value for value, so a repeated create request after a
restore still returns the same contact or product and the partial unique
indexes stay consistent. Older bundles without these columns remain
readable; the format ID stays `vibeaccounting-gobd-z3/2` because the change
is additive and no existing field changes meaning.

Original documents and issued files are read from the document storage and
remain byte-identical base64 parts with lengths and SHA-256. The export stops
if a file is missing or does not match its hash. Rows name files by hash;
file columns of older versions are empty after `files-move`. Auth accounts/sessions/tokens are excluded.

## Verification scope

### Banking extension

The export includes `bank_connections`, `bank_account_links`,
`bank_sync_runs`, `bank_sources` and `bank_transactions` through the
explicit column allowlist in `banking-export.ts`. Connection login IDs,
bank parameters, selected TAN method/media, config/client objects and
unknown future fields are never selected. JSON field descriptions omit
those access columns too. Banking audit snapshots retain event IDs and
financial data but omit nested access keys. This is a deliberate
access-data projection, not a claim that credential-bearing snapshots are
reproduced byte-for-byte.

`banking-backup.pg.spec.ts` exercises the actual document transaction API,
evidence insertion, rollback, source retention and secret-free Z3 export on
the exact approved local database. It does not contact a bank or test
production R2 services.

## Technical writer and external scope

Actual tax transmission remains excluded by the user. No operational backup
scheduling, encrypted offsite retention, key recovery, deployed
runtime/owner credential separation, production restore drill, legal
approval or global release is claimed by these tests.
