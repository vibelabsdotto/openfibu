# FinTS adapter integration

`index.ts` exports the existing `createFintsSession` and `validateBankEndpoint` contract. `types.ts` is unchanged. The adapter uses the installed, unmodified `lib-fints@1.5.0` for message encoding, segment decoding, BPD/UPD, TAN dialogs and account request construction. It validates response framing and extracts original MT940 binary fields before segment decoding. It installs hooks on each client/dialog/interaction instance before sending anything. It does not change global fetch, console, class prototypes or dependency files.

## Integration requirements

- Keep `lib-fints` pinned to `1.5.0`. Add `fast-xml-parser: "5.11.1"` as an explicit API production dependency because the exact normalizer imports it directly. The currently installed transitive version is already 5.11.1. No other dependency, patch script, generated runtime bundle or install lifecycle hook is needed.
- Use Node >=22. Node 22.23.2 was verified, including native ESM import from actual TypeScript-generated CommonJS output.
- Copy `apps/api/vendor/lib-fints/` into the final Docker image and include it in source distribution. It contains the LGPL license and unchanged, commit-pinned TypeScript/build source archive. The third-party specification PDFs are intentionally excluded.
- After the complete API build, execute `node apps/api/scripts/fints/verify-build.mjs apps/api/dist/src/banking/fints/index.js` from the repository root. Inside a container, pass the actual built `index.js` path. Copy the verifier into the build/final stage if it is run there. This performs no HTTP or DNS requests.
- The normal Jest command needs no ESM VM flags or extra Jest configuration. Test fixtures convert the installed library in memory with the existing esbuild dependency. Production uses native import. `**/*.testing.ts` must remain excluded from the production TypeScript build, as the current build config already does.
- Persist only `step.banking_information.systemId` plus the separately returned selected method/media. The adapter deliberately refreshes BPD/UPD on each operation and ignores arbitrary nested cached configuration, messages and endpoints. Never serialize a session or a whole step to HTTP.
- `sync()` starts a fresh authenticated operation, rediscovers identities and handles all further challenges. Pass the server-owned account identities. A session starts once with either `connect()` or `sync()`. After terminal results, failures, cancellation or expiry, call `close()`. Pass the operation's AbortSignal to cancel active transport immediately.

## Verified behavior

Offline tests exercise actual upstream-encoded responses and upstream dialogs, not a replacement protocol client. They cover explicit method selection and re-sync, media selection, typed TAN, decoupled delays/limits/completion, initialization and balance/statement challenges, TAN on a later statement page, and sequential multi-account sync. Fatal codes beat simultaneous TAN on every page. Missing final parts, repeated cursors, malformed payloads and over-limit pagination fail closed.

CAMT original document bytes and joined MT940 continuation bytes are preserved. Decimal strings are read from raw payloads, never reconstructed from the upstream floats. One CAMT Ntry remains one bank movement, even with multiple TxDtls. Explicit detail totals are checked with exact bigint arithmetic; descriptions are retained. Identical repeated entries are not deduplicated. CAMT document pagination must reach LastPgInd without gaps.

HIKAZ booked bytes come only from length-validated original binary fields, never from upstream `bookedTransactions`. The byte scanner treats escapes only outside binary fields and passes actual segment terminators to the upstream decoder. It also handles the PIN/TAN HNVSK/HNVSD envelope. Regressions compare every byte across all page boundaries of an opaque 256-byte framing fixture, with and without the envelope and with pending fields kept separate. Valid MT940 fixtures additionally prove that splitting at the apostrophe in `O'Neil`, or at a question mark, preserves both the archive and parsed purpose. Malformed, truncated and surplus binary fields fail before upstream parsing.

MT940 `28C` pages must start at page 1, advance without gaps or repeats within the same statement, open with `60F`, continue with `60M`, and reach `62F`. A `62M` closes only a page, not a statement. Intermediate balance dates, currencies and signed exact amounts must agree with the next opening balance. Complete statements reset the page chain, including year-end numbering resets. Single-page legacy `28`, debit/reversal signs and both date-rollover directions remain covered. These checks run inside the adapter, independently of document-storage validation.

The transport checks all fresh DNS answers, pins the verified address in the TLS lookup, keeps certificate verification enabled and opens a new non-pooled connection per send. It rejects private/special/reserved IPs, mapped IPv6, URL credentials/fragments, non-443 ports and redirects. Limits are 30 seconds per request including DNS, 2 MiB request, 12 MiB response, 64 MiB total wire responses, 100 pages per order, 300 messages per session and ten minutes per session. Closing an active request cancels it instead of issuing a concurrent end-dialog request.

## Reproduction

From the repository root, with Node 22 on PATH:

```sh
node node_modules/jest/bin/jest.js --config apps/api/package.json --runInBand --runTestsByPath apps/api/src/banking/fints/transport.spec.ts apps/api/src/banking/fints/statements.spec.ts apps/api/src/banking/fints/engine.spec.ts apps/api/src/banking/fints/session.spec.ts --watchman=false
node node_modules/typescript/bin/tsc --noEmit --incremental false -p apps/api/tsconfig.json
node apps/api/scripts/fints/compile-smoke.mjs
```

From `apps/api`, lint with `node ../../node_modules/eslint/bin/eslint.js 'src/banking/fints/*.ts'`.

The isolated compile script never writes shared `apps/api/dist`. It removes its temporary output after exercising native import and a complete two-message offline dialog. The final full Nest build and container verification belong to the integration owner.

## Explicit limitations

- No live bank access or compatibility claim. Product registration and approved live acceptance remain external prerequisites.
- Text TAN and decoupled approval are supported. Optical/image/structured challenges are rejected. Required media without a discoverable selection fail rather than choosing the first device.
- lib-fints identifies requests by account number alone. Distinct accounts sharing the same account number but differing only in sub-account are shown as unavailable for sync/balance, rather than sending to an arbitrary first match.
- Financial formats outside the validated CAMT account-report/statement and German MT940 subset fail explicitly. Unsupported MT940 extension tags, invalid currencies/dates, missing account identity and more than ten fractional decimal digits are rejected.
- IPv6 acceptance uses reviewed IANA allocations and must be updated when new public allocations become relevant.
- Original upstream malformed-CAMT empty success, raw warning emission and fatal/TAN precedence bugs are reproduced in an offline baseline test. The per-session hardened path bypasses those handlers and rejects the corresponding invalid outcomes.
