# Deployment

Status: **prepared, not deployed.** The sandbox has no Render, Neon or GitHub write access, so nothing in this file has been run against a real host. Every step below is a procedure to follow and check, not a record of a deployment.

## Topology decision: one origin on Render

The approved plan named Vercel for the frontend and Render for the backend. This repository deploys the built client from the same Render service as the API and Socket.IO, for three reasons:

1. **Session cookies.** Sessions use `HttpOnly; Secure; SameSite=Strict` cookies. A browser sends them only to the site that set them. A Vercel page calling an API on `*.onrender.com` is a different site, so the cookie would not be sent and sign-in would not work.
2. **WebSockets.** Live tracking uses Socket.IO over WebSocket only (ADR-006). Vercel rewrites do not proxy WebSocket upgrades, so a Vercel-hosted frontend could not receive live bus positions.
3. **Simplicity.** One service, one origin, one set of cookies and CSP rules.

Vercel is therefore **not used**. If you want Vercel anyway, the only option that keeps the cookie working is to host the frontend and proxy `/api` through a same-origin rewrite. That breaks live tracking as described above, and it is not verified here. This needs your decision; the default in this repository is the single Render service.

## Services

| Service | Purpose | Configuration |
|---|---|---|
| GitHub `nitishdotdev/campus-bus` | Source, CI | `.github/workflows/ci.yml` runs every release gate on pull requests and on pushes to `main`. |
| Render web service | API, Socket.IO and built client | `render.yaml` (Blueprint). Plan: Starter or higher. Free instances sleep, which stops live tracking. |
| Neon PostgreSQL 16 | Data | Connection string with `sslmode=require`. |

## First-time setup

Run commands from the repository root. The commands are for Git Bash on Windows, macOS or Linux.

```bash
# 1. Verify locally before pushing (requires PostgreSQL 16 and Node 22.9+)
npm ci
npm run lint && npm run typecheck && npm run build && npm test
npm run verify:recovery          # needs pg_dump and pg_restore on PATH
npx playwright install chromium  # browser tests
npm run test:e2e

# 2. Push to the new repository. Do not force-push; the old repository is not touched.
git init -b main
git add -A
git commit -m "Rebuilt CampusBus"
git remote add origin https://github.com/nitishdotdev/campus-bus.git
git push -u origin main
```

Then, in the browser:

1. **Neon.** Create a project and a database. Copy the connection string and add `?sslmode=require` if it is not already there.
2. **Render.** New, then Blueprint. Select `nitishdotdev/campus-bus`. Render reads `render.yaml`. Set the three values marked "sync: false" in the dashboard:
   - `DATABASE_URL`: the Neon connection string.
   - `APP_ORIGINS`: the public address of the service, for example `https://campus-bus-klef.onrender.com`. Use exactly that origin (scheme and host, no trailing slash).
   - Nothing else needs a secret.
3. **Wait for CI.** In the service settings, turn on the option that waits for GitHub checks before auto-deploying. The exact label varies by Render release; choose the setting that gates deploys on GitHub status checks.
4. **First deploy.** The `preDeployCommand` runs `npm run db:migrate` against Neon before the new version starts. A failed migration stops the deploy and the old version keeps serving.
5. **Check health and run the smoke test.**
   ```bash
   curl -s https://<your-service>.onrender.com/api/health   # {"status":"ok"}
   curl -s https://<your-service>.onrender.com/api/ready    # {"status":"ready"}
   BASE_URL=https://<your-service>.onrender.com npm run smoke
   # Optional sign-in checks (use a real administrator account; the password is not stored):
   BASE_URL=https://<your-service>.onrender.com SMOKE_EMAIL=you@your-institution.example SMOKE_PASSWORD='...' npm run smoke
   ```
   `/api/health` only confirms the process is running. `/api/ready` returns 503 with `reason` set to `migrations_not_applied` (no migration table) or `migrations_pending` (a shipped migration has not run), and 503 when the database cannot be reached. The smoke test runs 10 checks without SMOKE credentials and 15 with them: health, readiness, JSON 404 for unknown API paths, SPA routing, the Socket.IO handshake, security headers, GPS simulation disabled, demo sign-in refused, and cookie flags on sign-in.
6. **Create the first administrator** from the Render shell. Do not use `db:seed`; it is refused in production.
   ```bash
   npm run bootstrap:admin -- --email you@your-institution.example --name "Your Name"
   # type the password at the prompt; it is not written to shell history
   ```
7. **Enter real data** through the admin pages: buses, routes, stops, departure times, drivers, assignments. Demo routes `R-1` and `R-2` are placeholders labelled UNVERIFIED; disable them in the admin Routes page once real routes exist. Real stop coordinates must be surveyed on the ground.
8. **Sign in as a driver on a real phone** and run `docs/GPS_REAL_DEVICE_TEST.md`. Browser GPS limits are described there.

## Environment variables

| Variable | Production value | Notes |
|---|---|---|
| `NODE_ENV` | `production` | Enables fail-closed checks (below). |
| `DATABASE_URL` | Neon string | Secret. Set in the dashboard only. |
| `DATABASE_SSL` | `require` | Required for a remote database. |
| `APP_ORIGINS` | `https://<service>.onrender.com` | Https only. Loopback http is allowed only for local smoke tests. |
| `PUBLIC_SITE_ORIGIN` | Optional verified public HTTPS origin, also present in `APP_ORIGINS` | Enables the landing canonical URL, absolute Open Graph URLs and the public-only sitemap. Defaults to the official CampusBus origin when it is listed in `APP_ORIGINS`. |
| `SERVE_CLIENT` | `true` | Single-origin deployment. |
| `COOKIE_SECURE` | `true` | Required in production. |
| `TRUST_PROXY` | `1` | Render forwards client addresses through one proxy hop. Rate limits depend on this. |
| `SESSION_TTL_HOURS` | `12` | Session lifetime. |
| `ALLOW_SIMULATED_GPS` | `false` | Production refuses `true`. |
| `DEMO_PASSWORD` | unset | Production refuses it. |
| `TELEMETRY_RETENTION_DAYS` | `7` | Raw GPS samples older than this are deleted hourly. |
| `TRACKING_LIVE_MAX_AGE_S`, `TRACKING_STALE_AFTER_S`, `GEOFENCE_*` | defaults | Change only with a reason recorded in `CHANGELOG.md`. |
| `PORT` | set by Render | Do not set. |

## Neon TLS configuration

- Use the connection string Neon shows for the pooled or direct endpoint, and keep `sslmode=require` in it.
- Set `DATABASE_SSL=require` as well. The server then connects with TLS and verifies the server certificate (`rejectUnauthorized: true`, see `server/src/db.ts`).
- Production refuses a remote database without `DATABASE_SSL=require`.
- Neon can suspend idle compute. The first query after a suspension is slower; `/api/ready` may take longer on the first request after a quiet period. For live tracking, keep the compute active, or accept a slower first page load after idle periods. Check the project's compute settings in the Neon console.
- Neon branches and point-in-time restore are not verified by this release. Use `docs/BACKUP_AND_RESTORE.md` for the procedure that was tested.

## Hosting limitations

- **Cold starts.** Render Free instances sleep when idle, and the first request wakes them. Live tracking needs a plan that keeps the instance running (Starter or higher, as in `render.yaml`).
- **Deploys and restarts drop WebSockets.** Connected browsers reconnect automatically with backoff. During that window students see the bus as stale; the driver page keeps its trip state from the server and resumes sending once reconnected. Positions already stored remain in the database.
- **Overlap during deploys.** Render can run the old and new instance briefly while switching. Rate-limit counters are per process, so limits are briefly per-instance during that window. Migrations are written to work with the previous release (see Migrations).
- **Single instance.** Live events are delivered from the process that received the telemetry. Two instances would need a shared message bus, which this release does not include.
- **Browser location.** Phones pause location when the screen locks or the page is backgrounded. See `docs/GPS_REAL_DEVICE_TEST.md`.

## Fail-closed production checks

The server refuses to start, and reports every problem at once, when production settings would be unsafe:

- `COOKIE_SECURE` is not `true`.
- `DEMO_PASSWORD` is set.
- `ALLOW_SIMULATED_GPS` is `true`.
- `DATABASE_SSL` is not `require` for a non-loopback database.
- An `APP_ORIGINS` entry is not `https` (loopback `http` is allowed for smoke tests on one machine).

The seed command also refuses to run when `NODE_ENV=production`, and refuses to add demo accounts to any database that already holds non-demo accounts.

## Administrator recovery

Students and drivers recover passwords through an administrator (no email is sent; the product has no mail provider). Administrator accounts cannot be reset from the app, by design, so an administrator who loses access uses the procedure below. It requires shell access to the Render service, which only the account owner has.

1. An existing administrator, or the Render account owner, opens the Render shell for the service.
2. Run `npm run bootstrap:admin -- --email <new admin email> --name "<name>"` and type a new password of at least 10 characters. The command refuses to overwrite an existing account, so it cannot take over another administrator's account.
3. Sign in as the new administrator, and disable the old account on the admin Students or Drivers pages once the new one works. An administrator cannot disable their own account, so the new account must be used for that step.
4. Record the change in the institution's access log. Each step writes an audit entry (`admin.bootstrapped`, `user.disabled`).

## Migrations

- Migrations are plain SQL files in `server/migrations`, applied in name order, each in its own transaction, under an advisory lock so two starting instances cannot apply the same migration twice.
- Migrations are forward-only. To undo one, restore from a backup taken before it, then deploy the previous application version.
- Write migrations so the previous application version still works against the new schema (add columns with defaults; remove columns in a later release). That keeps rollback to the previous Render deploy safe.

## Backup and restore

See `docs/BACKUP_AND_RESTORE.md`. Neon also keeps its own point-in-time history; the scripts provide an independent dump you can keep elsewhere.

## Rollback

1. **Application only.** In the Render dashboard, redeploy the previous successful deploy. This is safe when the new release made no incompatible schema change.
2. **Data.** If a migration damaged data, restore the database from a backup taken before the migration (see the backup document), then redeploy the previous version.
3. After any rollback, check `/api/ready`, sign in as an administrator, and confirm a bus shows its last accepted position.

## Rate limits and proxies

- Sign-in attempts are limited per account (5 failures per 15 minutes) and per address (60 per 15 minutes). Sign-up is limited per address (20 per 15 minutes). All API calls are limited per address (600 per minute). Telemetry is limited per driver (120 per minute).
- Limits live in memory, in one process. Two instances would each allow the full limit, so **run one instance** until a shared store is added. The Starter plan with one instance is the supported configuration.
- With `TRUST_PROXY=1`, the address is taken from `X-Forwarded-For`, the one hop Render adds. If `TRUST_PROXY` is 0 behind a proxy, every user shares one address for limit purposes. The server logs a warning when production runs with `TRUST_PROXY=0`.

## Operational limitations

- Single process; retention timer and rate limits are per process.
- Last known bus positions are kept in the database. After a deploy or restart they show as stale until a driver's device sends a new accepted fix.
- Telemetry is retained raw for `TELEMETRY_RETENTION_DAYS`. Backups hold data for as long as they are kept. The institution must set the backup retention period.
- No email, SMS or emergency-service integration exists.

## Manual verification before first use

These cannot be run from the repository and must be recorded before real drivers use the system:

- Run `docs/GPS_REAL_DEVICE_TEST.md` on at least one Android and one iPhone against the staging origin.
- Sign in as each role on a real phone and a laptop; confirm role pages and sign-out.
- Confirm live positions appear to a student within 20 seconds of movement, and that the stale and offline states clear after reconnection.
- Confirm the institution's real routes, stops and schedules are entered, and that the demo routes are disabled.
- Run `npm run smoke` after every deploy.

## Not verified in this round

- Creation of the Render service, the Neon database, and the GitHub repository (no account access from the sandbox).
- Deployed smoke tests (health, readiness, sign-in over HTTPS, socket connection over WSS).
- Real-device GPS on a deployed instance (manual; see `docs/GPS_REAL_DEVICE_TEST.md`).
