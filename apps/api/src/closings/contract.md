# Annual closing contract

Two stages share the same tables, versions, events and hashes. The guided closing covers every legal form that draws up a balance sheet, by the properties of the form catalogue (`annual-accounts/traits.ts`). Companies without one get the same closing with other papers, see "Without a balance sheet". Every other tenant keeps the preparation package below, unchanged. Old versions stay readable as they were written.

## Guided closing of a fiscal year

`GET /v1/closings/years/:year` (without `:year`: the last finished fiscal year, in the founding year the current one; `?ends_on=YYYY-MM-DD` picks one of several fiscal years ending in the year) returns `supported:false` with `code` and `message`, or:

- `period`, `company`, `partners`, `statements` (§§ 266, 275 HGB), `previous_statements`, `asset_schedule`, `size`, `notes`, `taxes`, `reserve`, `resolution`, `carried_forward`
- `items`: work list. `status` is `open`, `done` or `not_applicable`. `check:'books'` is settled only by the books, `check:'person'` by a confirmation with the current `fingerprint`. A confirmation lapses when its figures change (`changed:true`).
  What the documents need about the company and its owners is asked in `company`, not first in a package. `payroll`, `depreciation` and `asset_additions` count drafts of the year and stay open until they are posted. `asset_additions` also stays open while a fixed-asset account differs from the register, or while account 6260 shows more than the register wrote off (§ 6 Abs. 2 EStG).
- `choices`: last days of the fiscal years ending in the year, empty for a single one
- `labels.resolution`: what the form for signature and resolution asks for this legal form
- `traits`, `partner_income` (owners and partners), `charity` (areas of a charitable body)
- `links`, `earlier`: only where a fiscal year does not stand alone. `links.assessment` is the period taxed together with `final` on its last fiscal year, `links.vat` the calendar year of the VAT return or null, `links.liquidation` the winding up. `earlier` holds what the fiscal years before contribute to the same assessment.
- `questions`, `answers`, `suggestions` (previous year, never applied by itself), `deferrals`, `adjustments`, `account_positions`, `position_options`. Each option has `suggestions`, up to five positions that fit the number and the name of the account, best first, and `options`, the whole list. Only a changed position is checked against the taxonomy.
- `proposals`: `status` `open`, `waiting` (see `note`) or `draft`
- `packages`: per recipient `needed`, `ready`, `missing`, `place`, `due_on`, `access`, `steps`, `files`
- `closing`: latest frozen version with `current`. False as well for a version frozen with open points: it cannot be signed and needs a successor. It compares figures, answers and decisions, not wording or layout, so a new release does not void a signed version.
  On a server without ERiC its E-Bilanz packages name another program as `place`, like the ones of the draft.
- `submissions`, `documents`, `next`, `over`, `submission_ready`

Receivables and debts are never netted, § 246 Abs. 2 HGB: `statements` and everything built on them (E-Bilanz, size class, list of accounts) split trade receivables and payables by business partner. A partner with the opposite balance moves to the other side; nothing is posted. Entries without a partner are named in `statements.issues`.

Papers that are not signed say so. `Festgestellt am` and `Unterschrieben am` appear in the balance sheet for the register only once the frozen version has its signed original; until then it carries a draft note.

Amounts are minor units in the response and EUR in `inputs`.

1. `PUT years/:year/inputs` `{kind,data}`, kinds `answers`, `adjustments`, `deferrals`, `account_positions`, `resolution`. `answers` merges by key, `null` removes an answer. An adjustment is `{label,amount,position?,earlier?}`; the E-Bilanz needs `position`. `{"items":[]}` states that there are none; nothing stored means not answered.
2. `PUT years/:year/items` `{key,status,reason?,fingerprint?}`. `not_applicable` needs a reason. `package:<key>` only where `can_skip`.
3. `POST years/:year/proposals` with `{reason?,expected?}` books everything that is ready in one transaction: vouchers, accounts, entries, lock of their months. It repeats until nothing is left (closing costs, then taxes, then reserve). A locked month is opened and locked again; the reason is then required (`period_reason_required`). `expected` lists `key:amount` of the entries the person confirmed; other entries stop it with `closing_proposals_changed`. One audit event `closing.book` names reason, months and entries. Points before the taxes that a person has confirmed stay confirmed if only these entries changed their figures. Other drafts of the year (`closing_drafts_open`), a draft with another amount (`closing_draft_differs`) or a month that cannot be locked (`period_lock_blocked`) stop it and nothing is written.
   `POST years/:year/proposals/:key` creates own voucher, missing account and draft. Posting stays with the period lock. Taxes wait for everything before them, the reserve waits for the taxes. A reserve draft of the use of the result shows up as `draft` with its `booking_id`; a second one is refused (`409 closing_proposal_draft`).
4. `POST /v1/closings` `{year,ends_on?,reason,replaces_id?}` freezes the year. The snapshot carries `annual`, including all file contents' source data.
5. `POST :id/events` `approved_preparation` records the signed annual accounts. Refused while anything is open or once the figures differ. A changed readiness of packages alone does not block it.
6. `POST :id/submissions` `{package,submitted_on,document_id,reference?,note?}` freezes the handed-in files and the evidence. Needs the signature and a ready package. A submission of a newer version marks the older one `replaced`. A version with a submission cannot be deleted.

Files: `years/:year/files/:name` (draft), `:id/files/:name` (frozen version), `submissions/:id/files/:name` (as handed in, hash-checked).

`submission_ready` is true only when every item is settled, every needed package is ready and the current version is signed. Only the E-Bilanz can be transmitted, by the owner in a web session (`ebilanz/`, docs/CONTRACT.md section E-Bilanz). After a correction every needed package is asked for again, also when its files did not change.

Not covered: insurance associations (`insurance_unsupported`), the E-Bilanz of a KGaA, of a company that opted for corporate tax, of a branch and of single businesses of a body, special and supplementary balance sheets (asked for, stay open), the notes (Anhang), E-Bilanz and VAT return for years without a stored taxonomy or form (`can_skip`; a skip from before the taxonomy was stored stays valid and can be taken back).

### Without a balance sheet

`kind:'cash'` marks the response and the frozen `annual`; versions without `kind` have a balance sheet. Composed by `composeCashClosing` from `cash-facts.ts`, which reads the cash report, areas, reserves and community plans inside the same transaction. `base()` in `annual.service.ts` holds everything both kinds share. Instead of `statements`, `proposals` and `resolution` it carries:

- `profit` (lines of the Anlage EÜR, null where no profit is taxed), `entries`, `entry_rules`, `partner_amounts`, `partners` with their shares, `register` and `asset_groups`, `withdrawals`, `contributions`
- `charity` (areas, reserves, limits), `body` (areas and kinds of income of an association or foundation that is not charitable; the key is absent for everybody else, so older versions still compare equal) or `community` (resolved annual statement)
- `proposals`: only together with `body`, the tax the bank kept back from interest (`kapest`, `soli`) as long as the certificate names more than is booked. Same endpoint and states as above.
- `taxes`: trade tax only, unless the company itself owes corporate tax
- `signature`: the document to sign with `label`, `title`, `text`, or null. With null a frozen version can be handed in at once; `POST :id/submissions` then checks that it is the newest and still matches the books.

Inputs: `answers`, `euer_lines`, `partner_amounts`, `account_positions` (`{account: asset group}`). Balance-sheet-only steps, and proposals of a closing without `body`, return `409 closing_without_balance_sheet`. `frozen_tax_rules` keeps the rounding of the trade tax base a version was frozen with, for both kinds.

## Preparation package (v1)

Frozen integration contract for API, Web, CLI and export. This is an owner-reviewed preparation package, never a completed HGB annual account, E-Bilanz, taxonomy filing or transmission receipt.

## HTTP

- `GET /v1/closings?page=1&limit=25&year=2025` returns `{data,total,page,limit}`. Optional year, limit 1–100.
- `GET /v1/closings/:id` returns the immutable package and its events.
- `POST /v1/closings` accepts `{year,reason,replaces_id?,decisions?:ClosingDecision[]}`. Year 1900–9998. Supported periods are calendar years only, not an inferred company fact. The `fiscal_basis` original must confirm this before approval. Future/incomplete years may be prepared but never approved.
- `POST /v1/closings/:id/events` accepts `{type:'approved_preparation'|'rejected',document_id,reference,note}`. One terminal owner declaration per version. Approval requires the current version, unchanged live source fingerprint, all required decisions, valid originals and no calculator blockers. Rejection records an owner decision without claiming correctness. A correction creates a new version referring to the immediate predecessor.
- `GET /v1/closings/:id/documents/:documentId` reads the stored original of the package from the document storage and checks its hash. It is never regenerated. Event evidence is included.

Writes require owner role and, for tokens, both write/admin scopes. Reads require read scope. Authentication is the application's real global guard. Cross-tenant identifiers return 404. DTO unknown properties are rejected. No PATCH, DELETE or automatic journal postings.

## Decisions

Each decision is `{kind,document_id,note,amount?}`. No duplicate kinds. Every supplied original must exist in the same tenant and have a stored file. Immutable `closing_documents` rows name them with SHA-256, byte length and source metadata; a named document can no longer be deleted. `amount` is a safe integer in SCALE=4 minor units, not EUR text.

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

The additive `snapshot.booking_capture` object contains `lifecycle_version:'bank-source-v2',policy,policies,reviews,items,total,blocking_issues,warning_issues,bookings,approval_blocking_ids,bank_accounts,allocation_inputs,bank_lifecycles`. `policies` retains the tenant's append-only policy history. `reviews` retains dated review metadata, original digests, financial snapshots, reasons and actors, without duplicating `content_base64`. `bookings` captures the complete relevant financial rows, including raw bank sources not present in `snapshot.sources`. `bank_accounts` retains the explicit source/cash mappings; `allocation_inputs` retains linked children and their reversals, including future rows. `bank_lifecycles` contains the shared bank status derivation at year-end. `approval_blocking_ids` comes from the shared SQL capture guard. Referenced originals are copied into the normal immutable package archive. `source_evidence` also records each journal source's `evidence_status` and `evidence_review_ids`.

Controls come from the production `bookingControls` function on the same transaction executor. Relevant rows include all business dates through the calendar-year end, unresolved prior-year sources because the trial balance is cumulative, raw bank captures and current journal rows whose original capture date differs. Unrelated future-only rows and foreign tenants are excluded. Relevant allocation/reversal input history is retained even after the cutoff; only its dated journal effect is bounded. Policy and evidence history, control items, warnings and blockers participate in the hashes. `as_of` is omitted. Approval recalculates genuine deficiencies; informational deadlines do not create an owner-review requirement.

Missing evidence, actual draft journal entries, incomplete bank allocations and unposted allocated entries block approval. Missing optional policy and absent per-source owner `capture_review` do not. Capture/posting lateness, historical audit gaps, overdue internal deadlines and retrospective policy indicators remain visible in `items.issues` and `warning_issues`, without claiming punctual capture or requiring routine owner justification. Genuine original, journal, asset, refund and closing-decision requirements remain mandatory. Bank intake timestamps only date local capture; no bank-head draft-posting or original-business lateness is inferred. Explicitly mapped cash entries retain their daily capture warning independently of policy, in `Europe/Berlin`.

Migration `0048_bank_capture_lifecycle.sql` replaces the former 0028 admission rule without rewriting old snapshots or `snapshot.sources`. Record insertion and approval compare actual policy/review history, bank mappings and allocation inputs, raw financial rows, item identities, lifecycle, both derived bank statuses, evidence status and capture-review validity. Relevant changes stale raw-SQL approval as well as HTTP approval. The shared `closing_lock_sources()` retains the existing evidence, policy and monthly-source locks and also locks `bank_accounts`.

SQL deliberately does not implement a second timezone/deadline calculator. `booking_bank_lifecycle(bookings,date)` is the one allocation/posting calculator used by HTTP controls and SQL. A valid evidenced bank source may remain stored as `draft`; it is approvable only when exact signed bank-effect allocation is complete and every required journal entry has actually been posted with evidence. Additive `0049_bank_capture_reversals.sql` uses the pair ledger's signed amounts and inherited import polarity and follows complete reciprocal reversal chains. Canceled entries net to zero, allowing evidenced posted replacements without deleting the old entries. Offsets after year-end leave the original effect in the prior year. Legacy, invalid/cyclic reversal or nested allocation families remain unresolved. Existing producer, original and other closing guards still apply. Clearing submitted blocker arrays or claiming a generated-source flag cannot override SQL approval.

New snapshots use calculator `skr04-pair-ledger-close-v4-tax-components` and explicit `tax_model_version`/`tax_rule_version` stamps. All tax fields and `tax_source_booking_id` remain in the complete SQL source rows and therefore in source/snapshot hashes. Optional columns added later (list in `apps/api/src/ustva/row-shape.ts`, currently migration 0067: `bookings.rationale`, `documents.counterparty/total_amount/currency`) enter the hashed rows only with a non-default value; the API removes default-valued keys from `sources.bookings/drafts/documents`, `booking_capture.bookings/allocation_inputs` and original metadata after reading the SQL source functions. A preparation from before such a migration therefore stays approvable while its sources are unchanged. Proven manual-tax components inherit the source's archived document links; they are not independent taxable sources. Older calculator/model versions are stale for a new approval and must be replaced by a new preparation version, not rehashed. Older snapshots without `booking_capture.lifecycle_version:'bank-source-v2'` return `closing_stale` on new approval through HTTP and raw SQL, even if the current source set is empty. They remain readable and exactly restorable through the existing restricted restore capability and original-audit verification. A new preparation version is required for a new approval. No migration updates old snapshots or revokes historical declarations. Runtime EXECUTE must include the invoker-rights helper `booking_bank_lifecycle(bookings,date)`; `scripts/db-privileges.ts` lists it explicitly. The migration pins previous function bodies and preserves their OID, ACL, search path and other attributes.

The retained `booking-evidence.pg.spec.ts` exercises the real PostgreSQL migration and controller/service paths. It verifies policy-free HTTP approval, raw-SQL approval of a fully posted bank allocation whose source remains `draft`, rejection of true deficiencies and forged status fields, stale historical-version refusal, exact preservation of pre-migration rows/audit/routine attributes, and restricted replay of a prior-version preparation. The fixtures are synthetic and isolated in random test-owned schemas. This is not a full annual-close, authentication, bank-connectivity or historical-approval export acceptance test.

## Ordinary invoice source evidence

`ordinaryAdvanceEvidence` is the shared API reader for posting inspection,
booking controls and closing collection. It recognizes ordinary advance net,
VAT and settlement legs only with same-tenant invoice/item/payment provenance,
versioned journal identity, matching writer audit facts and a hash-valid issued
original. Closing capture replaces the retained SQL reader's missing-evidence
verdict only for these already posted technical entries. Draft and bank-source
blockers remain active. Payment entries still need their own bank/cash original;
the invoice is not payment evidence.

PDF corrections derive their format and PDF consent policy from the same-tenant
original invoice. Both archived PDFs must pass their hashes, and both XML fields
must be null for the PDF path. Missing XML on an XML invoice remains invalid.
Archived closing packages are not rewritten; recalculation uses current evidence.

A bounded rollback rehearsal exercised issuance before
service, partial early receipt, January lock, rest receipt, March settlement
lock, PDF correction, partial refund and April lock, with closing collection
before and after correction. This is service-level verification, not HTTP/auth,
imported bank integration, closing approval or external export acceptance.
Historical SQL-only evidence readers and journal-detail hints have not been
migrated by this change. They may still report missing evidence for new ordinary
advance roles; manual-tax and bank-parent allocation consumers retain their
existing scope. Direct SQL closing capture still uses its historical classifier.

## Export/restore tables

New migration `0021_annual_closing.sql` adds `closing_records`, `closing_sources`, `closing_documents`, `closing_events`. All contain `tenant_id`; composite FKs retain tenant identity. `closing_sources.booking_id` references actual journal rows. `closing_documents` has `(tenant_id,closing_id,document_id)` identity, immutable `content_sha256`, `bytes`, `metadata` and original document FK. `content_base64` only holds copies of older versions until `files-move` has moved them; the export reads the file through the document. `closing_events` references a frozen document in the same package. Decisions and mappings live inside the immutable snapshot.

Restore order: existing documents/bookings, closing records ascending version, sources, closing documents, then events, all under the existing explicit restricted restore capability. Source and evidence sets are deferred-checked at commit. Every write is audited, and audit failure aborts the transaction. `closings/schema.ts` exports `closingRecords`, `closingSources`, `closingDocuments`, `closingEvents` and `closingSchema`. The mirrors include all migrated columns, FKs, uniqueness and checks. PostgreSQL functions/deferred triggers remain migration-owned. Parent imports/spreads `closingSchema` into `databaseSchema`, integrates export allowlists and imports `ClosingsModule` into AppModule. The actual disposal reporting path uses migration 0023. A newly appended event may add its frozen evidence document, but cannot change the initial originals manifest or existing bytes.

## Mandatory work not claimed

Automatic closing/opening/appropriation journal execution, complete HGB presentation and legal approval, non-calendar/short fiscal years, versioned official E-Bilanz taxonomy and schema validation, structured tax-adjustment calculator, disclosure artifacts and external verification remain separate work. The Ledger reply reports a calendar year and activity starting 2026-08-24, but this lane has not independently examined those originals. Opening bank/capital originals and the actual opening package remain externally open. No company facts or opening entries are seeded by this implementation. This preparation package is never transmitted; external DATEV acceptance stays open. Legacy asset review, unsupported asset movements and missing general-ledger evidence block preparation approval rather than being invented.
