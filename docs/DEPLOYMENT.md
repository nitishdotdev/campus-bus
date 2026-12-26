# CampusBus deployment

## Topology

| Host | Production endpoint | Responsibility |
| --- | --- | --- |
| Vercel | https://mycampusbus.vercel.app | React/Vite SPA, static assets, SEO and the same-origin HTTP API proxy |
| Render | https://campus-bus-klef.onrender.com | Express API, direct Socket.IO and health checks |
| Neon | Existing PostgreSQL database behind Render | Users, sessions, fleet, trips, telemetry and short-lived socket tickets |

The browser sends `/api/*` to its own Vercel origin. The Vercel routing table sends those requests to a Node function before the SPA fallback. It forwards the original browser Origin, host-only session cookie and CSRF token to Render. Vercel's response sets the browser cookie on the frontend origin. Socket.IO connects directly to Render with an authenticated single-use ticket in the Socket.IO authentication packet. The proxy never handles WebSocket traffic.

## Database identities and rollout

Use a fresh isolated Neon database for preview. Keep the owner login out of Render, Vercel and both runtime URLs. Take a verified backup before an approved upgrade. Rehearse the migration and restoration on an isolated database first.

1. The database owner (`migration_owner`) owns all schemas and migration objects. Create a distinct plain LOGIN role for each college, and a separate platform runtime login, without role memberships, object ownership, schema creation, or elevated privileges. Use password prompts or a secret manager. Neon console-created roles may inherit administrative rights and will fail the startup check.
2. Run `npm run db:migrate` from a trusted migration job with only the **direct** `MIGRATION_DATABASE_URL` and `DATABASE_SSL=require`. The job serializes migrations using a session advisory lock. Each file has its own transaction and a five-second lock timeout or lower.
3. Using the same owner via a secure libpq service profile with TLS verification, execute `server/runtime-grants.sql` with the exact college ID, its distinct tenant role, and platform role. Repeat for each college after upgrades and restores. Verify that the immutable `campus_authz.runtime_identities` mapping is correct and that runtime roles cannot alter it. The grants target named objects only. Provision fresh runtime logins when replacing older broad grants.
4. Bind `DATABASE_URL` to the platform login and `TENANT_DATABASE_URLS` to the secret JSON map of college IDs to their own distinct login URLs on the same database and host. Optional `DATABASE_DIRECT_URL` uses the platform login on its direct endpoint. Keep the aggregate runtime connection count within `DATABASE_POOL_MAX=10`, plus one direct LISTEN connection. Render starts with `npm start`, without migration credentials, and fails closed if isolated runtime workers cannot start. Keep automatic deployment off during controlled cutover. Verify `/api/ready`, sign-in, role boundaries, a trip, a socket revocation and the audit trail before traffic.
5. A tenant login operates only through scoped views and the live projection; PostgreSQL resolves its immutable college from `session_user` and rejects a conflicting transaction context. The platform login serves authorized cross-college operations, authentication, analytics and retention. Granting platform access and issuing MFA enrollment authorizations remain separate operator operations. The Docker image runs a supervisor that uses setpriv to launch the gateway, platform and one active college worker under distinct unprivileged Linux UIDs. Each college retains its own UID across idle eviction. setpriv clears supplementary groups and the capability bounding set and requires no-new-privileges before exec. Workers check their own real and effective IDs and deny access to the supervisor environment before opening connections. Closing a private pipe retires a worker without cross-UID signal permissions. Workers share read-only application code. Never mount secrets or a checkout into the container. Only the supervisor receives all runtime URLs. The gateway has no SQL login. Each college receives its own restricted login and scoped broker capabilities. The platform receives no college credentials. The supervisor has no public listener. It validates all bindings before serving and retires idle workers after 60 seconds. Verify the canary in the image and readiness on Render before switching traffic.

On a failed rollout, keep traffic on the last compatible version. Do not start a legacy backend against transferred memberships without checking its handling of retired logins. Do not put the owner secret back into the web service.

## Production configuration

Use the existing services and database. Confirm the Render GitHub repository and main branch, the Vercel project owning the frontend alias, and the existing Neon binding from the provider dashboards before cutover. Keep credentials in provider settings. A shared high-entropy secret authenticates Vercel's forwarded client address to Render.

| Where | Setting | Production value |
| --- | --- | --- |
| Vercel project | Root / framework / Node | `client` / Vite / Node 22 |
| Vercel project | Install / build / output | `npm --prefix .. ci` / `npm --prefix .. run build:web` / `dist` via `client/vercel.json` |
| Vercel Production | `CAMPUSBUS_BACKEND_ORIGIN` | `https://campus-bus-klef.onrender.com` |
| Vercel Production | `VITE_SOCKET_URL` | `https://campus-bus-klef.onrender.com` |
| Vercel Production | `VITE_API_BASE_URL` | Unset or empty for same-origin `/api` |
| Vercel Production and Render | `API_PROXY_SECRET` | The same randomly generated value (at least 32 characters) |
| Render production | `PLATFORM_MFA_KEY` | 32 random bytes, base64. Required: the server refuses to start in production without it. Set once; changing it makes existing platform authenticators unreadable. |
| Render production | `PASSWORD_RECOVERY_KEY` | Dedicated 32+ character random key for student/driver password-recovery OTP HMACs. Required in production when transactional email is configured (returns `503 PASSWORD_RECOVERY_NOT_CONFIGURED` if unset; never reuses `API_PROXY_SECRET` or `ACCOUNT_MAIL_API_KEY`). |
| Render | `DATABASE_POOL_MAX` | Optional. Aggregate bounded runtime connection budget across platform and tenant workers (`2`–`50`, default `10`), excluding the dedicated platform LISTEN connection. Each worker requires at least two. Check Neon's connection budget before raising. |
| Vercel build (optional) | `VITE_FIELD_SURVEY` | Optional. Set `false` to hide College Admin stop survey controls. Capture requires a user action and browser permission. Demo sessions never capture GPS. |
| Render | Build / start | Dockerfile (Node 22) / `npm start` |
| Render | `NODE_VERSION`, `NODE_ENV` | `22.23.5`, `production` |
| Render | `APP_ORIGINS` | `https://mycampusbus.vercel.app` |
| Render | `COOKIE_SECURE`, `SERVE_CLIENT`, `TRUST_PROXY` | `true`, `false`, `1` |
| Render | `DATABASE_URL`, `TENANT_DATABASE_URLS`, `DATABASE_SSL` | Platform login and immutable per-college login map on the same Neon endpoint / `require` |
| Render | `ALLOW_SIMULATED_GPS`, `DEMO_PASSWORD` | `false`, unset |
| Render | `DATABASE_DIRECT_URL` | Optional. Direct, non-pooled Neon URL for the revocation listener. Unset uses the main URL without `-pooler`. |
| Render | `LOGIN_FAILURES_PER_ACCOUNT`, `LOGIN_FAILURES_PER_ADDRESS`, `LOGIN_WINDOW_MINUTES` | Optional. Defaults `5`, `200`, `15`. Change only with the institution's agreement. |
| Render | Health and auto-deployment | `/api/ready`, keep auto-deployment off during rehearsed, controlled release |
| GitHub environment `production` | `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `VERCEL_TOKEN` | Existing Vercel scope, project and authorized deploy token as secrets |
| GitHub environment `production` | `SMOKE_EMAIL`, `SMOKE_PASSWORD` | Existing designated production administrator as secrets |
| GitHub environment `production` | `SMOKE_STUDENT_EMAIL`, `SMOKE_STUDENT_PASSWORD` | Existing active production student designated for smoke tests |
| GitHub environment `production` | `SMOKE_DRIVER_EMAIL`, `SMOKE_DRIVER_PASSWORD` | Existing active production driver designated for smoke tests |
| GitHub environment `production` | `CAMPUSBUS_AUDIT_DATABASE_URL` | Optional TLS connection for the manual admin audit, using a read-only role on the existing production branch |
| GitHub repo variable | `CAMPUSBUS_DEPLOY_ENABLED` | Set to `true` after the deploy settings are ready |

Render sets `PORT` and `RENDER_GIT_COMMIT`. The API build stamps its checkout SHA into the artifact and checks it against `RENDER_GIT_COMMIT` when available. The running API reports the artifact revision on successful readiness. The production workflow stamps the Vercel build with the same release SHA and verifies it at the production alias. Remove any old Render `PUBLIC_SITE_ORIGIN` binding from the frontend-serving release. The Vercel root sends the canonical HTTP link and serves the sitemap. SPA account routes and direct `/index.html` are marked `noindex`.

Preview deployments use Preview-scoped values with their own exact frontend origin in the isolated Render service's `APP_ORIGINS`. The proxied API requires a backend and shared secret and returns a safe unavailable response for unconfigured previews. Keep Preview deployments away from the production database, and leave the preview's socket URL unset until an isolated backend exists. Local development continues using the Vite proxy.

### Onboarding a new institution under isolated runtime

A production Super Admin creates the institution in **Suspended** state, with public student enrollment closed and the status reason indicating pending isolated-runtime provisioning. This is intentional: no college user can sign in or receive real transport data before the credential boundary exists. The platform continues to boot and serve existing active institutions while the new college is staged.

1. Record the newly created numeric college ID from its platform details. Keep it suspended during provisioning. Recheck the recovery snapshot and rehearse the new role on a separate database.
2. As the distinct migration owner, provision a fresh restricted LOGIN role (no role memberships or privileged attributes) and apply `server/runtime-grants.sql` using that exact college ID, the new tenant login and existing restricted platform login. Verify owner-only immutable login binding and adversarial cross-college denial using disposable fixtures.
3. Securely append the new college ID and tenant URL to Render's existing `TENANT_DATABASE_URLS` JSON; keep all existing mappings and owner credentials outside the API. Check the aggregate database pool budget and repeat the full lifecycle memory/ETA gate for the increased worker count before rollout. Deploy only after verification; every configured worker must attest its own PostgreSQL login and the gateway must report ready.
4. In Super Admin, confirm the staged institution now reports runtime provisioning complete, then step up and select Reactivate. Reactivation refuses if the exact bound worker is missing. Opening public student enrollment is a separate deliberate action.

Never turn on an unbound college by direct SQL or give the runtime the migration owner's credentials.

## Ordering, backups and rollback

1. Confirm provider access, scoped variables, repository/project bindings and the existing production database. Verify Neon recovery is available. Take a backup with the existing `db:backup` command using the direct backup operator connection. Keep the encrypted backup outside Git and use a separate target for recovery tests.
2. Verify the release locally and in CI, including the exact login-bound and process-boundary security checks, and rehearsal recovery. Drain writes and active trips before any live migration. Apply the reviewed migrations through `045_login_bound_tenants.sql` and owner-only runtime grants before updating the service. Ensure `PASSWORD_RECOVERY_KEY` is configured on Render before cutover if transactional email is enabled. Never run the migration CLI as a Render API startup command.
3. Keep Render native auto-deployment off. Vercel Git deploys previews and skips production `main` deploys. The GitHub workflow **Production release** (`.github/workflows/production.yml`) starts after a successful `main` CI run and only when `CAMPUSBUS_DEPLOY_ENABLED` is `true`. Before any deploy it requires that the release SHA is still the tip of `main`, that CI passed for that SHA, that the Vercel project is named `campus-bus-yjtp` and owns `mycampusbus.vercel.app`, and that Render reports the SHA ready. It then deploys to Vercel production with the Vercel CLI, checks the frontend revision meta tag and Render's `/api/ready` revision against the SHA, and runs the three-role smoke suite with every role required. Any failed gate fails the run. Keep the existing Vercel project root set to `client`. Allow files outside that root in the build so npm can resolve the shared workspace.

Manual operations on `main` from the same workflow: `deploy-release` redeploys the current tip under the same gates; `verify-deployment` checks the live frontend, Render and the three roles without deploying; `diagnose-bindings` reports, without printing values, whether each smoke credential matches an active account of the expected role in the production database.
4. Verify the frontend, proxy and direct sockets. Run the smoke command with the designated administrator, student, and driver using secure bindings. The CI integration suite covers student, driver and administrator role combinations. Validate physical-device GPS separately.

If the cutover fails, first verify the prior pair supports all applied migrations and any retired memberships. Only then restore the previous Render release with its previous origins and frontend-serving setting, and roll Vercel back to its previous deployment. Keep writes paused if compatibility is uncertain. Restore production data only under the separate recovery procedure, using a verified recovery point and explicit approval for any destructive operation. See [Backup and restore](BACKUP_AND_RESTORE.md).

## Verification

```bash
BASE_URL=https://mycampusbus.vercel.app \
SOCKET_URL=https://campus-bus-klef.onrender.com npm run smoke
```

The smoke test covers HTTP route precedence, readiness, the SPA, source-map policy, origin rejection and anonymous socket rejection. With all three account pairs available through secure settings, it signs in through each role’s portal. It verifies cookie properties, session persistence, role authorization, CSRF, ticket reuse, reconnect, and logout. When `REQUIRE_ALL_SMOKE_ROLES=true`, a missing pair fails the run. The smoke test leaves trip, assignment, and account settings alone. In GitHub Actions, run **Production release** on `main` with **verify-deployment** to repeat these checks against the current production deployment.

Run **diagnose-bindings** in **Production release** on `main` to check, without printing values, that each smoke email matches an active account of the expected role and that no smoke password has leading or trailing whitespace or a line break. It uses the read-only `CAMPUSBUS_AUDIT_DATABASE_URL` secret in a read-only transaction. That secret's database role needs SELECT on `public.users` columns `id`, `email`, `role`, `status` and `must_change_password`. The check does not test whether a smoke password matches the account's password. A `401 INVALID_CREDENTIALS` from the smoke suite means the secret and the account password still disagree.

Run the existing Playwright suites with a disposable PostgreSQL database only. Browser automation provides simulated location samples for verification. See [Physical-device GPS procedure](GPS_REAL_DEVICE_TEST.md).

## Troubleshooting

- **Vercel API returns HTML or 404.** Check the project root and deployed routing config. API routes must run before the SPA fallback.
- **API returns 503.** Check Render readiness, the Vercel backend origin and the shared proxy secret on both sides. An unconfigured Preview returns 503 for API requests.
- **Sign-in fails in a privacy-restricted browser.** Verify that the request stays on the frontend origin. The cookie must be host-only, `SameSite=Strict`, `Secure` and `HttpOnly`.
- **Smoke suite fails with `401 INVALID_CREDENTIALS` for one role.** The `SMOKE_*_PASSWORD` secret does not match that account's password, or the email belongs to an account of a different role. Run `diagnose-bindings` to check the binding. Correct the GitHub `production` secret, or change the account through the approved administrator process. Do not change accounts from the test suite.
- **Every API call after a smoke sign-in returns `403 PASSWORD_CHANGE_REQUIRED`.** The account has a temporary password (`must_change_password` is set). Until it changes the password, the session can only call `/api/auth/me`, `/api/auth/logout` and `/api/auth/change-password`, and sockets are refused. Use a smoke account that has completed its password change.
- **REST works but the live link pauses.** Check the browser's exact Origin, `VITE_SOCKET_URL`, the frontend CSP, and Render's migration status. WebSockets go directly to Render. The app refreshes a ticket on retry and polls REST snapshots while disconnected.
- **Unexpected shared rate limits.** Verify the Vercel-forwarded client address and shared secret. Render ignores the forwarded client address unless that secret matches. Direct Render requests use its single trusted hop.
- **Neon TLS or pool errors.** Keep the existing Neon connection and certificate validation enabled. The API uses up to `DATABASE_POOL_MAX` connections per process (default `10`). Check the provider's connection budget before increasing the pool or instance count.

### Multi-college cutover

Before the first multi-college upgrade, use the backup and restore drill with
the release revision and stage an upgrade on a copy of the production schema.
Migrations assign existing data and accounts to `existing-campus` without
changing record IDs, login credentials, or sessions. Keep institutional
onboarding closed until both the college-aware API and web revision have
passed smoke checks. The first college-specific enrollment should be a
verified invitation from its own administrator.

Rollback must stay on a college-aware API revision once another college has
records. Older releases query unscoped tables and would expose data across
institutions. If a college-aware rollback is unavailable, take the API offline
and use the tested recovery procedure or a forward fix. Restoring a prior
database snapshot requires reconciling committed data since the backup.

### Release-candidate prerequisites (see `docs/RELEASE_ACCEPTANCE.md`)

- Vercel production project: `campus-bus-yjtp` holds `API_PROXY_SECRET`, `CAMPUSBUS_BACKEND_ORIGIN` and `VITE_SOCKET_URL`. Confirm it is the production project before cutover.
- Render service `campus-bus-klef` holds `API_PROXY_SECRET`. Values must match. Verify with the post-deploy checks.
- Confirm `APP_ORIGINS` spelling against the production frontend origin before deploy.


### Recover a release that passed CI but was never queued by Render

Start with the **exact full SHA of the current main tip**, not a short SHA or historical green run. Check GitHub's completed CI result for that SHA, then Render **Events → Deploys** for the same SHA. A healthy readiness response for the previous revision is not success. Distinguish (1) Render never queued it, (2) deploy queued/building, (3) deploy failed, and (4) new deploy live but readiness reports a different revision. Do not rerun a release while a matching deploy is in progress.

Native mode is unchanged by default: Render uses **After CI Checks Pass**, and GitHub waits for its exact revision. If the first CI attempt failed and the rerun passed but Render never queued that SHA, repeating the GitHub release alone does not create a backend deploy. Do not switch to **On Commit** as a workaround.

#### Optional: one CI-owned deployment sequence

Activate only after this workflow is reviewed and on current main, with no pending or active production release or migration. A pinned Render hook can disable native auto-deploy, so do not use it while native mode is the declared owner. Never rerun a historical workflow after changing release authority. An authorized owner can:

1. Copy the deploy hook for the **existing CampusBus production Render service** directly to the GitHub **production environment secret** named `RENDER_DEPLOY_HOOK_URL`. Never paste it into chat, commit it, or put it in GitHub variables.
2. In the same GitHub environment add `RENDER_SERVICE_ID` for that exact service. Set the Render service's native Auto-Deploy to **Off** and the GitHub production environment variable `RENDER_RELEASE_MODE` to `workflow` as one coordinated cutover. Keep the existing deployment enable gates and Vercel production controls. Do not run both backend deploy authorities together.
3. Only after the current main tip has successful CI, allow the normal Production release workflow (or use its existing authenticated `deploy-release` dispatch for that exact current tip). It verifies the target project and CI, submits a single Render deploy request pinned to the SHA, waits for matching readiness and verifies main/readiness again before deploying Vercel. The full compatibility and smoke gates remain required.
4. If the hook outcome is unknown, inspect Render Events for the SHA before any retry. If Render has that SHA building, wait. If no deploy exists and an authorized operator can confirm the binding/permissions, recover through the production workflow. Keep the previous frontend deployed until exact backend readiness is confirmed. Complete the usual four-role/manual acceptance as applicable.

To return to native mode, wait until no deploy is in progress, clear `RENDER_RELEASE_MODE` (or set it to `native`), restore **After CI Checks Pass**, and remove the unused GitHub hook secret. For a real deployment regression use the documented coordinated rollback plan; this is not a way to release an older SHA in place of current main.

References: [Render auto-deploy and specific commits](https://render.com/docs/deploys), [Render deploy hook and ref](https://render.com/docs/deploy-hooks).
