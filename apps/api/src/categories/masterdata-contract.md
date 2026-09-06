# Masterdata history and report identity contract

Implementation: `drizzle/0024_masterdata_history.sql` and `common/masterdata-history.ts`.

## HTTP and recorded-time history

- `GET /v1/{skr|categories|bank-accounts|contacts}/:id/history?page=1&limit=50` returns `{events,total,page,limit}`. Limits are integers 1 through 100. Events sort by `occurred_at,id` ascending. The authenticated tenant scopes both count and rows. Missing and foreign IDs return 404. Deleted objects remain readable through their history.
- Every successful root or nested contact INSERT, UPDATE and DELETE records full before/after rows, original IDs, actual time and actor on the same database transaction. Services acquire the core tenant journal lock before reading for partial writes. The database records raw SQL too, using the actual database role when no request actor is available. A failed audit insertion rolls back the whole contact object.
- Baseline rows use `<table>.db.baseline` at migration time, explicitly stating that earlier changes are unavailable. This is not a historical creation event or a backdated approval. CRUD uses `<table>.db.insert|update|delete`.
- Root audit `entity` equals its table name and `entity_id` is its ID. Contact child entities are `contact_addresses`, `company_details`, `person_details`, `contact_type_links`, `person_roles`; their `entity_id` is the parent contact ID. The full before/after snapshots retain the child address ID or complete composite type/role key.

## Semantic identity, not a new taxonomy system

Current Bilanz/GuV and EÜR read current chart numbers. EÜR and booking/export bank filtering also join `bank_accounts.skr_account` by number. The four-digit SKR04 classifier is code, not an effective-dated tax mapping. Therefore:

- Referenced chart `number` and `framework` cannot change, even with `is_default:false`. This includes journal, asset and other actual FK references, plus configured bank number links. Names/menu flags remain editable with history.
- A used bank's `skr_account`, `is_cash` and `iban` cannot change. Delete cannot remove a referenced number mapping or IBAN. Adding or retargeting a bank mapping onto an already used account is also rejected, because INSERT could otherwise change old cash reports. Configure a distinct unused account number/ID before prospective postings.
- A category's `kind` and `parent_id` cannot change when itself or a descendant is used by any booking, including drafts and retained legacy rows. Use a distinct prospective category ID. Self/indirect cycles and cross-tenant parent references are rejected on the database too.
- Referenced root DELETE fails instead of running legacy SET NULL/CASCADE data loss. An unused contact may be deleted with its components, whose full deletion events remain. A category with children cannot be deleted. Cash accounts cannot be deleted.
- Raw SQL uses `journal_lock_tenant`, the same core lock as posting, before semantic checks. REPEATABLE READ writes fail closed because taking an advisory lock cannot refresh that snapshot. Truncation and identity/tenant reassignment are blocked.

## Export and restricted restore integration for parent

No new business table or audit-event format. Parent must retain full `audit_events` source rows and include the new entities/actions in Z3 entity-link explanations. Contact child events link to the contact via `entity_id`; child IDs remain inside snapshots.

Use the core `common/audit-restore-contract.md` unchanged: replay exact original audit rows before `journal_begin_restore(reason)`, then restore business rows with all constraints enabled. Restore masterdata before bookings/assets/refunds. Category parents precede children; contacts precede components. No masterdata-specific restore flag or history suppression exists.

The core central audit observer labels every generated masterdata INSERT as exactly `restore.<table>.db.insert`. Enumerate one observation per restored row of these nine tables:

1. `chart_of_accounts`
2. `categories`
3. `bank_accounts`
4. `contacts`
5. `contact_addresses`
6. `company_details`
7. `person_details`
8. `contact_type_links`
9. `person_roles`

Root observations link to row ID; child observations link to `contact_id`. Before is null, after is the complete restored row, actor/reason equal the restore transaction. Source `.db.baseline` rows stay original source events. Migration baselines do not recur during data restore into an empty target.

## Exact remaining mapping-history scope

This closes recorded-time CRUD provenance and blocks retroactive masterdata identity changes after migration 0024. It does not reconstruct pre-migration edits, establish administrator-independent external logging, or implement effective-dated tax mapping approvals.

Still separate work: effective-dated and approved changes to `common/account-class.ts`, tax rates and tax-key/BU interpretation, UStVA/ZM/OSS mapping rules and method/legal-ground selection, HGB/E-Bilanz taxonomy account assignment, tax-balance reconciliation and approval provenance. Z-14 also covers currencies/exchange-rate rules, invoice layouts, AGB, automatic posting rules, interface mappings and relevant system settings. Those are not historized by this migration. A constant mapping-version string cannot close Z-09 or Z-14 in full. Invoice, filing and closing snapshots preserve only their explicit scope. Articles, asset categories, number-range history and shared tax keys are not added to this masterdata history endpoint. The owners of those domains must state their own history guarantees.

No Apple/Google, cross-border, tax-class, accounting-method or company-fact assignment is inferred here. The user's exclusion of actual transmission and open external DATEV acceptance remain unchanged.

## Executed evidence

- RED, before production changes: gate `2bfee38029ba4fc89d000b1ffa7d8c26`, 12 actual PostgreSQL/HTTP failures. Referenced changes returned 200/201, history endpoints returned 404, nested audit failure did not roll back and concurrent SQL mutation did not wait.
- GREEN: gate `42f440eb088240588a302027152e62a8`, 42/42 tests, 5 suites, no pending tests and no source changes during the run. This includes 15 full-migration PostgreSQL/HTTP cases, an upgrade baseline, real report-before/report-after comparisons, prospective 2027 IDs retaining 2026 meaning, a proven advisory wait with rejection after the posting commit, and exact nine-table restricted restore with original audit preservation.
- API typecheck, scoped ESLint, build verification of 26 production artifacts and scoped `git diff --check` passed.
- Expanded booking/invoice/export integration gate `583dfc46c84847b1b5f8bb0c6af85d22` passed 167/167 tests. Its runner correctly marked the run non-final because other lanes edited three unrelated test files during execution. Parent retains responsibility for the final stable whole-tree gate.

Evidence lives under `.hermes/reports/evidence/closure-2026-09-05/gates/<gate-id>/`. Reproduce the focused suite with `node .hermes/scripts/script-closure-gates.cjs --testPathPattern='(masterdata-history.pg|/(categories|contacts|skr|bank-accounts)[.]spec)'`.
