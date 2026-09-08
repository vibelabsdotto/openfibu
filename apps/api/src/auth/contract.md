# Authentication and authorization contract

This contract describes the current server controls. `AUDIT.md` separates verified code from outstanding deployment and organizational controls. It does not claim production or DSGVO compliance.

## Identity and sessions

- Better Auth owns `/api/auth/*`, mounted before JSON parsing without removing the path prefix. Password registration is disabled. Google signup and implicit signup are disabled when that provider is configured. Automatic account linking is disabled.
- Bootstrap is operator-only. `OPERATOR.md` documents the stdin command. It requires an existing tenant and a reason, and creates the first active owner, credential account and audit event in one transaction.
- Business requests first use Better Auth's signed session verifier, then an exact `Bearer va_<48 lowercase hexadecimal characters>` credential. Raw `session.token` database values do not authenticate cookies.
- The verified user ID resolves the current database tenant, role and disabled state. No environment email override, session-email lookup or default-tenant fallback grants access.
- Sessions and their persistent cookies last 365 days, refresh on eligible requests after one hour and do not use a cookie cache. Sign-out and account invalidation remain effective. Existing sessions acquire the longer lifetime on their next successful refresh; expired sessions require login again. Cookies are host-only, HttpOnly and SameSite=Lax. The browser uses the web application's `/api/auth/*` and `/v1/*` rewrites. SSR forwards the cookie to the configured API.
- Production must use HTTPS and a public Better Auth URL consistent with the web BFF, especially for provider callbacks. Actual deployed cookie attributes, proxy/CORS configuration and OAuth callbacks are an operator acceptance gate. Local password-flow evidence is not an OAuth-provider test.

## Application authorization

The real AppModule registers AuthGuard globally before the business throttler. Only `/health` and `POST /v1/users/accept-invitation` are public Nest routes. Better Auth endpoints use their own verifier and the shared raw-handler security middleware.

| Operation | Session | API token |
| --- | --- | --- |
| Ordinary business GET/HEAD/OPTIONS | Active member or owner | Active bound member or owner and `read` scope |
| Ordinary business write | Active member or owner | Active bound member or owner and `write` scope |
| `/v1/users` list/invite/update | Active owner only | Rejected, including admin tokens |
| `/v1/periods` and `/v1/export` | Active owner only | Owner role, method scope and `admin` |
| `POST /v1/tokens` | Active session, members cannot request `admin` | Rejected |
| `GET /v1/tokens` | Members see own metadata, owners see tenant metadata | `read`, own metadata unless owner with `admin` |
| `DELETE /v1/tokens/:id` | Own token or tenant owner | `write`, own token unless owner with `admin` |

Domain controllers may enforce additional authorization. A newly created controller is not live until its module is imported by AppModule.

## Invitations and account changes

- `POST /v1/users/invite` accepts `email` and optional `role`, either `member` or `owner`. It returns `id`, `email`, `invite_token` and `expires_at` once. The token format is `vai_<64 lowercase hexadecimal characters>`.
- Only the invitation digest is stored. Invitations expire after 24 hours. Redemption consumes the invitation atomically with Better Auth-compatible credential-account creation and audit evidence. Concurrent attempts produce one success. The inviter must still be an active owner in that tenant.
- `POST /v1/users/accept-invitation` accepts `token` and a 12..128-character password. No reusable password is returned to the inviter. Invitation delivery is manual, not SMTP.
- Owner changes require an active same-tenant owner within the transaction. Self-change and removal of the last active owner are rejected.
- Role changes and disabling invalidate sessions and revoke API tokens. A credential-invalidation timestamp prevents previously issued sessions from becoming valid after re-enabling the account. Revoked token records cannot become active again.
- This is account deactivation, not lawful erasure or a subject-rights implementation.

## API tokens

`POST /v1/tokens` accepts `name`, optional `scopes` and optional `expiresInDays`. The name is at most 100 characters. Scopes are unique values from `read`, `write`, `admin`, defaulting to `read`. Lifetime defaults to 30 days when `expiresInDays` is omitted. An integer from 1 through 90 selects a finite lifetime; explicit JSON `null` selects an unlimited lifetime and returns `expiresAt: null`, persisted as SQL `expires_at NULL`. Zero, negative values, fractions, strings, booleans, arrays and objects are rejected. Unlimited tokens have the same session-only issuance and member/owner scope rules as finite tokens; they remain valid only while their binding, scopes, current account state and revocation checks pass. Missing or invalid expiry metadata is rejected, not treated as unlimited.

Migration `0031_non_expiring_tokens.sql` drops only the token expiry NOT NULL constraint. It does not extend or revive existing active, expired or revoked credentials, and retains finite-timestamp checks and binding/revocation guards. Unlimited credentials should be revoked when no longer needed.

The create response includes `id`, plaintext `token`, `prefix`, `scopes` and `expiresAt`. Plaintext is returned once. Storage contains its SHA-256 digest, exact user and tenant binding, scopes, expiry and terminal revocation metadata. List responses never include token plaintext or its hash. Authentication rechecks expiry, revocation and current account state.

Migration `0016_auth_controls.sql` contains legacy credentials without deleting their evidence. Applying it and replacing credentials in production remains an operator responsibility. Do not edit a migration already applied to a database.

## Request and logging controls

- Reserve pre-auth capacity before asynchronous verification. The process-local limiter covers protected Nest routes, raw Better Auth requests and invitation redemption. Forwarded IP headers are trusted only through explicitly configured Express proxy CIDRs.
- Business writes require an exact trusted Origin or Referer origin. Only cookie-free, correctly formatted API-token requests receive the CSRF exemption. A dummy bearer alongside a session cookie does not bypass this check.
- Raw auth write bodies require a declared Content-Length, at most 64 KiB, and no Content-Encoding. Business JSON is capped at 1 MiB. Domain parsers and edge time/size limits have separate owners.
- 5xx logs use route templates, never arbitrary request paths or query strings. Error.message lines are removed before redacted stack-frame recognition, including SQL parameters formatted as forged stack frames. Authentication adapters and raw routers do not log their arbitrary error payloads.
- `redactStackTrace` requires both `stack` and the complete `Error.message`. Omitting the message boundary would allow multiline SQL parameters into logs.

## Verification

`app-security.pg.spec.ts` starts the real AppModule against a newly migrated loopback PostgreSQL database. It enumerates registered controllers and checks every private route over HTTP for missing-auth and insufficient-scope rejection. It exercises ordinary Better Auth login, signed/raw cookies, one-use invitations, roles, disabling, re-enabling, token revocation and tenant separation.

Its BFF test copies the real web source/configuration to a disposable directory and starts an actual Next server. Password login, session reads, token creation, CSRF denial and sign-out pass through the real rewrites. It neither replaces auth/authorization providers with mocks nor modifies the shared `.next` build.

Use an explicitly created `auth_security_*` database on `127.0.0.1:55435` with `AUTH_TEST_DATABASE_URL`. Set `VA_ISO_DB` as well to run tenant-isolation tests instead of skipping them. `AUTH_SECURITY_EVIDENCE_DIR` optionally records the actual route and scope matrices. The integration suite removes its own database and Next process/directory on completion.
