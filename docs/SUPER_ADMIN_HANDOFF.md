# Super Admin platform: handoff

Branch: `feat/super-admin-platform`. Base: `main` at `c343d87` (merge of PR #27).

This file is the recovery point for any coding agent continuing this work. It must be updated and committed with every checkpoint. Another agent should be able to continue from this file alone.

## 1. Objective

Add a platform-level `super_admin` role with its own login, dashboard and audited, server-enforced controls across all colleges. The existing Student, Driver and College Admin dashboards are not rebuilt. Their behaviour and isolation are not weakened.

The initial owner account is `nitishkumarsingh.cs@gmail.com`. It is provisioned through an explicit, operator-run process. It is never elevated automatically because an email matches.

## 2. Architecture decisions

Each decision is numbered `SA-ADR-NNN`. Superseded decisions are marked, not deleted.

### SA-ADR-001 Role identifier follows the existing convention
The existing roles are lowercase snake_case: `student`, `driver`, `admin`. The new platform role is `super_admin`. It is added to `ROLES` in `shared/src/domain.ts` and to the `users.role` CHECK constraint.

`admin` remains the College Admin role. The spec's "College Admin" is the existing `admin` role, so it is not renamed.

### SA-ADR-002 Platform users are not college members
Today `users.college_id` is `NOT NULL` (migration 004) and every tenant view filters on it (migration 005). A platform owner has no college. The plan:

- Migration 017 makes `users.college_id` nullable.
- A CHECK constraint enforces `(role = 'super_admin') = (college_id IS NULL)`. Every other role keeps a college.
- The existing `UNIQUE (college_id, id)` and composite foreign keys still hold, because PostgreSQL treats NULLs as distinct in unique constraints.
- The tenant views in `campus_tenant` must exclude `super_admin` rows, or they return rows with no college. This is verified by a test.

Risk: `AuthUser.collegeId` is typed `number` and is used by the existing routes. Super Admin requests must never reach college-scoped handlers with a null college. This is handled in the authorization layer (SA-ADR-004), not by letting null flow through.

### SA-ADR-003 Provisioning is explicit and operator-run, never automatic
- No migration, startup hook or request elevates an account. The existing `bootstrap-admin` CLI pattern is reused.
- A new CLI command, `npm run super-admin:provision`, takes the target email and requires an interactive confirmation or an explicit `--confirm <email>` flag. It refuses to run when `NODE_ENV=production` unless `SUPER_ADMIN_PROVISION_TOKEN` matches a runtime secret.
- If the account exists, the command changes the role in place. It keeps the existing `password_hash` unchanged. It revokes every session for that user in the same transaction and writes an audit event with the actor `cli`.
- If the account does not exist, the command creates it. The password is read from a hidden prompt or from `SUPER_ADMIN_INITIAL_PASSWORD_FILE`. It is never printed, logged or stored in clear.
- The command is idempotent. Running it again for an existing Super Admin does nothing and reports that.
- The `ops/recover-existing-admin` and `ops/review-admin-recovery` branches must be reviewed before this is implemented, because they touch admin recovery (see Known issues).

### SA-ADR-004 Platform authorization is separate from college authorization
Two middleware helpers are introduced:

- `requirePlatform()` allows only `super_admin`. It does not read `collegeId`.
- `requireCollege(role…)` is the existing pattern. It requires a non-null college and scopes queries to it.

Super Admin endpoints live under `/api/super-admin/*` and always use `requirePlatform()`. Every route that is college-scoped keeps its current guard. The existing `requireAuth(role…)` gives a Super Admin no access to college routes, so the isolation model is unchanged.

Cross-college reads are done through explicit platform queries that take a `college_id` parameter and are not routed through the tenant views.

### SA-ADR-005 Recent authentication for sensitive operations
Sensitive operations (role changes, college suspension, archival, session revocation for other users, password resets) require a recent re-authentication. The Super Admin session stores `reauthenticated_at`. A request is refused with `REAUTH_REQUIRED` when it is older than 5 minutes. The client re-prompts for the password before retrying.

### SA-ADR-006 Session and suspension rules
- Changing a user's role, status or college revokes all of that user's sessions in the same transaction, then disconnects their sockets.
- Suspending a college revokes sessions for its members, ends their active trips with the existing trip rules, and disconnects sockets. Its API requests are refused by the existing college check, and the check is not cached per request.
- Super Admin sessions use a separate cookie name (`campusbus_sa`) and a separate `/super-admin/login` route. Sessions for ordinary roles are refused on Super Admin endpoints even when the cookie is replayed.

The dedicated login URL is a convenience, not a security boundary. All checks run on the server.

### SA-ADR-007 Login rate limiting and failure handling
The current per-account lockout (5 failures in 15 minutes, ADR-005) and per-IP limits apply to `/api/super-admin/login`. Failures return the same response as an ordinary login. Limits are in memory, as documented in ADR-005, which is a known single-instance limitation.

### SA-ADR-008 MFA with TOTP
TOTP (RFC 6238) is implemented with a small, audited library or with Node's `crypto` HMAC, with no paid service. Secrets are encrypted at rest with a key from `SUPER_ADMIN_MFA_KEY` (runtime secret). Recovery codes are stored as hashes. MFA is required for `super_admin` and optional for other roles. This is implemented in a later checkpoint, and the schema is added in migration 017 or 018.

### SA-ADR-009 Audit trail for platform actions
The existing `audit_events` table is reused. New columns, if needed, are added by an additive migration. Each platform action records actor ID, action, target type and ID, college ID where relevant, outcome, request ID, and a sanitized before-and-after. Credentials, tokens, OTPs and hashes are never written. The API cannot update or delete audit rows, which is enforced by the absence of routes and by a database trigger added in the migration.

### SA-ADR-010 Last Super Admin protection
A transaction that would leave zero active `super_admin` accounts is refused. It locks the set of `super_admin` rows with `FOR UPDATE` before counting, so two concurrent demotions cannot both succeed.

Ordinary administrators cannot create, promote, edit or delete Super Admin accounts. Only the provisioning command (SA-ADR-003) can create one.

### SA-ADR-011 Dashboard design
The Super Admin dashboard reuses the admin dashboard's shell, tokens (`app.css`) and components (`DESIGN.md`, `ADMIN_DASHBOARD.md`). It is a separate route tree, `/super-admin/*`. It does not fork the design system. Responsive checks run at the widths in `DESIGN.md` and the spec (320, 375, 390, 768, 1024, 1280, 1440, 1920).

### SA-ADR-012 Global fleet and realtime
The platform-wide socket room `platform:fleet` is joined only after `requirePlatform()` is checked on the socket ticket. It reuses the existing `bus:update` events and the existing merge-by-version rule (ADR-007). Ordinary users cannot subscribe, and the rejection is tested.

## 3. Current implementation status

| Checkpoint | Scope | Status |
|---|---|---|
| 1 | Repository inspection, decisions, branch, draft PR, handoff | Done in this commit (documentation only) |
| 2 | Migrations, provisioning CLI, authentication, authorization | Server side done (section 12). Frontend sign-in and MFA pending. |
| 3 | Dashboard shell, navigation, neubrutalist components | Pending |
| 4 | Platform overview, college and user management | Pending |
| 5 | Fleet monitoring, routes, trips, synchronization | Pending |
| 6 | Incidents, announcements, audit logs, system health | Pending |
| 7 | Security hardening, regression tests, four-role integration | Pending |
| 8 | Final CI, preview verification, documentation | Pending |

## 4. Completed and pending tasks

Completed:
- Fetched `main`, inspected the migrations (001 to 016), `shared/src/domain.ts`, the auth middleware, and `CLAUDE.md`, `AGENTS.md`, `DESIGN.md`, `ADMIN_DASHBOARD.md` and `docs/ARCHITECTURE.md`.
- Created `feat/super-admin-platform` from `main`.
- Recorded architecture decisions SA-ADR-001 to SA-ADR-012 in this file.

Pending (Checkpoint 2 first):
- Migration 017: add `super_admin` to the role CHECK, make `users.college_id` nullable with the role/college CHECK, exclude platform rows from tenant views, add indexes for platform-wide queries.
- Provisioning CLI with the safeguards in SA-ADR-003.
- `requirePlatform()`, `/super-admin/login`, `/api/super-admin/*` session routes, step-up re-authentication.
- Integration tests: Super Admin login works, wrong password is refused, Student, Driver and College Admin get 403 on Super Admin routes, public registration cannot produce `super_admin`, modified bodies cannot elevate, session revocation on role change.

## 5. Database migration details

None applied yet. Planned for Checkpoint 2:

| Migration | Purpose | Reversibility |
|---|---|---|
| `017_super_admin_role.sql` | Extend role CHECK, nullable `college_id` with role/college CHECK, tenant view exclusion, platform indexes | Additive except nullable change. Rollback plan: restore NOT NULL only after no `super_admin` rows exist. |
| `018_mfa.sql` (planned) | TOTP secrets (encrypted), recovery code hashes, `reauthenticated_at` on sessions | Additive. |

Verification required before any merge: apply to a fresh database and to a copy of a populated database (the `campusbus_test` and the recovery drill from `docs/BACKUP_AND_RESTORE.md`). Production migrations are not run without explicit release approval.

## 6. Modified files

Checkpoint 1 (this commit): `docs/SUPER_ADMIN_HANDOFF.md` only.

## 7. Latest verification results

Checkpoint 1 is documentation only, so no tests were run. Baseline on `main` at `c343d87` was not re-run in this session. The existing `TEST_REPORT.md` records earlier results and is not a current verification.

## 8. Known issues and blockers

- **Existing admin-recovery branches.** `ops/recover-existing-admin` and `ops/review-admin-recovery` exist on the remote and were not reviewed. They must be read before Checkpoint 2 to avoid conflicting recovery logic.
- **Open PRs touching the same area.** PR #26 (`feat/fleet-setup-visibility`) and PR #17 (draft, `fix/dashboard-release-audit`) are open. Overlap with admin and fleet code must be checked before merge.
- **`gh` GraphQL is unavailable in this session.** `gh pr list` and `gh pr create` fail with HTTP 403. The REST API works: `gh api repos/nitishdotdev/campus-bus/pulls`.
- **Nullable `college_id` ripple.** Any code that assumes `user.collegeId` is a number will break for platform users. A full audit of `collegeId` usage is required in Checkpoint 2.
- **In-memory rate limits** do not share state across instances (ADR-005). This is acceptable for the current single Render instance only.
- **Physical-device, cloud and production claims** are not made by this work until they are run and recorded in `TEST_REPORT.md`.

## 9. Exact next steps for another coding agent

1. Read `CLAUDE.md`, `AGENTS.md`, `DESIGN.md` and this file.
2. Review `ops/recover-existing-admin` and `ops/review-admin-recovery` (`git log`, `git diff main...origin/<branch>`). Record the findings in section 8.
3. Grep `collegeId` and `college_id` usage in `server/src` to size the nullable change.
4. Write migration `017_super_admin_role.sql`. Add a test that it applies to a fresh database and to a populated one.
5. Update `shared/src/domain.ts`: add `super_admin` to `ROLES`, keep existing role checks exhaustive.
6. Implement `requirePlatform()` and the provisioning CLI with SA-ADR-003 safeguards.
7. Add the integration tests listed in section 4.
8. Run `npm run lint`, `npm run typecheck`, `npm test`. Record real counts in this file.
9. Commit, push to `feat/super-admin-platform`, update the PR description, and update section 3.

## 10. Checkpoint 2 findings (verified in this session)

### 10.1 Existing branches and PRs (reviewed, nothing modified)

- `ops/recover-existing-admin` (`1c5597a`) and `ops/review-admin-recovery` (`0f9c22c`) are already merged into `main` through PRs #5 and #6. Their diff against `main` is empty, so there is no unmerged conflict.
- The recovery workflow is a gated, manual, production-only action. It is restricted to the repository owner on `main` via `workflow_dispatch`, targets user ID 1 (an administrator who must be disabled), and requires a preflight fingerprint before any password change. It is not part of this work. It must not be run or reused for the Super Admin account.
- PR #26 (`feat/fleet-setup-visibility`, not draft) changes `server/src/routes/admin.ts`, `server/src/services/live.ts`, `Overview.tsx`, and adds `docs/FLEET_SETUP.md` and a test. It does not add migrations.
- PR #17 (`fix/dashboard-release-audit`, draft) changes client live-connection code and Chromium tests. It does not add migrations.
- Migration numbering: `main` ends at `016_driver_notifications.sql`. No open PR adds a migration, so `017` is free.

### 10.2 Verified baseline on this branch

Environment: Node 22.23.5, npm 10.9.9, local PostgreSQL 16 (`campusbus_test` and `campusbus_e2e` databases). Dependencies installed with `npm ci`.

| Gate | Result |
|---|---|
| `npm run lint` | Pass |
| `npm run typecheck` | Pass |
| `npm test` (shared) | 47 / 47 |
| `npm test` (server, including PostgreSQL integration) | 299 / 299 |

This baseline is for the branch as it is, which is `main` plus the handoff document only.

### 10.3 Schema findings that change the plan

1. **`users.college_id` is `NOT NULL`** (migration 004). It must be relaxed before any platform user can exist.
2. **Composite foreign keys reference `users(college_id, id)`.** These include `announcements(college_id, created_by)` and the assignment, trip and incident keys. Verified in a rolled-back transaction on the test database:
   - With `NOT NULL` in place, `UPDATE users SET college_id = NULL` fails with a not-null violation.
   - With `NOT NULL` dropped, the same update fails with `announcements_college_id_created_by_fkey`, because the key `(1, 2)` is still referenced.
   - **Consequence:** converting an existing administrator who has created any announcement, incident, assignment or trip into a null-college `super_admin` cannot be done without rewriting historical references. That changes the audit meaning of past records.
3. **`audit_events.college_id` is `NOT NULL` with a default of `campus_tenant.write_college_id()`** (migration 005). That default falls back to `existing-campus`. A platform-level audit row must set `college_id` to NULL explicitly, or it will be attributed to the existing college. `audit()` in `server/src/lib/audit.ts` does not pass a college, so it cannot be used for platform actions without a change.
4. **`campus_tenant.write_college_id()` also falls back to `existing-campus`** for `users` inserts. Platform user rows must be inserted with an explicit NULL.
5. **Bare `requireAuth()` routes read `user.collegeId`** without a role list. These are `public.ts` (7 routes), `serviceNotices.ts`, `auth.ts` (`/socket-ticket`), and `clientEvents.ts` (does not read college). A null-college user reaching them would fail inside `collegeDb`. This is a fail-closed error, but it must be replaced with explicit college-role lists, not left to fail.
6. **Login accepts a client-declared `role`.** `POST /api/auth/login` takes `role` from the body and checks it against the stored role. `loginSchema` uses `z.enum(ROLES)`, so adding `super_admin` to `ROLES` would let a Super Admin sign in through the ordinary login. The schema must be narrowed to college roles, and Super Admin login needs its own route.

### 10.4 Decision needed before Checkpoint 2 can continue

The provisioning design depends on how the owner's existing account is represented. Options:

- **A (recommended): platform capability on the existing account.** Keep the account's college membership and all its history unchanged. Add a `platform_admins` table with `user_id` as primary key and a foreign key to `users(id)`. Platform authority is derived from that row, not from the college. The owner signs in with the same password hash and gets platform routes in addition to College Admin access. This is additive, rewrites no history, and matches "does not require membership in a specific college to exercise platform-level authority". Tradeoff: `super_admin` is a capability rather than an exclusive role value, which departs from the four-role table in the spec.
- **B: convert the existing account in place.** Requires rewriting `created_by`, `resolved_by`, `reported_by`, and assignment references to a placeholder or another account, then nulling `college_id`. Changes who appears as the author of past records. Not recommended.
- **C: separate dedicated Super Admin account.** Clean role model, but it gets a new password. This contradicts the requirement to use the existing credentials.

Checkpoint 2 implementation (migration 017, role CHECK, nullable college, provisioning CLI, `/super-admin/login`) is on hold until A, B or C is chosen. Work that does not depend on this choice is listed in section 9.

## 11. Approved architecture: Option A (supersedes SA-ADR-001 role exclusivity, SA-ADR-002 and SA-ADR-003)

Approved by the owner. Recorded before implementation.

- **Roles stay `student | driver | admin`.** `super_admin` is not a role value. Platform authority is a separate capability.
- **`users.college_id` stays `NOT NULL`.** No account is converted or made college-less. No historical references are rewritten, and no placeholder accounts are created.
- **Platform authority lives in `platform_admins`**, a table keyed by the existing `users.id`. An active grant is a row with `revoked_at IS NULL`. Grants and revocations are audited.
- **Two independent access scopes on one account.** Every session has a `scope`: `college` (issued by the ordinary sign-in) or `platform` (issued only by the Super Admin sign-in, after a valid active grant is verified).
- **Ordinary College Admin sign-in is unchanged.** It issues `college` scope only. Having a grant does not give a college session platform powers.
- **Scope is enforced on the server.** `requireAuth()` accepts `college` scope only. `requirePlatform()` accepts `platform` scope only and re-checks the active grant and account status on every request, so revocation takes effect immediately. Client-declared roles, scopes or flags are never trusted.
- **A platform session does not reach tenant endpoints.** Tenant access is refused for platform scope. A secure, explicit switch issues a new `college` session for the same user. Switching back requires password re-entry.
- **Provisioning is an operator-run CLI.** It requires the owner to enter the existing account password at a hidden prompt, which verifies control of the account. It never changes the password hash. It is transactional, idempotent, audited, and it revokes the account's sessions. It refuses non-`admin` accounts and disabled accounts. It is not run at startup and not based on email matching. There is no public route.
- **Last platform administrator protection.** Revocations take a transaction-scoped advisory lock and refuse to leave zero active grants.
- **Audit.** `audit_events.college_id` is made nullable so platform-level records can be stored with an explicit NULL. Tenant views already exclude rows whose college does not match, so college administrators cannot see platform records. Platform audit rows never fall back to `existing-campus`.
- **Pending, not yet implemented:** college suspension (the `colleges` table has no status column yet), MFA, the dashboard, and E2E tests.

## 12. Current state (supersedes sections 3, 4, 8 and 9 where they differ)

### 12.1 Implemented and verified (commit `ae77569781cc3f9e8b052e024cb17be301e8b6ad`)

Server-side Checkpoint 2 under Option A.

| Area | Implementation | Files |
|---|---|---|
| Schema (additive) | `platform_admins` (user ID primary key, `revoked_at`, check that revocation is not before the grant). `sessions.scope` (`college` default, or `platform`). `sessions.reauthenticated_at`. `audit_events.college_id` made nullable. | `server/migrations/017_platform_admins.sql` |
| Session scope | Every session has a scope. Lookups join the active grant, and the grant requires role `admin`. The grant is read on every request. | `server/src/lib/sessions.ts` |
| Middleware | `requireAuth()` accepts college scope only. `requireSession()` serves account routes for either scope. `requirePlatform()` requires platform scope and an active grant. `requireRecentAuth()` enforces 5-minute step-up. | `server/src/middleware/auth.ts` |
| Account routes | `/me`, `/change-password` and `/logout` use `requireSession()`. `/me` reports `scope` and `platformAccess`. | `server/src/routes/auth.ts` |
| Platform routes | `POST /api/super-admin/login`, `GET /overview`, `POST /reauth`, `POST /switch-to-college`, `POST /sessions/revoke-all` (step-up), `POST /logout`. Rate limited on IP and account. | `server/src/routes/superAdmin.ts`, mounted in `server/src/app.ts` |
| Audit | `auditPlatform()` writes an explicit NULL college. The existing `audit()` is not used for platform actions because its default falls back to `existing-campus`. | `server/src/lib/audit.ts` |
| Operator CLI | `npm run platform-admin -- grant|revoke|list`. Grant needs the account's own password at a hidden prompt and never changes the hash. Revoke needs `--confirm` and refuses the last grant, using an advisory lock. Both revoke sessions and audit. | `server/src/cli/platform-admin.ts`, `package.json` scripts |

Checks performed in this checkpoint:
- Lint: pass. Typecheck: pass.
- Shared: 47/47. Server (including PostgreSQL integration): 316/316. The baseline was 299. The 17 new cases are in `server/test/integration.test.ts`, under "platform administration (Option A)".
- Existing tests that hardcoded the migration list (`migrations.test.ts`) were updated to include 017. The rollback-compatibility test models the previous backend with its own pre-017 session insert, and now expects 017 to apply. Its previous-backend cases still pass after 017, which is evidence that 017 is backward compatible.

Verified behaviour (each has a test):
- Ordinary College Admin sign-in is unchanged. Its session is college-scoped and gets no platform access, even with a grant.
- Platform sign-in refuses before a grant. Wrong passwords, unknown emails and missing grants all return the same response.
- A manipulated sign-in body (`role`, `scope`, `isSuperAdmin`) is refused with 400. The ordinary sign-in refuses `super_admin`.
- A platform session cannot reach college endpoints, the college route list, or socket ticket issuance.
- Students, drivers and unauthenticated callers cannot reach platform routes.
- A grant revoked directly in the database blocks the next request, with `PLATFORM_ACCESS_REVOKED`, even if the session was never revoked.
- Disabling the account blocks platform sessions and sign-in, and re-enabling restores them.
- Step-up is required for sign-out of all sessions. A stale or missing re-entry returns `REAUTH_REQUIRED`.
- Granting revokes the account's existing sessions. The password hash is unchanged. Grant and revoke are idempotent. The audit rows have a NULL college and contain no secrets.
- The last active platform administrator cannot be revoked.
- Historical records, composite foreign keys and college membership are unchanged. No user has a NULL college.

### 12.2 Known gaps and decisions still open

- **MFA (TOTP) is not implemented.** The spec requires "MFA support for platform access". The step-up mechanism exists, but a second factor does not. This is the next server task. Secrets must be encrypted at rest with a runtime key, and recovery codes stored as hashes.
- **College suspension is not implemented.** The `colleges` table has no status column. When it is added, suspension must not disable the platform owner's platform access, and must still block college sessions. This needs a decision on the status column and its migration.
- **Frontend pages are not implemented.** `/super-admin/login` and `/super-admin/dashboard` do not exist yet. The `/api/super-admin/*` endpoints exist. The client must also read `scope` from `/api/auth/me`.
- **Dashboard sections 3 to 6 of the spec (college, user, fleet, routes, trips, incidents, announcements, audit, system health, settings) are not implemented.** The overview endpoint returns only counts, the five most recent colleges and ten recent audit rows.
- **Platform-scoped WebSocket subscription is not implemented.** Socket tickets remain college-only, which is safe, but the global fleet room does not exist yet.
- **Not run yet:** Chromium, Firefox and WebKit E2E; accessibility and responsive checks; production build; `npm audit`; migration tests on a populated copy of the test database beyond the existing migration suite; CI; preview deployment.
- **Local environment note:** the sandbox PostgreSQL stopped once during the session and was restarted with `pg_ctlcluster 16 main start`. Its test password was set locally. Nothing about this affects the repository.

### 12.3 Production provisioning (not run, requires release approval)

1. Deploy the merged migration 017 with the normal release procedure. It is additive.
2. From an operator shell with production `DATABASE_URL`, run `npm run platform-admin -- grant --email nitishkumarsingh.cs@gmail.com`. Enter the account's existing password at the hidden prompt.
   Then run `npm run platform-admin -- enroll-authorize --email nitishkumarsingh.cs@gmail.com --confirm nitishkumarsingh.cs@gmail.com` and enter the password. The printed code is valid for 15 minutes and is needed once, on the first platform sign-in, in the enrollment code field.
3. Run `npm run platform-admin -- list` to confirm the grant.
4. Sign in at `/super-admin/login` once the frontend exists. Until then, `POST /api/super-admin/login` is the endpoint.

Do not run this against production without explicit release approval.

### 12.4 Exact next steps

1. Implement TOTP for platform sessions (SA-ADR-008). Add the encrypted secret and hashed recovery codes to a migration `018`, and enforce MFA at `/api/super-admin/login`. Add tests.
2. Add `colleges.status` in a new migration, implement college suspension with the rules in 12.2, and test that the owner's platform access survives it.
3. Build the client: `/super-admin/login`, `/super-admin/dashboard` with the sidebar from spec section 5, and a switch to the College Admin dashboard. Reuse `app.css` tokens and the existing shell patterns.
4. Implement the remaining dashboard sections, each with real backend data and tests, and record each one here.
5. Run the full gates: lint, typecheck, unit and integration, the production build, `npm audit`, Chromium, Firefox and WebKit E2E, accessibility and responsive checks at the spec widths. Record real counts. Do not claim a result that was not run.

## 13. Latest verified commit

Latest verified implementation commit: `b7cf9aab480903b651bb641ce510c31cd8f1a6cc` (Priority 1, MFA enrollment hardening). Earlier: `ae77569781cc3f9e8b052e024cb17be301e8b6ad`. This section is updated with each verified implementation commit. The handoff commit itself is not recorded here.

## 14. Earlier verified commit

Base: `c343d87fdd517c01f20a3858e8e0735d783e3805` (`main`).

The Checkpoint 1 commit SHA is recorded in the draft PR description, because a file cannot contain its own commit SHA.

## 15. Phase 1 status: platform authentication and MFA

Implemented on `feat/super-admin-platform`:

- Platform sign-in is two steps. `POST /api/super-admin/login` checks the password and returns a short-lived, single-use challenge, with no cookie. `POST /login/mfa` verifies a TOTP code (RFC 6238, SHA-1, 6 digits, 30 s, ±1 step) and only then issues a platform-scope session. `POST /login/recovery` accepts one of ten recovery codes and resets the authenticator.
- Enrollment shows the secret once, requires a verified first code, and returns recovery codes once. Enrollment, recovery and reset all revoke the account's existing sessions.
- Replay is blocked per factor (`last_used_step`). Challenges lock after five wrong codes and expire after five minutes.
- Sensitive actions (`/reauth`, recovery-code regeneration, sign-out of all sessions) need a password and a current TOTP code within five minutes.
- Secrets are sealed with AES-256-GCM under `PLATFORM_MFA_KEY`. Recovery codes are stored as HMAC-SHA256 hashes under the same key. The server refuses to start in production without the key.
- A college administrator cannot disable an account that holds an active platform grant (`PLATFORM_ADMIN_PROTECTED`, 409).
- Operator reset: `npm run platform-admin -w @campusbus/server -- mfa-reset --email <email> --confirm <email>`. It checks the password, revokes sessions and audits `platform_admin.mfa_reset`.

Schema: migration `018_platform_mfa.sql` (additive: `platform_mfa_factors`, `platform_recovery_codes`, `platform_mfa_challenges`).

Verification: shared 47/47, server 335/335 (including 25 platform integration tests and 11 TOTP/secret unit tests against the RFC 6238 vectors), typecheck and lint clean.

Not yet done: college suspension and lifecycle (Phase 2), the platform dashboard and MFA screens (Phase 3), dashboard sections (Phase 4), the platform WebSocket and its revocation interval (Phase 5), CI and preview verification (Phase 6).

## 16. Priority 1: MFA enrollment and recovery hardening

Implementation commit `b7cf9aab480903b651bb641ce510c31cd8f1a6cc`, pushed to `feat/super-admin-platform`.

Changes:
- Migration `019_platform_enrollment_authorizations.sql` (additive). Operator-issued enrollment codes: single-use, bound to one account, 15-minute lifetime, stored as SHA-256 hashes only, at most one open code per account.
- Enrollment needs a live code bound to the account. With no verified authenticator and no matching code, the password step returns 403 `ENROLLMENT_AUTHORIZATION_REQUIRED`. It creates no challenge, factor or session, and writes `platform.enrollment_refused`.
- The code is spent in the same transaction that verifies the factor. An expired code rolls enrollment back.
- CLI: `platform-admin enroll-authorize --email <e> --confirm <e>`. It checks the password, requires an active grant, and refuses when a verified authenticator exists. The code prints once. Audit `platform_admin.enrollment_authorized` never contains the code. `mfa-reset` also clears open codes and tells the operator to run `enroll-authorize` next.
- Decision, recovery codes: a recovery code is now an alternative second factor. It works only for an account whose authenticator is verified, and it issues a session only then. It no longer resets the authenticator. Previously it left the factor unverified and still issued a session, and the reset let the next password sign-in enroll. Replacing a lost authenticator now needs the operator path: `mfa-reset`, then `enroll-authorize`. Residual risk: a stolen password plus one unused recovery code signs in without TOTP, which is how recovery codes are meant to work. Owner to confirm this decision.
- Every `/api/super-admin` response is `Cache-Control: no-store, private` with `Pragma: no-cache`.
- Logger redacts `challenge`, `code`, `enrollmentToken`, `manualKey`, `otpauthUri` and `recoveryCodes`.

Migration numbering: 019 is now used by enrollment codes. College lifecycle moves to `020_college_lifecycle.sql`.

Verification (run in this session, local PostgreSQL 16):
- Lint: pass. Typecheck: pass.
- `npm test`: shared 47/47, server 341/341, 32 files passed.
- Platform block (`-t "platform administration"`): 32/32. New regression cases cover password-only refusal, malformed and foreign codes, code spent on enrollment, expiry rollback, recovery keeping the factor, wrong recovery codes, concurrent consumption of one challenge (one winner, one session), and no-store headers.
- Test-only fixes: migration list and count updated for 019. The platform suite uses a probe administration account for refusal paths so they do not exhaust the owner's per-account sign-in budget (5 failures per 15 minutes).

Not done in Priority 1 (carry forward):
- Controlled-clock replay and step-up tests. Current tests still move expiry in the database and clear the replay guard with `freshStep`.
- End-to-end sign-in through the browser, which needs the frontend (Priority 3).
- Rate-limit state is in memory (ADR-005). It is not shared across instances.

Next: Priority 2, college lifecycle (`020_college_lifecycle.sql`).


## 17. Priority 2: college lifecycle

Migration `020_college_lifecycle.sql` (additive). Adds `colleges.status` (`active`, `suspended`, `archived`; default `active`, so existing colleges are unchanged), `status_reason`, `status_changed_at`, `suspended_at` and `archived_at`. It also recreates `campus_tenant.colleges` with the same definition. Migration 014 defined that view with `SELECT *`, so Postgres had frozen its column list before the new columns existed.

Transitions (`server/src/services/collegeLifecycle.ts`): suspend (active to suspended), reactivate (suspended to active), archive (active or suspended to archived), unarchive (archived to suspended). Each runs in one transaction that locks the college row with `FOR UPDATE`. An invalid transition returns 409 `INVALID_TRANSITION`. Creation returns 409 `SLUG_TAKEN` on a duplicate slug.

Decisions:
- Suspension and archival end running trips only when the operator passes `endActiveTrips`. Without it the request returns 409 `ACTIVE_TRIPS` with the count, so an emergency trip is never ended silently. Owner to confirm this rule.
- Suspension and archival release the college's assignments and notify each driver with kind `revoked`. They also clear the live assignment on `bus_live`.
- Suspension and archival revoke only college-scope sessions of that college's users. Platform-scope sessions are not revoked, so platform administrators keep platform access while their college is suspended.
- Sockets of the college are disconnected through the `college-all:<collegeId>` room, which each socket joins on connect. The revocation announcement carries `collegeId`.
- Reactivation does not restore ended trips, released assignments or revoked sessions. Users sign in again and drivers are reassigned.
- Archival is reversible: unarchive moves the college to suspended, and reactivate then returns it to active.
- Every lifecycle audit row uses entity `college`, `college_id` NULL and a past-tense action (`college.created`, `college.suspended`, `college.reactivated`, `college.archived`, `college.unarchived`). Suspend and archive require a reason of 3 to 280 characters.

Enforcement while a college is not active:
- Login returns 403 `COLLEGE_SUSPENDED` or `COLLEGE_ARCHIVED` after the password is verified. The message carries no operational detail.
- `requireAuth` refuses the college's sessions with the same codes. Platform sessions are unaffected.
- Socket tickets are issued only for active colleges (`consumeSocketTicket` checks `c.status = 'active'`).
- `startTrip` and `recordTelemetry` call `assertUserCollegeActive` as the first statement in their transaction. That check takes a shared lock on the college row, so a concurrent suspension cannot commit in between.

Bugs found and fixed while testing:
- `recordDriverNotification` inserted without `college_id`, so the write took the tenant default. Outside a college-scoped connection, that default was `existing-campus`, and the composite foreign key refused the insert. The insert now takes the college from the assignment.
- The stale `campus_tenant.colleges` view described above. Trip start failed with `column c.status does not exist`.
- Audit names were built from the verb (`college.suspend`). They are now past tense, through a mapping in the transition table.

Verification (local PostgreSQL 16 in this session, not CI):
- Lint: pass. Typecheck: pass.
- `npm test`: shared 47/47, server 353/353, 32 files passed.
- Lifecycle block (`-t "college lifecycle"`): 11/11. It covers the suspend and reason rules, active-trip refusal and confirmed ending, the active-trip and driver effects, blocked login and socket refusal, the history sequence, and that historical rows and foreign keys survive.
- Migration list and count updated to 20 in `migrations.test.ts` and `rollback-compatibility.test.ts`.

Not done in Priority 2 (carry forward):
- Telemetry rejection for a suspended college is covered by the code path but has no dedicated test yet.
- Background jobs were reviewed. Retention is global and needs no per-college gate.
- No browser-level test of the suspension flow yet (Priority 3 and 6).

## 18. Approved college suspension rules (owner decision, recorded)

The owner approved these rules for suspension and archival. They supersede the earlier "confirmed ending" wording where they differ.

- Suspension or archival is refused while trips are active, unless the operator explicitly confirms controlled trip termination (`endActiveTrips`). The refusal reports the affected trip count (409 `ACTIVE_TRIPS`).
- Suspension or archival is refused while emergency incidents are unresolved, unless the operator acknowledges them (`acknowledgeOpenIncidents`). The refusal reports the count (409 `OPEN_INCIDENTS`). Open incidents stay on record under the same college and remain visible to platform operators.
- High-impact changes need recent authentication (`requireRecentAuth`), an explicit reason of 3 to 280 characters, and confirmation. The reason and recent authentication are enforced by the API. The confirmation step is in the Priority 3 interface.
- Affected drivers are notified with kind `revoked` when their assignment is released.
- Administratively ended trips are recorded with `trips.end_reason = 'administrative'` (migration `021_trip_end_reason.sql`). Driver-ended trips are `completed`. Administrative endings are never reported as normal completions, so they must not be shown as successful arrivals.
- Trip, assignment and incident history is preserved. Reactivation does not restart trips or restore assignments or revoked sessions.

Migration `021_trip_end_reason.sql` (additive) adds `trips.end_reason` and recreates the `campus_tenant.trips` view. Migration 006 defined that view with `SELECT *`, so its column list was frozen. The same trap was fixed for `colleges` in migration 020.

Regression coverage added: suspended-college telemetry is refused in the service layer and writes no sample. Suspension is also refused until open incidents are acknowledged, and the administrative end reason is asserted.

Verification (local PostgreSQL 16): lint and typecheck pass. `npm test` passes: shared 47/47, server 354/354. Lifecycle block: 12/12.

Not yet started: the Super Admin frontend (Priority 3), and the Priority 4 to 6 items.

## 19. Priority 3, increment 1: Super Admin sign-in, MFA, overview and college management (frontend)

Routes (`client/src/App.tsx`): `/super-admin` redirects to `/super-admin/dashboard`. `/super-admin/login` is the sign-in page. `/super-admin/dashboard` is guarded and shows the overview and colleges, selected with `?view=`. The platform session provider (`client/src/lib/platformAuth.tsx`) wraps only these routes. It accepts a session only when the server reports platform scope with access.

Built:
- Sign-in: password, then the authenticator code. First enrollment shows the operator-issued enrollment code field, the setup key, and then the one-time recovery codes behind an acknowledgement. Recovery-code sign-in is an alternative to the code, offered only when a verified authenticator exists. Setup keys and codes are kept in component state only, never in storage or logs.
- Session: the state is re-checked every 60 seconds. An expired session returns to sign-in with the notice "Your session ended. Sign in again." Sign-out ends the session on the server.
- Switch to College Admin: calls `switch-to-college`, then does a full load of `/admin`, so the College Admin app re-reads its own college-scope session.
- Overview: real counts from `GET /api/super-admin/overview`. Administratively ended trips are shown separately from completed trips. The server split this count in this increment.
- Colleges: list with status filter, search and pagination. Create college. Manage: detail with counts and history, and suspend, reactivate, archive and unarchive. Suspension and archival show the running-trip count and the unresolved-incident count, with the matching confirmation checkboxes. The operator must give a reason.
- Re-authentication: a REAUTH_REQUIRED answer opens a dialog for the password and an authenticator code. The action then runs again.
- Modal: focus moves in on open, Tab stays inside, Escape closes, focus returns to the opener, and page scroll is held.

Verification in this increment:
- Lint: pass. Typecheck: pass (`npm run typecheck` includes the client). Production build: pass. `npm test`: shared 47/47, server 354/354.
- Not yet verified in a browser. The E2E suite for the Super Admin pages is not written. Chromium, Firefox and WebKit runs, the responsive matrix and the accessibility scan are still outstanding, and they are Priority 6 items.

Not yet built (Priority 3 remainder and Priority 4): the sections for college administrators, users, global fleet, live tracking, routes and schedules, trips and assignments, incidents, announcements, audit logs, system health, and settings. The dashboard has no navigation to them, so there are no dead links. Idle-timeout expiry (beyond the 60-second session check) is not implemented.

## 20. Standing authorization (owner, recorded for every future session)

The owner has permanently authorised, within PR #28's approved scope, the following without asking again:
- writing and modifying source code, additive migrations, routine engineering decisions;
- adding and running tests, installing development dependencies;
- fixing implementation and CI failures;
- committing and pushing to `feat/super-admin-platform`, updating the PR description;
- verifying isolated preview deployments.

Do not ask whether to continue after a routine checkpoint. Stop only for unavailable credentials, missing permissions, irreversible operations, or fundamental architecture changes.

Not authorised without explicit release approval: merging PR #28, production deployment, production migrations, production secrets, provisioning the owner's production Super Admin account.

Commits use the configured identity (see the repository preferences of the owner). No AI attribution trailers or footers.

Approved decisions: Option A (section 11); dialog stacking and focus rules; 15-minute idle and 8-hour absolute platform session lifetimes (section 21).

## 21. Increment: dialog stacking and platform inactivity timeouts

Migration `022_platform_session_timeouts.sql` (additive): `sessions.last_active_at` and `sessions.absolute_expires_at`, with a constraint that platform sessions carry an absolute deadline. Existing platform sessions are backfilled.

Server:
- `PLATFORM_IDLE_MS` = 15 minutes, `PLATFORM_ABSOLUTE_MS` = 8 hours (`server/src/lib/sessions.ts`).
- `findSession` refuses a platform session that is past its idle or absolute deadline. College sessions are not affected.
- `createPlatformSession` sets both deadlines at sign-in. The absolute deadline is never extended.
- Idle refresh happens only for user-driven requests: `POST /api/super-admin/activity` (called by the client on real interaction, throttled) and any write. Background GETs, including `GET /api/auth/me` polling, never refresh the idle clock. Socket traffic does not touch the session.
- Refresh writes are throttled to once per 30 seconds.

Client:
- `dialogStack.ts`: one stack for modal dialogs. Only the top dialog handles Escape and Tab. Dialogs below are `inert`. Focus returns to the opener, or to the last control focused in the dialog now on top.
- `Modal` is built on the stack. Backdrop clicks close only the top dialog.
- The guarded action runner and the re-auth dialog both ignore a second request while one is in flight.
- A 401 expires the session only when the server reports `UNAUTHENTICATED`. A wrong re-auth password or code (401 `INVALID_CREDENTIALS`) shows an error and keeps the dialog open. This fixes a defect where it signed the operator out.
- `platformAuth.tsx` mirrors the server deadlines and reports activity on pointer and keyboard input, at most once a minute.
- `SessionTimeoutDialog`: a "Still there?" warning two minutes before the idle deadline.

Tests:
- Server: `server/test/integration.test.ts`, describe "platform session timeouts" (7 cases). Full server suite: 361/361 passed locally.
- Browser: `client/e2e/super-admin-dialogs.spec.ts` (10 cases, mocked Super Admin API, Playwright clock). Chromium: 10/10 passed locally. Firefox and WebKit not run yet.

Known limitations:
- The idle-timeout message is shown by the client when its own timer fires. When the server ends the session while the tab is in the background, the 60-second check shows the generic "Your session ended" message.
- Activity is client-reported from real input. The server cannot tell a human from a script that sends `/activity`, but it can only extend a session its holder already has.

Local test environment (not part of the repository): PostgreSQL 16 started from the `embedded-postgres` package under a non-root user, on port 5432. Chromium run with the installed headless shell via `CHROMIUM_PATH`.

## 22. Patch recovery to draft PR #28 (2026-12-11)

- Branch: `feat/super-admin-platform`; [draft PR #28](https://github.com/nitishdotdev/campus-bus/pull/28).
- Recovered implementation: [`2afde8bae1f638db42c56b2bda976fc38f885d50`](https://github.com/nitishdotdev/campus-bus/commit/2afde8bae1f638db42c56b2bda976fc38f885d50), a single commit on base `d3467b4df792cedf1ec0b870646c0cb9aed5b18a`. Original local commit: `2f189c06af7fc8134a5e7343e8f7c9736e6dcad7`. The published patch is exact: 15 files, 797 additions, 59 deletions. The configured Git author was verified.
- [GitHub Actions CI on the recovered implementation](https://github.com/nitishdotdev/campus-bus/actions/runs/48758619417) passed: 47 shared tests, 361 server tests, 5 release helper tests, and 124 browser tests each in Chromium, Firefox and WebKit. Lint, type checking, production build, the isolated database restore drill, and dependency audits passed. Three additional Chromium sign-in runs passed 5/5 each. The earlier local counts remain historical evidence in §21.
- Recovery preserved the original patch, including one extra trailing blank line flagged by `git diff --check`; no other whitespace issues were flagged.
- This handoff entry is documentation-only. PR #28 remains open as a draft; no merge, production deployment, production migration or production account provisioning was performed. CI used an isolated test database, not production.

## 23. Section 2: college administrator and user management

The supplied patch series was recovered in order on `feat/super-admin-platform` and is included in [draft PR #28](https://github.com/nitishdotdev/campus-bus/pull/28):

- Backend: [`628ef07529d3e46061b2a480c08ca78a727466bf`](https://github.com/nitishdotdev/campus-bus/commit/628ef07529d3e46061b2a480c08ca78a727466bf) (original `1362d56`): account administration service/routes and 17 integration cases, 4 files, +1,058.
- Accounts dashboard: [`491daad56c84440cc6dcfaeac996a3710468e881`](https://github.com/nitishdotdev/campus-bus/commit/491daad56c84440cc6dcfaeac996a3710468e881) (original `9a5ff68`): Accounts view and shared step-up UI, 6 files, +727/−90.
- Handoff recovery: [`27b87ac290a777f4c6410be2c99ab9244ac7e3a5`](https://github.com/nitishdotdev/campus-bus/commit/27b87ac290a777f4c6410be2c99ab9244ac7e3a5) (original `182ba11`), 1 file, +16. This section was renumbered to retain the earlier verification record.

The original author reported 378/378 server tests, lint, typecheck and a client build locally. The exact recovered patch-series [CI run](https://github.com/nitishdotdev/campus-bus/actions/runs/48765004332) was cancelled when later feature commits superseded it. The integrated audited head [`c1618aeb66d92c63491c035540fbb0c96cf93d4c`](https://github.com/nitishdotdev/campus-bus/commit/c1618aeb66d92c63491c035540fbb0c96cf93d4c) passed [GitHub Actions](https://github.com/nitishdotdev/campus-bus/actions/runs/48777053528): 47 shared, 392 server and five release-helper tests; 128 browser tests each in Chromium, Firefox and WebKit. The Accounts filter and step-up session revocation scenario passed on all three engines. Lint, typecheck, build, backup/restore and dependency audit gates also passed.

Decisions at the original recovery checkpoint:
- Accounts keep their college. There is no reassignment of an existing account, because historical rows are bound to `(college_id, user_id)`. Administrators can be created in an active college.
- Every mutation needs recent step-up (5 minutes, password and TOTP).
- Platform-granted accounts cannot be suspended or password-reset from this interface. No operator can act on their own account there.
- Platform audit rows have a NULL college, and the target college is stored in `meta.collegeId`.
- The original temporary-password flow was replaced by account setup/reset links in later commits; see §25. The missing audit history index and Accounts browser coverage at the original checkpoint were also addressed by the subsequent work.

This is draft-branch verification only. No merge, production deployment, migration or account provisioning was performed for this recovery.

## 24. Section 3 — platform fleet

Remote recovery base: `27b87ac290a777f4c6410be2c99ab9244ac7e3a5`. The Section 2 implementation is present in the base.

The Fleet tab reads the registered bus directory and live state across colleges, including buses without a `bus_live` row. It uses the existing map, bus versions, shared freshness rules and telemetry events. Directory filters and paging operate on the authorized fleet snapshot. The map excludes invalid or absent fixes. College lifecycle and route metadata are read from the database and refreshed independently.

Platform-scoped sessions can exchange an origin-bound, one-time ticket for the existing Socket.IO connection. The platform fleet room requires an explicit subscription. Its socket joins no college tracking, chat or assignment room. Authorization is rechecked before snapshots and deliveries, and on a periodic sweep while idle. Neither ticket issuance nor WebSocket traffic extends inactivity. Revocation notifications and the existing absolute-expiration timer close affected connections.

Verification and subsequent work are recorded in later entries.

## 25. Platform operations, security, and Section 2 follow-through

- Accounts: the platform create/reset controls deliver 30-minute setup and reset links through transactional email. The database stores a token hash and binds it to the account, email, purpose and account version. Link redemption is atomic, and password changes revoke existing sessions. Existing users verify their account email from Change password before a reset link is available. Platform-granted accounts remain protected.
- Email delivery uses the Resend API, with `ACCOUNT_MAIL_API_KEY`, `ACCOUNT_MAIL_FROM` and `ACCOUNT_MAIL_ORIGIN` configured together. Missing configuration disables issuance. No production provider or credentials were configured in this session. Existing college-admin temporary-password flows remain separate.
- Audit history: migration 023 adds `(entity, entity_id, created_at DESC, id DESC)` for account and college detail lookups. Migration 024 adds append-only enforcement and distinct platform authorship for announcements and incident resolution.
- Platform operations: routes with ordered stops and schedules, trip and assignment directories with administrative end/release, incident resolution, college-targeted announcement publishing/unpublishing, audit history, database health checks, and MFA recovery code/session controls.
- Platform and college dashboards receive scoped invalidation messages. Student and Driver announcements refresh upon publication or removal, College Admin incident and announcement lists respond to changes, and the platform operational lists subscribe explicitly. Workflow details remain behind the corresponding API authorization.
- Migrations 023–025 were exercised on isolated PostgreSQL 16. The 384-test server suite included platform socket expiration and revocation, and the setup/reset suite used a captured fake mail transport. Chromium passed both focused Accounts and Fleet browser tests. The 320 px fleet scenario ran a WCAG axe scan. Full verification after the realtime and route controls is tracked in the next checkpoint.

## 26. Transport management and release verification

The platform routes and schedules view can create routes, edit route metadata and status, replace and reorder stops, and replace schedules. Assignment creation selects a college and uses its eligible drivers, buses and routes. The validated assignment and route-detail writes share service functions with the existing College Admin paths. Platform route disable checks for active trips and assignments. The operator can end a trip or release an assignment before disabling a route.

The PostgreSQL regressions cover assignment creation and release, attempted cross-college assignment, route write and schedule isolation, append-only audit history, college-targeted announcements, incident attribution, and an announcement update reaching the four authorized roles while a second college receives no update.

Production readiness depends on the usual deployment gates and configuration of the account email delivery environment. Verification in this session uses isolated PostgreSQL and a mocked delivery provider. No production migration, deployment, secrets change, or provisioning was performed.

Account session counts now exclude platform sessions past idle or absolute expiration. The focused PostgreSQL platform suite passed 27 tests including that count, four-role notification delivery and cross-college isolation.

## 27. Audit request correlation

Platform audit events include a sanitized outcome and a server-generated request ID for HTTP requests. The same ID is returned in the response header, carried through the Vercel proxy, logged by the API, and searchable from the audit list. Existing audit rows remain readable. The PostgreSQL suite verified that a platform incident resolution can be found by its actual response request ID and that its outcome survives the write.

## 28. Independent release audit

The security and browser audit, production checklist, exact release/rollback sequence, and owner provisioning procedure are in [the release audit](SUPER_ADMIN_RELEASE_AUDIT.md). The explicit production decision is **NO-GO**. The requested baseline passed all three browser engines. The follow-up hardens MFA enrollment replacement, credential and grant transitions, college scope switching, reused email-link tabs, and the dashboard header. The complete browser screenshot index is in [the verification directory](verification/super-admin-release/README.md).

The production API currently serves the pre-platform release, with migration 016 the latest recorded version. Render is configured to deploy `main` after checks and migrate during startup. Evidence did not establish the required effective production mail and MFA configuration. The branch Preview returned `503 BACKEND_UNAVAILABLE`, with no PR #28-scoped backend bindings visible. The inspected production database returned no matching existing account for the requested owner email. No production resource was changed.
