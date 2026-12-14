# Banking schema contract

The parent integration notes below describe the schema-lane handoff. The API lane has since completed the ledger fields and runtime grants, and added `0043_banking_account_dedupe.sql`. Current acceptance results and the exact owned-file inventory are in `INTEGRATION.md`.

Implementation targets `apps/api/drizzle/0041_banking_fints.sql` and the discovered aggregate schema `apps/api/src/database/schema.ts`. SQL names below map to camelCase Drizzle properties. UUID IDs are supplied by the app. Every table has a tenant FK and unique `(tenant_id,id)`; all domain references are composite tenant FKs without cascading deletes.

## Columns

- `bank_connections`: id, tenant_id, name text, bank_id text (eight digits for FinTS or the literal `vivid` from migration 0076), bank_url text, user_id nullable text, status text default draft with draft/connected/disconnected/error, banking_info nullable jsonb object, selected_tan_method_id nullable integer, selected_tan_media_name nullable text, last_sync_at nullable timestamptz, created_at/updated_at timestamptz default now().
- `bank_account_links`: id, tenant_id, connection_id, bank_account_id UUID, account_key text, account_identity text, account_number/sub_account/iban/bic/name/holder text default empty, currency text default EUR, can_sync/can_balance boolean default false, active boolean default true, last_sync_at nullable timestamptz, balance_eur nullable text, balance_as_of nullable timestamptz, created_at/updated_at default now(). Unique active `(tenant_id,bank_account_id)` and active `(tenant_id,connection_id,account_key)`. Link identities cannot be edited; relink by deactivating and inserting.
- `bank_sync_runs`: id, tenant_id, connection_id, status preview/committed/failed default preview, version integer default 1, from_date/to_date DATE, commit_hash nullable text, created_at timestamptz default now(), committed_at nullable timestamptz. Dates and connection immutable. Only status/version/commit_hash/committed_at can change; terminal states cannot be rewritten.
- `bank_sources`: id, tenant_id, run_id UUID, document_id UUID, source_key text, account_link_id UUID, sha256 text, format camt/mt940/vivid. Unique `(tenant_id,run_id,source_key)`. All fields immutable, no delete or truncate.
- `bank_transactions`: id, tenant_id, run_id, account_link_id, bank_account_id, account_identity text, source_id UUID, source_entry_key text, identity_key text, fingerprint text, bank_reference nullable text, booking_date DATE, value_date nullable DATE, amount BIGINT SCALE=4, amount_decimal text, currency text, counterparty_name/counterparty_iban/purpose text default empty, booked boolean, status new/duplicate/review/unsupported/imported, review_reason nullable text, booking_id nullable UUID, created_at timestamptz default now(). Unique `(tenant_id,source_id,source_entry_key)` and partial unique `(tenant_id,account_identity,identity_key) WHERE status='imported'`. Only status/booking_id mutable; an imported row cannot change again. Imported requires booked EUR and a same-tenant bank booking for the same bank account. Source/run/account scope is also checked, not only tenant identity.
- `documents.kind`: new text default `document`, CHECK `document|bank_source`, as required by the document lane. Sources validate kind=bank_source, original_format matching camt/mt940/vivid, same-tenant document SHA, positive byte count and a nonempty path. Migration 0046 removes obsolete scanner conditions without changing these source checks or historical rows.
- `bookings.bank_account_id`: nullable UUID for legacy rows, composite `(tenant_id,bank_account_id)` FK to bank_accounts. Banking source-linked bank heads preserve their financial fields and document links even while draft.

Adding the nullable booking column changes whole-row JSON. 0041 preserves existing booking evidence/capital snapshot encodings by omitting bank_account_id when NULL in the two existing snapshot helpers. It never rewrites stored evidence or audit rows.

## Integration note for parent

The existing Drizzle bookings definition is actually `apps/api/src/db/ledger.ts`, not the owned aggregate schema. Parent integration must add:

- `bookings.bankAccountId: uuid('bank_account_id')`, FK named `bookings_tenant_bank_account_fk` over tenantId/bankAccountId to bankAccounts.tenantId/id, and index `bookings_tenant_bank_account_idx` over tenantId/bankAccountId.
- `bankAccounts` callback with `unique('bank_accounts_tenant_id_unique').on(t.tenantId,t.id)`.
- `documents.kind: text('kind').notNull().default('document')` and check `documents_kind_check`, allowing `document` and `bank_source`.

0041 implements all of these SQL changes. Five Banking tables and row types are defined/exported in `src/database/schema.ts`, and included in `databaseSchema`.

Connection secrets must never be supplied to the database. `banking_info` is only a scrubbed persistent bank-parameter object. No generic row audit on connections to avoid copying access metadata.

The existing grants mechanism is the explicit `runtimeTables` allowlist in `apps/api/scripts/db-privileges.ts`, outside my ownership. Parent must add all five Banking tables with `lockableAppend`, meaning SELECT/INSERT/UPDATE and no DELETE. UPDATE is needed for SELECT FOR SHARE/FOR UPDATE even on immutable sources. New guards call only already-allowlisted `journal_lock_tenant(uuid)` and `journal_restore_allowed()`; trigger routines need no runtime EXECUTE grant. Do not add automatic role discovery/grants to 0041. Migration revokes PUBLIC on its own tables/functions and pins trigger search_path to its owning schema. Existing grantRuntimeRole must not run against shared dev public because it revokes global/public rights.

## Verified locally

- Applied all 37 current SQL migrations in a random own schema on exactly `VA_ISO_DB=postgres://postgres@127.0.0.1:55436/vibeaccounting_dev`.
- 51 direct PostgreSQL checks passed, including five-table Drizzle column/nullability/constraint/index parity, cross-tenant/source scope rejection, decimal SCALE=4 rounding, immutable previews/originals, source links required at commit, imported uniqueness across relinks, same-reference imports on different accounts in the same tenant, review downgrade rejection, disconnect retention, restricted-role import, no DELETE/TRUNCATE/trigger-disable/restore bypass, and legacy evidence/capital snapshot preservation.
- Random schema removed and verified absent. Restricted test role created and rolled back in one transaction, verified absent. Public schema/table/function ACL snapshots unchanged.
- Schema ESLint passed. Existing journal and evidence PostgreSQL suites passed, 2 suites and 4 tests.
- Full API typecheck/build currently blocked by concurrent out-of-scope `invoices/invoice-pdf.ts` errors at 128, 388 and 484, respectively missing `discount`, `rateToPct`, and `ratePct`. Invoice PostgreSQL suite has four failures from undefined `rateToPct`. No fixes made outside ownership.

