# Authentication and authorization contract

This contract describes the current server controls. Local tests do not establish deployed controls or production or DSGVO compliance. The delivery and verification scope is defined in `../../../../docs/CONTRACT.md`.

## Identity and sessions

- Better Auth owns `/api/auth/*`, mounted before JSON parsing without removing the path prefix. Password registration is disabled. Google signup and implicit signup are disabled when that provider is configured. Automatic account linking is disabled.
- Bootstrap is operator-only while the instance has users. On a fresh instance with zero users, `POST /v1/users/bootstrap` (below) is the public one-time path; it is closed permanently by the first user. `OPERATOR.md` documents the stdin command for an operator alternative. Its `mode: 'invitation'` input contains only `mode`, `databaseUrl`, `tenantId`, `email`, `name` and `reason`. It issues a first-owner invitation for an existing tenant with no users, without a password, Auth secret, environment fallback or temporary user. The original untagged stdin mode still creates the first active owner, credential account and audit event directly in one transaction.
- Business requests first use Better Auth's signed session verifier, then an exact `Bearer va_<48 lowercase hexadecimal characters>` credential. Raw `session.token` database values do not authenticate cookies.
- The verified user ID resolves the current database tenant, role and disabled state. No environment email override, session-email lookup or default-tenant fallback grants access.
- Sessions and their persistent cookies last 365 days, refresh on eligible requests after one hour and do not use a cookie cache. Sign-out and account invalidation remain effective. Existing sessions acquire the longer lifetime on their next successful refresh; expired sessions require login again. Cookies are host-only, HttpOnly and SameSite=Lax. The browser uses the web application's `/api/auth/*` and `/v1/*` rewrites. SSR forwards the cookie to the configured API.
- Production must use HTTPS and a public Better Auth URL consistent with the web BFF, especially for provider callbacks. Actual deployed cookie attributes, proxy/CORS configuration and OAuth callbacks are an operator acceptance gate. Local password-flow evidence is not an OAuth-provider test.

## Application authorization

The real AppModule registers AuthGuard globally before the business throttler. Only `/health`, `GET /v1/users/status`, `POST /v1/users/bootstrap`, `POST /v1/users/register` and `POST /v1/users/accept-invitation` are public Nest routes. Better Auth endpoints use their own verifier and the shared raw-handler security middleware.

| Operation | Session | API token |
| --- | --- | --- |
| Ordinary business GET/HEAD/OPTIONS | Active member or owner | Active bound member or owner and `read` scope |
| Ordinary business write | Active member or owner | Active bound member or owner and `write` scope |
| `/v1/users` list/invite/update | Active owner only | Rejected, including admin tokens |
| `PATCH /v1/users/registration` | Active owner only | Rejected, including admin tokens |
| `GET /v1/users/status`, `POST /v1/users/bootstrap`, `POST /v1/users/register` | Public | Public |
| `/v1/periods` and `/v1/export` | Active owner only | Owner role, method scope and `admin` |
| `POST /v1/tokens` | Active session, members cannot request `admin` | Rejected |
| `GET /v1/tokens` | Members see own metadata, owners see tenant metadata | `read`, own metadata unless owner with `admin` |
| `DELETE /v1/tokens/:id` | Own token or tenant owner | `write`, own token unless owner with `admin` |

Domain controllers may enforce additional authorization. A newly created controller is not live until its module is imported by AppModule.

## Invitations and account changes

- `GET /v1/users/status` is public and returns only `{firstUserAvailable, registrationOpen}`. `firstUserAvailable` is true only while the seeded tenant (first row by `created_at`, like every public tenant resolution) has zero users; no tenant means false. `registrationOpen` is the tenant's `tenant_settings.registration_open` (migration 0052), false when the row is absent. The endpoint never exposes user lists, emails or counts.
- `POST /v1/users/bootstrap` is public and accepts `email`, optional `name` (max 100) and a 12..128-character `password` — exactly the invitation-redemption policy. It works only while the seeded tenant has zero users: one transaction locks the tenant row `FOR UPDATE` and rechecks zero users under the lock, so it cannot race the operator's first-owner invitation or a concurrent bootstrap; any existing user (member or disabled) yields `bootstrap_taken` (409). A duplicate email yields `user_exists` (409). It creates the owner through the same `hashPassword` + local credential issuer path as invitation redemption and records `user.bootstrap_owner` with reason `public-bootstrap`. The 201 response mirrors the user DTO (`id`, `email`, `name`, `role`, `disabled`, `created_at`); no session or token is returned.
- `POST /v1/users/register` is public with the same body and policy. It is rejected with `registration_closed` (403) unless the owner set `registrationOpen=true`. It creates a non-owner member with exactly the invitation-redemption defaults (role `member`, `email_verified` false, name defaulting to the email local-part) and records `user.registered_public`. No session is returned.
- `PATCH /v1/users/registration` requires an active owner session (API tokens rejected, like the other owner-only user endpoints), accepts exactly `{registrationOpen: boolean}` with strict validation, upserts `tenant_settings` under the tenant lock and records `tenant.registration_policy_changed` with before/after values. Response is `{registrationOpen}`.
- The invitation flow is unchanged: invitations remain the owner-controlled path for adding users and the operator path for the first owner remains `OPERATOR.md`. Registration never grants the owner role and never bypasses the last-owner protections.

- `POST /v1/users/invite` accepts `email` and optional `role`, either `member` or `owner`. It returns `id`, `email`, `invite_token` and `expires_at` once. The token format is `vai_<64 lowercase hexadecimal characters>`.
- Only the invitation digest is stored under `invite:<sha256>` in the existing `verification` table. Ordinary invitations expire after 24 hours. Their existing untagged payload remains `{email, tenantId, role, inviterId}`. Issuance still requires an owner session; redemption locks and verifies the inviter as an active same-tenant owner.
- The operator-only `issueFirstOwnerInvitation` issues a `vai_` token with the same format and a 15-minute deadline from the current database clock. It locks the tenant and rejects any existing tenant user, including disabled users and members, or a globally existing email. Its payload is exactly `{kind: 'first-owner', email, tenantId, role: 'owner', name, reason}`. Issuance and `user.invite_first_owner` audit evidence commit together, without a token or digest in audit. CLI stdout returns only `id`, `token` and `expires_at` to a protected redirect. There is no public first-owner issuance endpoint, schema change or permission change.
- Redemption strictly validates either payload shape. Invalid JSON, unknown kinds, extra or missing fields, unsafe field types or text, invalid tenant UUIDs and invalid roles fail with `invalid_invitation`. No role or inviter defaults apply. First-owner redemption locks the tenant and rechecks that it has no users, rather than inventing an inviter or temporary owner. It preserves the operator's exact display name and records `user.bootstrap_owner` with the operator's reason.
- `DELETE RETURNING` consumes exactly one matching verification row. Ambiguous matches fail even if one duplicate has expired, because the identifier index is not unique. Consumption, user creation, the existing password hash/local credential issuer path and audit evidence share one transaction and roll back together on failure. Tenant locking serializes first-owner redemption with other user-creation and owner-change paths. Other pending invitations are not deleted while holding the tenant lock, avoiding reversed lock order.
- Deadlines are UTC timestamps. Redemption checks the current database clock after token consumption, after tenant/inviter locks and after hashing and writes, before the transaction returns. Transaction-start `now()` and the API host clock cannot extend validity across those waits. Concurrent redemption of one token can produce only one success; different first-owner invitations cannot create multiple users in the same empty tenant.
- `POST /v1/users/accept-invitation` accepts `token` and a 12..128-character password for both invitation types. Name, role, tenant and reason cannot be supplied by the recipient. No reusable password is returned to the inviter. Invitation delivery is manual, not SMTP; an agent-assisted setup uses the real browser vault password field, not chat or script input.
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

The AppModule-wide authentication and route/scope suite has been removed under the approved test reduction. The capital-classification suite retains actual AuthGuard and bearer authorization for its specific endpoints. `../common/security/http-security.spec.ts` checks production middleware and the raw Better Auth handler, not a real session or every private route. Log-redaction tests, CLI credential handling and the Web server-session test remain separate checks.

Ordinary password login, invitation concurrency, cookie signatures, account lifecycle and the full permission matrix are no longer automatically verified. No remaining API assertion establishes browser login or deployed OAuth behavior. Local database tests are authorized on the existing Docker development PostgreSQL under `../../../../AGENTS.md`; the native test cluster remains removed.

The first-owner invitation implementation is checked by API typecheck and lint. This change does not add tests or access a database, service, production environment or credentials. Actual operator issuance, redemption, deadline/concurrency behavior and browser login remain a separate execution gate.
