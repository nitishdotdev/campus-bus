> Historical evidence only. For current instructions use [release acceptance](RELEASE_ACCEPTANCE.md).

# CampusBus Super Admin release audit

**Production decision — NO-GO**

The production API is healthy on revision `803ebc0d56584ed06a59b652ecddff0a0c2b96f1`. The read-only inspection of the CampusBus Production Neon project found 16 recorded migrations, ending with `016_driver_notifications.sql`. Release migrations, production account provisioning and live test mail were outside this audit's authorization.

## Verified checkpoints

- The requested baseline, `fa7e413b644388aac689ce422b53268b523ee16e`, passed the verify, Firefox and WebKit jobs, with 126 browser tests in each engine. [Exact baseline CI](https://github.com/nitishdotdev/campus-bus/actions/runs/48772846676)
- The browser and PostgreSQL evidence below uses the audit changes on an isolated PostgreSQL 16 database. The active PR checks identify the exact published audit head. [Draft PR checks](https://github.com/nitishdotdev/campus-bus/pull/28/checks)

## Independent security findings

| Finding | Risk | Change |
| --- | --- | --- |
| An unfinished MFA enrollment challenge survived replacement of its operator authorization. | An old challenge could outlive the operator's decision to issue a replacement authorization. | Reissuing an authorization invalidates earlier pending enrollment challenges. Challenge completion, enrollment changes, credential changes and grant changes lock the account in a consistent order. |
| A disabled grant holder counted as a remaining administrator. Grant and suspension checks also ran on opposite sides of the user row lock. | Revoking the last usable grant could lock operators out. Concurrent changes could leave an unusable grant. | Count only active eligible administrators. Check the grant after locking the user row for account disable and password link redemption. CLI grant, revoke, authorization and factor reset revalidate their state under lock. |
| Simultaneous scope-switch requests could both issue a college session, and a switch could discard platform access while the home college was suspended. | One platform credential could mint multiple sessions. An operator could lose the active platform session before reaching a usable college portal. | Atomically claim the current live session and require an active home college before switching. Use the college session TTL for the replacement cookie. |
| Password changes and step-up used authentication results that could become stale before the subsequent write. | A concurrent account change could outpace the operation that relied on the old password or session. | Compare the password under the account update, recheck the session, invalidate pending MFA, rotate sessions transactionally and refuse stale step-up writes. Read the wall clock when checking MFA expiration after a row lock. |
| Fleet stop tooltips treated the route code as Leaflet HTML. | A route code could inject markup into another operator’s map. | Escape the route code at the stop-tooltip sink and verify that labels display as literal text. |
| A second account email link in an already-open tab retained the prior link form. | An owner could be prevented from completing setup or recovery in that tab. | Reload the form on fragment changes and remove the newly received fragment from browser history. |
| The platform dashboard rendered its bus artwork at intrinsic SVG size. | The brand displaced navigation and dashboard content. | Bound the SVG size using the existing dashboard brand container and added a browser assertion. |

Source review covered tenant query scoping and composite foreign keys, explicit platform guards, parameterized SQL, React-rendered user content and map escaping, Origin and CSRF checks, protected link redemption, audit metadata filtering, and server-side session and socket deadlines. The password and TOTP flows use server-generated session material. Recovery code consumption is conditional in PostgreSQL. Password links bind a hash to purpose, email and account state. Audit events are append-only at the application database layer. Tested browser actions are recorded below. The review was source analysis and application verification rather than an external penetration test.

Render reports **one Free instance**. Process-local rate limits share a single budget within that process and reset when it restarts or sleeps. Free-instance sleeping interrupts persistent WebSockets. Horizontal scaling would create independent rate-limit counters and separate Socket.IO rooms. Before scaling, provide a shared rate-limit store and a supported realtime fan-out mechanism and verify revocation and rate-limit behavior across instances. For continuous production tracking, use an always-on service and verify it under realistic traffic.

## Isolated browser and four-role evidence

The test used real CampusBus HTTP and Socket.IO, a test Vite proxy, a separate PostgreSQL 16 database, synthetic accounts, and an intercepted mail-provider response. Chrome completed actual CLI-authorized TOTP enrollment and the password setup link. College Admin endpoints created the bus, route, stops, schedule, driver and assignment. A driver fix reached Student, College Admin, and Super Admin subscriptions with the same accepted position. The second college received no announcement and could not request the first college's live route. Incident changes reached platform and college subscribers, and resolution appeared on the college endpoint. The completed and administratively terminated trips remained distinguishable. A reset link for the established administrator was also delivered and redeemed in the same browser tab. Session revocation and college suspension severed college access. The scope switch returned the owner to College Admin and refused the old platform endpoint.

All twelve platform sections were opened from the dashboard navigation with populated isolated data. At 320, 375, 390, 768, 1024, 1366, 1440 and 1920 px, no page exceeded its viewport width. Each section passed automated WCAG A/AA scans at 390 px. No dashboard API request failed during those captures. Existing Student, Driver, and College Admin browser cases are part of the full three-browser CI suite. The audit exercised representative mutations and dialogs along with the integrated workflow. Fourteen representative dialogs fit at 320 × 680, contained keyboard focus and dismissed with Escape. Fleet filtering and health refresh were verified in the same run. The audit did not manually exercise every validation error.

[Dashboard captures](verification/super-admin-release/README.md)

## Preview and production bindings

- The Vercel deployment linked to the requested SHA built successfully. Its authenticated readiness request returned **503 `BACKEND_UNAVAILABLE`**. Vercel lists the backend origin, socket origin and proxy secret for the older **`feat/production-ui-ux-refinement`** staging branch and Production. None of those preview bindings is assigned to **`feat/super-admin-platform`**. [Protected preview](https://campus-bus-yjtp-qnwtjv06i-nitishsolves-projects.vercel.app/)
- Existing Render staging targets the older branch with automatic deployment disabled. Neon lists a separate PR 21 staging project, but the audited branch has no verified end-to-end binding to it. The audited preview's database, authenticated MFA, account email and WebSockets cannot be verified until those branch-specific bindings point to an isolated deployment on the same revision. No authenticated preview probes were pointed at production.
- Render direct production bindings do not list `PLATFORM_MFA_KEY`, `ACCOUNT_MAIL_API_KEY`, `ACCOUNT_MAIL_FROM`, or `ACCOUNT_MAIL_ORIGIN`. The provider's name-only listing excludes linked environment groups. Verify effective values in the production dashboard without printing them. MFA is required on production startup for this branch. The account email feature requires the three mail variables together. The API key must be restricted to mail sending where supported, `ACCOUNT_MAIL_FROM` must be a bare mailbox on a verified sender domain, and `ACCOUNT_MAIL_ORIGIN` must be the HTTPS frontend origin present in the API allowlist. The intended sender and live deliverability remain unverified. A future approved mail test should target an isolated fixture account and controlled mailbox on the confirmed sender domain.
- Production Render tracks `main` with **checksPass** auto-deployment. Its active start command is `npm run db:migrate && npm start`. Merging can therefore start production deployment and migration automatically after checks. The GitHub production workflow can then deploy Vercel once the backend is ready and the merge SHA is green, when `CAMPUSBUS_DEPLOY_ENABLED` is true. GitHub returned HTTP 403 when reading the variable, so its present value is unknown to this audit. [Release workflow](../.github/workflows/production.yml)

## Controlled release and rollback sequence

1. Keep the PR in draft until all gates on the release head pass and a matching authenticated preview uses a verified separate database. Confirm the effective production bindings and sender. After explicit release approval and **before merge**, place both Render auto-deployment and Vercel production release automation under the release operator's control. Verify the effective gates independently. Save the currently healthy Render deploy and Vercel deployment IDs and working origins.
2. Use an authorized direct, TLS-verified production database connection. Confirm the target and latest migration with `SELECT version, applied_at FROM public.schema_migrations ORDER BY version`. Take a secured custom dump using `npm run db:backup -- /approved/backup/campusbus-pre-release.dump`, and record its SHA-256, time, release SHA, and Neon recovery point. Use approved storage. Run `npm run verify:recovery` against an isolated disposable PostgreSQL service, and verify the actual backup by restoring it to a controlled isolated database under the organization's production-data handling rules. Record restoration and baseline row-count and constraint checks. Never point the drill or an isolated preview at production credentials.
3. An isolated migration rehearsal restored a 016 fixture backup, applied exactly 017–025, reapplied with no pending migrations, and preserved the account ID, role, college, password hash, attribution and fixture rows without creating a platform grant. The runner applies files in order with a database advisory lock and commits one file at a time. Its production environment validation runs before opening a connection. The approved release runner must have the runtime configuration as well as a direct migration DSN.

| Migration | Change |
| --- | --- |
| 017 | Platform grants, scoped sessions, and platform audit records |
| 018 | Encrypted TOTP factors, short-lived challenges and hashed recovery codes |
| 019 | Operator-issued MFA enrollment authorizations |
| 020 | College lifecycle state |
| 021 | Explicit trip end reason |
| 022 | Platform idle and absolute deadlines |
| 023 | Audit entity history index |
| 024 | Cross-college operations attribution and append-only audit enforcement |
| 025 | Account email verification and hashed setup/reset links |

4. After the release owner approves, deploy the reviewed merge SHA using the controlled production workflow. Apply `npm run db:migrate` with the authorized direct DSN or let the approved Render startup run it. A failed file rolls back that file and stops startup. Confirm the history reaches 025 exactly once before traffic moves. Confirm original record counts and tenant ownership for users, assignments, trips and announcements, absence of unexpected grants, foreign-key integrity, and that lifecycle defaults are valid. Deploy and verify Render readiness and `X-CampusBus-Revision` first. Deploy the Vercel frontend for the same SHA, then verify frontend revision metadata, authenticated proxy and WebSockets, allowed Origin, secure session cookies, and scoped access. Run the existing production smoke suite only in the approved release window.
5. If migration application fails, inspect the recorded version and the failed file. Earlier committed files remain applied. Avoid down migrations during an incident. If the new application fails after migration, redeploy the known-good backend and revert the frontend in the verified compatible order. Before rolling the old backend back after enabling platform writes, assess migration 024's cross-college attribution and any platform-authored rows. Any restoration that would discard committed writes requires separate approval, reconciliation and a verified recovery point. Keep auto-deployment controlled until the investigation ends. [Existing deployment guide](DEPLOYMENT.md) · [Backup and restore guide](BACKUP_AND_RESTORE.md)

## Owner provisioning after release approval

A read-only lookup in the inspected **CampusBus Production** database returned zero rows for the requested owner email. Keep this procedure paused until the release owner reconciles the service's database binding and identifies the existing account behind that address. If the expected account cannot be found, stop. A separate reviewed account-recovery decision is needed to preserve the user's existing ID, password hash and related records.

Run from the deployed release in an approved interactive operator terminal that already has the correct server environment and database binding. These commands preserve the existing account's ID, role, college membership, password hash and history. The grant requires a usable existing College Admin account. Verify the target in the correct database through the operator procedure before granting. Enter the existing password at the CLI prompt.

```bash
npm run platform-admin -- list
npm run platform-admin -- grant --email nitishkumarsingh.cs@gmail.com
npm run platform-admin -- enroll-authorize --email nitishkumarsingh.cs@gmail.com --confirm nitishkumarsingh.cs@gmail.com
```

Open the approved frontend's `/super-admin/login`. Enter the existing account credentials. On the enrollment prompt, enter the CLI code within 15 minutes. Add the displayed setup key to the authenticator, then enter a current six-digit code. Store the recovery codes in the owner's approved password manager or secure offline storage and close the one-time display. Verify overview and fleet access. Use **Switch to College Admin** to rotate into the home college's scope. A return to the Super Admin dashboard requires platform sign-in again.

Use a single saved recovery code for emergency MFA login when the authenticator is unavailable. Once secure access is restored, replace the recovery codes from Settings. For a lost or compromised authenticator, the operator can reset the factor and issue a new enrollment code:

```bash
npm run platform-admin -- mfa-reset --email nitishkumarsingh.cs@gmail.com --confirm nitishkumarsingh.cs@gmail.com
npm run platform-admin -- enroll-authorize --email nitishkumarsingh.cs@gmail.com --confirm nitishkumarsingh.cs@gmail.com
```

The operator reset revokes all sessions and invalidates the old factor and recovery codes. It requires the current account password. Account password recovery for a platform grant holder follows the established privileged operator procedure. Platform account provisioning and recovery commands above were exercised only with synthetic local accounts.
