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
| 2 | Migrations, provisioning CLI, authentication, authorization | Blocked on a design decision (section 10.4). Baseline verified (section 10.2). No code changed. |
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

## 12. Latest verified commit

Base: `c343d87fdd517c01f20a3858e8e0735d783e3805` (`main`).

The Checkpoint 1 commit SHA is recorded in the draft PR description, because a file cannot contain its own commit SHA.
