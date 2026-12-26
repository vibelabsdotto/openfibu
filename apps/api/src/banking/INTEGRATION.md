# Banking API integration

## Status

The module is wired into `AppModule`. Public routes and safe JSON shapes follow `docs/BANKING-FINTS.md`. The adapter is lazy-loaded from `./fints/index.js`; its protocol and transport details are documented in `fints/README.md`.

- Dialogs bind tenant, current owner, user and the actual Better Auth session ID. AuthService now carries the verified `result.session.id`; the Banking store rechecks the live session and user in PostgreSQL. Transactions retain share locks on that session/user until commit.
- `BankSyncService` (`banking.sync.ts`) is the one fetch for all accounts. It plans the period per account, starts one dialog per bank and reports every account in the same shape. Everything that differs between banks sits behind `BankProvider` (`banking.providers.ts`): FinTS there, Vivid in `vivid.ts`.
- Access data is always stored: it arrives with `POST /v1/banking/connections` or `PUT/DELETE /v1/banking/connections/:id/credentials` (Web session only), is AES-256-GCM sealed with `FINTS_CREDENTIALS_KEY` in `bank_connection_credentials` (`banking.credentials.ts`) and decrypted only when a dialog starts. Owner API tokens may start fetches, read progress and commit; everything else stays session-only. Coverage: `banking.credentials.spec.ts`, `banking-credentials.pg.spec.ts`, `vivid.spec.ts`.
- Every TAN remains in transient dialog/client memory. No GET bank calls, serialized continuations, ten-minute expiry, abort/cancellation, single active connection operation and no-store response headers. While an approval is pending the service itself asks the bank in the interval it allows. Explicit allowlists keep bank errors, client/config objects and access values out of HTTP/audit/logs.
- Accepted start and continuation return a `running` snapshot before bank I/O completes. The in-process job retains its tenant context, session checks and cancellation signal. GET reads progress without resuming bank work. A late-created client is closed if its operation was cancelled.
- Only validated `{systemId}` is cached in private `banking_info` after successful mapping/full synchronization. BPD/UPD refresh on each session. Reset/disconnect clear the cache; public DTOs and exports omit it.
- `FINTS_API_REPLICAS` accepts only the exact value `1`, default `1`. Invalid values report `fints_single_process_required` without preventing the other API modules from loading. Missing/invalid product IDs disable active bank communication. Product version resolves the API package in source and built layouts.
- Mapping uses discovered bank identity and excludes cash. A previously known identity requires explicit mapping to its retained Fachkonto; reconnect uses a new connection because disconnect/restore erase the login identifier. Only one active link per Fachkonto is allowed.
- Import stores exact decimals, raw source bytes, hash and immutable transaction/source relations. SCALE=4 conversion happens without floats. Stable-reference dedupe and fallback multiplicity are account-scoped; reused/changed references and unknown-account legacy overlaps require review. A fetch commits its unambiguous rows itself and leaves `review` rows open in the run. Commit creates draft bank heads, never journal posting, and then assigns unambiguous invoice payments the same way for every bank.
- Tenant advisory locks serialize mapping, disconnect and import. Version/idempotency, duplicate/review admission and original hash/existence checks run before committing source evidence, draft bank heads and audit together. Only fully successful persisted results update last-sync fields. Failed syncs retain a safe failed run when the current session/database still permit it.
- Exports use explicit safe projections. Restore retains sources, dedupe keys and financial relations, disconnects connections and deactivates links. Login identifier, BankingInformation and TAN selection metadata are omitted.

## Source capture is separate from journal posting

`POST /v1/banking/imports/:id/commit` does not require a capture policy or an open accounting period for the source date. A confirmed historical preview can create immutable `type='bank', status='draft'` source heads even when that month is locked. It preserves the actual bank dates and exact archived source bytes. It neither creates a policy nor changes an existing policy or period lock.

The commit transaction creates no journal posting. Unambiguous invoice payments are assigned afterwards, and a failure there never undoes the import. Actual journal posting retains its own period, evidence and accounting guards. The `tax_category='payment'` value on a bank head classifies the source movement; it is not an invoice payment record.

Commit still requires the current owner's live Web session or write token and a same-tenant preview. It rechecks the saved window and selected subset under the tenant lock, including reference reuse, fallback multiplicity, explicit review, stale versions and all source originals. Source relations, document bytes and hashes remain immutable. Identical retries return the committed run without another import or bank request. A changed retry conflicts, and a late failure rolls back bank heads, source links, evidence and audit together. Movements of a preview that was never committed are fetched and taken over by the next fetch.

## Diagnostic logging

`BankingService` emits structured `banking.operation_step`,
`banking.operation_finished`, `banking.operation_failed` and
`banking.persistence_failed` records. These contain only the server-generated
operation UUID, internal action/stage/state enums and an explicitly allowlisted
error code. Stages distinguish client creation, authorization, connect/sync,
the preceding TAN-selection/approval step, result validation and persistence.
The HTTP filter emits `banking.http_failed` with HTTP status and the same safe
code projection, including failures before an operation exists. GET polling
produces no progress logs and initiates no bank request.

`banking.diagnostics.ts` rejects unknown codes as `unclassified_error` and only
looks at bounded error-code/cause chains. It never logs messages, stacks, SQL,
headers, URLs, PIN/TAN, login/account identifiers, challenges, selected media,
raw bank responses or configuration. Diagnostic code preservation is independent
of the existing public error-message allowlist; HTTP response shapes stay unchanged.
`banking.diagnostics.spec.ts` exercises the real dispatch/filter paths with an
explicitly offline adapter and verifies sensitive sentinel data never reaches logs.

Adapter failures additionally carry `adapter_reason` and `adapter_origin` in the
operation-failure log only. Reasons are fixed, exact-allowlisted code locations:
wire framing/base64, individual message correlation guards, unsupported segments,
missing challenge reference/method, missing dialog result, account discovery and
library call boundaries. Origins distinguish `adapter_guard`, `transport_error`
and `unexpected_exception`. A boundary marker locates an unexpected exception;
it does not claim to explain the underlying library defect.

Bank rejections additionally retain `bank_return_codes`: only integer protocol
codes from 0 through 9999, with no string coercion, deduplicated and sorted
descending. At most 32 unique codes are emitted, errors first; a larger set adds
`bank_return_codes_truncated:true`. Both HIRMG and HIRMS codes are included, but
no answer text, parameters or references. Codes alone may still be ambiguous.
`request_segments` lists only exact-allowlisted technical names from the failed
outgoing message, never segment contents: HKIDN, HKVVB, HKSYN, HKSPA, HKTAB,
HKSAL, HKCAZ, HKKAZ, HKTAN and HKEND. This distinguishes dialog initialization
from balance/statement requests and TAN continuation, regardless of the outer
`sync` stage. The fallback `dialog_response` check reports only rejected result
codes and their allowlisted order keys. Diagnostic arrays are copied on capture
and readback. The service regression exercises real upstream-decoded synthetic
HIRMG/HIRMS replies through dispatch and additionally through the shared redactor.

The first marker survives nested catches and session cleanup through a private
WeakMap keyed by the sanitized error. No raw cause is retained for unexpected
exceptions. Arbitrary properties on external errors cannot supply markers.
Diagnostics are not added to operation DTOs, bank results, audit or persistence.
Bank requests, retries, protocol validation and public error codes are unchanged.
Reproduce a live failure once after an authorized API restart; correlate its
operation UUID with the marker before constructing a synthetic offline response.
Do not enable library debug output or capture real bank payloads for this purpose.

## Migration and grants

`0041_banking_fints.sql` adds the five Banking tables, `bookings.bank_account_id`, `documents.kind`, tenant FKs and immutable-history guards. `0043_banking_account_dedupe.sql` additionally enforces imported uniqueness directly on `(tenant_id,bank_account_id,identity_key)`, so a new link identity cannot bypass retained-account dedupe. The intervening `0042_invoice_editor.sql` belongs to another lane and was not edited.

Both Drizzle definitions, in `database/schema.ts` and `db/ledger.ts`, are integrated. `scripts/db-privileges.ts` grants all five Banking tables SELECT/INSERT/UPDATE only through the existing reviewed allowlist. No shared-public grants were executed.

## Verification

Executed from repository/API workspaces using the existing Jest runner and exact approved PostgreSQL target. Banking/export tests create and remove only their own random schemas. The unchanged capital suite retains its existing owned temporary-database mechanism.

- Run the current API suites, typecheck, lint and build rather than treating a historical count as acceptance of the shared working tree. Report failures outside Banking separately; do not skip or weaken checks to obtain a green total.
- After building, `node apps/api/scripts/fints/verify-build.mjs apps/api/dist/src/banking/fints/index.js` verifies native ESM loading, an offline dialog and private-endpoint rejection. The Dockerfile also runs this against the runtime artifact with networking disabled.
- The Banking HTTP suite uses an explicitly synthetic cookie verifier and fake bank adapter. Real AuthService/guard/DB session checks, Nest routes, SQL, migrations, storage, evidence, audit, concurrency and rollback are exercised. This is not a live-bank login or Better Auth signature-cryptography test.
- Its ordinary fixture has no capture policy. Historical HTTP regressions use a synthetic 2020 statement with no policy, a locked period with a legacy policy, and a locked period without a policy. They verify committed readback, idempotent retry, draft-only bank rows, no invoice payment, original evidence, one commit audit, unchanged bytes/hashes and unchanged policy/period rows. Existing dedupe, stale-preview, reconnect, restore and rollback checks remain part of the same suite.
- Banking original staging verifies format, byte length and SHA-256 without a malware scanner. CAMT content validation requires the existing `xmllint` runtime. These offline checks do not establish live-bank compatibility, production R2 or deployment acceptance.

Test command:

```sh
env -u DATABASE_URL -u ACCOUNTING_INSTANCE NODE_ENV=test DOCUMENT_STORAGE=local VA_ISO_DB=postgres://postgres@127.0.0.1:55436/vibeaccounting_dev npm test --workspace apps/api -- --runInBand
```

## Owned files

New module files under `apps/api/src/banking/`, excluding `fints/`:

- `banking.controller.ts`, `banking.http.ts`, `banking.module.ts`
- `banking.providers.ts`, `vivid.ts`, `banking.sync.ts`, `banking.service.ts`, `banking.store.ts`, `banking.types.ts`, `banking.validation.ts`
- `banking.pg.spec.ts`, `schema-contract.md`, `document-contract.md`, this handoff

Additional created files:

- `apps/api/drizzle/0041_banking_fints.sql`
- `apps/api/drizzle/0043_banking_account_dedupe.sql`
- `apps/api/src/documents/bank-source.ts`, `bank-source.spec.ts`
- `apps/api/src/export/banking-export.ts`, `banking-export.spec.ts`, `banking-backup.pg.spec.ts`

Narrow existing-file changes:

- `apps/api/scripts/db-privileges.ts`
- `apps/api/src/app.module.ts`
- `apps/api/src/auth/auth.service.ts`, `auth.types.ts`
- `apps/api/src/database/schema.ts`, `apps/api/src/db/ledger.ts`
- `apps/api/src/common/log-redaction.ts`, `common/security/security-regressions.spec.ts`
- `apps/api/src/documents/documents.service.ts`, `documents.controller.ts`, `upload-rules.ts`, `controls.md`
- `apps/api/src/export/export.service.ts`, `export-backup.ts`, `restore-proof.testing.ts`, `contract.md`

The working tree contains many unrelated pre-existing/concurrent changes. This lane made no installs, root/package/Docker edits, commits, service management or deployments.
