# Annual-close preparation contract v1

Frozen integration contract for API, Web, CLI and export. This is an owner-reviewed preparation package, never a completed HGB annual account, E-Bilanz, taxonomy filing or transmission receipt.

## HTTP

- `GET /v1/closings?page=1&limit=25&year=2025` returns `{data,total,page,limit}`. Optional year, limit 1–100.
- `GET /v1/closings/:id` returns the immutable package and its events.
- `POST /v1/closings` accepts `{year,reason,replaces_id?,decisions?:ClosingDecision[]}`. Year 1900–9998. Supported periods are calendar years only, not an inferred company fact. The `fiscal_basis` original must confirm this before approval. Future/incomplete years may be prepared but never approved.
- `POST /v1/closings/:id/events` accepts `{type:'approved_preparation'|'rejected',document_id,reference,note}`. One terminal owner declaration per version. Approval requires the current version, unchanged live source fingerprint, all required decisions, valid originals and no calculator blockers. Rejection records an owner decision without claiming correctness. A correction creates a new version referring to the immediate predecessor.
- `GET /v1/closings/:id/documents/:documentId` returns the frozen original bytes from the package, not a regenerated document. Event evidence is included.

Writes require owner role and, for tokens, both write/admin scopes. Reads require read scope. Authentication is the application's real global guard. Cross-tenant identifiers return 404. DTO unknown properties are rejected. No PATCH, DELETE or automatic journal postings.

## Decisions

Each decision is `{kind,document_id,note,amount?}`. No duplicate kinds. Every supplied original must exist in the same tenant, be non-quarantined and hash/length match readable bytes. Originals are copied into immutable `closing_documents`, with SHA-256, byte length and source metadata. `amount` is a safe integer in SCALE=4 minor units, not EUR text.

Required kinds:

- `fiscal_basis`: original governing the calendar fiscal year and entity. No fabricated foundation, tax-office or shareholder facts.
- `opening`: review of the actual opening trial balance immediately before January 1, including opening journal evidence. `amount` must equal opening debit total.
- `carryforward`: review of the proposed next-year balance-account carryforward from the actual ending trial balance. `amount` must equal ending balance-sheet assets. This proposal is not a posting and never doubles already cumulative ledger balances.
- `result`: documented proposal for result appropriation. `amount` must equal the current-year calculated result. No distribution authorization is inferred.
- `reserve`: documented review of §5a reserve proposal. `amount` must equal the actual reserve calculator amount. It remains an unposted proposal.
- `notes`: archived prepared notes or documented applicable disclosure assessment.
- `tax_reconciliation`: archived reviewed commercial-to-tax reconciliation. A document does not prove a validated taxonomy or electronic tax balance.
- `reconciliations`: documented bank, receivable/payable, tax and clearing review. This declaration cannot override any machine-detected difference.

Missing/mismatched decisions are blockers, not mutable checkboxes. Supply corrected decisions in a new package version. Unsupported/non-calendar fiscal periods require further implementation, not a false approval.

## Response

Package fields: `id,tenant_id,year,version,replaces_id,reason,created_by,created_at,snapshot,snapshot_hash,source_hash,status,events,source_booking_ids,documents`.

`status` is `prepared`, `approved_preparation` or `rejected`. Snapshot contains `artifact_type:'annual-close-preparation'`, `submission_ready:false`, `completed_hgb:false`, `taxonomy:null`, `year`, actual `opening_trial_balance`, `trial_balance`, `balance_sheet`, `income_statement`, `reserve`, `asset_register`, unposted `carryforward`, captured `mapping`, complete `sources`, `source_evidence`, frozen `originals` manifest, `decisions`, `blocking_issues` and `remaining_requirements`. Each blocker is `{code,action,ids?:string[]}`. Source hash covers the calculator version, tenant, year, all relevant journal rows, account mappings, assets, posted depreciation/disposal sources, invoice/items/correction originals and original link metadata. `sources.invoices` and `sources.invoice_corrections` retain actual frozen PDF base64/XML and hashes. `source_evidence` maps each journal ID to copied document IDs, a verified invoice original, or the frozen asset plan plus evidenced acquisition. A receipt/payment still needs its actual bank/cash original; an invoice is not proof of payment. Snapshot hash covers the complete immutable JSON using recursively key-sorted canonical JSON. Hashes are lowercase SHA-256.

Approval is a review of this precise preparation package. It neither locks periods nor posts openings, closings, reserves or distributions. Statements made by the owner are attributable declarations, not machine verification of legal sufficiency.

## Booking evidence and capture integration

The additive `snapshot.booking_capture` object contains `policy,policies,reviews,items,total,blocking_issues,bookings,approval_blocking_ids`. `policies` retains the tenant's append-only policy history. `reviews` retains dated review metadata, original digests, financial snapshots, reasons and actors, without duplicating `content_base64`. `bookings` captures the complete relevant financial rows, including raw bank captures not present in `snapshot.sources`. `approval_blocking_ids` comes from the shared SQL capture guard. Referenced originals are copied into the normal immutable package archive. `source_evidence` also records each journal source's `evidence_status` and `evidence_review_ids`.

Controls come from the production `bookingControls` function on the same transaction executor. Relevant rows include all business dates through the calendar-year end, unresolved prior-year sources because the trial balance is cumulative, raw bank captures and current journal rows whose original capture date differs. Future-only rows and foreign tenants are excluded. Policy and evidence history, stable control items and their blockers participate in `source_hash` and `snapshot_hash`. `as_of` is deliberately omitted. Approval recalculates live controls, so time-dependent overdue issues must still be clear at approval.

Missing evidence, missing policy, unreviewed late capture/posting, legacy capture-history gaps and overdue drafts block API approval. An attributable capture review preserves issue codes and actual dates. It cannot replace an original evidence review, create missing capture history, clear an absent policy, post an open draft, or override asset/refund/decision blockers. A later quarantine makes the original unusable without rewriting the review or historical package.

Migration `0028_closing_capture_guard.sql` adds capture checks without rewriting 0021 or its `snapshot.sources` contract. Record insertion and approval compare actual policy/review history, raw financial rows, item identities, lifecycle, evidence status and capture-review validity. Policy or review changes therefore stale raw-SQL approval as well as HTTP approval. The shared `closing_lock_sources()` now also locks evidence and policy tables.

SQL deliberately does not implement a second timezone/deadline calculator. Its supported approval is narrower: every relevant draft blocks, every source needs actual valid evidence, and each non-generated source needs a policy plus a valid dated owner `capture_review` covering its current financial snapshot and actual capture/posting audit times. This includes on-time manual sources. HTTP exposes `capture_preparation_review_required` for these rows; it does not imply an actual missed deadline. The existing `bookingControls` still calculates and preserves deadline dates and issue codes. Clearing claimed blockers cannot override the SQL approval check. Generated sources reuse `booking_evidence_status`; their existing producer and other closing guards still apply.

Older snapshots without `booking_capture.bookings` and `approval_blocking_ids` are unverifiable for new approval and return `closing_capture_unverifiable`. They remain readable and exactly restorable, including historical approval events, through the existing restricted restore capability. A new preparation version is required for a new approval. No migration updates old snapshots or revokes their historical declarations. Parent runtime grants must add `closing_capture_sources(uuid,integer)` and `closing_capture_reviewed(bookings)`; the trigger itself needs no runtime EXECUTE grant.

## Export/restore tables

New migration `0021_annual_closing.sql` adds `closing_records`, `closing_sources`, `closing_documents`, `closing_events`. All contain `tenant_id`; composite FKs retain tenant identity. `closing_sources.booking_id` references actual journal rows. `closing_documents` has `(tenant_id,closing_id,document_id)` identity, immutable `content_base64`, `content_sha256`, `bytes`, `metadata` and original document FK. No disk path should be reconstructed by export; use the copied bytes. `closing_events` references a frozen document in the same package. Decisions and mappings live inside the immutable snapshot.

Restore order: existing documents/bookings, closing records ascending version, sources, closing documents, then events, all under the existing explicit restricted restore capability. Source and evidence sets are deferred-checked at commit. Every write is audited, and audit failure aborts the transaction. `closings/schema.ts` exports `closingRecords`, `closingSources`, `closingDocuments`, `closingEvents` and `closingSchema`. The mirrors include all migrated columns, FKs, uniqueness and checks. PostgreSQL functions/deferred triggers remain migration-owned. Parent imports/spreads `closingSchema` into `databaseSchema`, integrates export allowlists and imports `ClosingsModule` into AppModule. The actual disposal reporting path uses migration 0023. A newly appended event may add its frozen evidence document, but cannot change the initial originals manifest or existing bytes.

## Mandatory work not claimed

Automatic closing/opening/appropriation journal execution, complete HGB presentation and legal approval, non-calendar/short fiscal years, versioned official E-Bilanz taxonomy and schema validation, structured tax-adjustment calculator, disclosure artifacts and external verification remain separate work. The Ledger reply reports a calendar year and activity starting 2026-08-24, but this lane has not independently examined those originals. Opening bank/capital originals and the actual opening package remain externally open. No company facts or opening entries are seeded by this implementation. Actual transmission is excluded by user; external DATEV acceptance stays open. Legacy asset review, unsupported asset movements and missing general-ledger evidence block preparation approval rather than being invented.
