# Local development

This guide covers local setup, demo data, testing and troubleshooting. For the product overview, see the [project README](../README.md). For agent and contributor rules, see [AGENTS.md](../AGENTS.md).

## Prerequisites

| Requirement | Tested with | Notes |
|---|---|---|
| Node.js LTS | 22.23.5 | Use Node 22 LTS (the version in `.nvmrc`). |
| npm | bundled with Node 22 | Install with `npm install` from the repository root. |
| PostgreSQL | 16.15 (local); `postgres:16-alpine` (Docker) | Docker Compose is optional. |
| Docker (optional) | not exercised in this sandbox | Only needed for `npm run db:up`. |
| Chromium (E2E only) | Chromium from `@sparticuz/chromium` | Playwright's own browser download was blocked in the sandbox. Run `npx playwright install chromium` on a normal machine, or set `CHROMIUM_PATH`. |

## 1. Install

```bash
cd campus-bus
npm install
cp .env.example .env
```

Edit `.env` before continuing. Set `DEMO_PASSWORD` only for the development seed. For a separate administrator setup, use the masked prompt or supply `BOOTSTRAP_ADMIN_*` at runtime. The file must sit at the repository root, because the server reads `../.env` from its own folder.

## 2. Database

Option A, Docker Compose (local only, placeholder credentials):

```bash
npm run db:up
```

This starts `postgres:16-alpine` on `127.0.0.1:5432` with user `campusbus`, password `campusbus_local_only` and database `campusbus_dev`. Those credentials are already in `.env.example`.

Option B, your own PostgreSQL 16: create a database and set `DATABASE_URL` in `.env`.

```bash
createdb campusbus_dev
```

Then apply the schema:

```bash
npm run db:migrate
```

Migrations are plain SQL in `server/migrations/`. They run under an advisory lock and are recorded in `schema_migrations`. Re-running is safe.

## 3. Create an administrator

Public admin signup does not exist. To create your own administrator, use the bootstrap command. If you want the seeded accounts instead, skip this step and start step 4 with an empty, migrated development database.

Non-interactive (set the password in the environment for this one command, not in a committed file):

```bash
BOOTSTRAP_ADMIN_EMAIL=you@example.edu \
BOOTSTRAP_ADMIN_NAME="Your Name" \
BOOTSTRAP_ADMIN_PASSWORD='use-a-long-passphrase' \
npm run bootstrap:admin
```

Interactive (prompts for the password):

```bash
npm run bootstrap:admin -- --email you@example.edu --name "Your Name"
```

The password must be at least 10 characters. The command refuses an email that already exists and writes an audit event.

## 4. Demo data (development only)

```bash
npm run db:seed
```

The seed creates fictional users, buses and routes. It refuses production and will not add demo accounts to a database containing non-demo users. Re-running it after seeding leaves existing accounts unchanged.

| Role | Email | Password |
|---|---|---|
| Administrator | `admin@campusbus.test` | `DEMO_PASSWORD` |
| Driver | `driver1@campusbus.test` | `DEMO_PASSWORD` |
| Driver | `driver2@campusbus.test` | `DEMO_PASSWORD` |
| Student | `student@campusbus.test` | `DEMO_PASSWORD` |

- Buses `CB-01` to `CB-03`. Driver 1 is assigned to `CB-01` on route `R-1`. Driver 2 is assigned to `CB-02` on route `R-2`.
- Routes `R-1` and `R-2` are **placeholders labelled UNVERIFIED**. Their stops and schedules are invented. Replace them with the operator's real data before any real use.

## 5. Develop

```bash
npm run dev
```

- Web app: http://localhost:5173
- API: http://127.0.0.1:4000 (health at `/api/health`, readiness at `/api/ready`)

Vite proxies `/api` and `/socket.io` (WebSocket) to the API.

### Public landing page

The landing page at `/` opens `/choose-role` for login or registration. Student registration is public. Driver and administrator accounts use sign-in only. Its interactive tracking demo uses a fictional bus, stops and ETAs. It works without fleet API requests, a WebSocket or browser location permission. The dashboard routes load their tracking code when opened by an authorized user.

[Landing page verification and screenshots](verification/campusbus-landing/README.md) · [Authentication verification and screenshots](verification/campusbus-auth/README.md)

## 6. Test

```bash
npm run lint             # ESLint 9 flat config, all workspaces
npm run typecheck        # TypeScript, all workspaces
npm test                 # shared unit and property tests, then server unit and integration tests
npm run verify:recovery  # backup and restore drill against local PostgreSQL (needs pg_dump, pg_restore)
npm run test:e2e         # Playwright: journeys, GPS states, reconnection, recovery and axe checks
```

Integration tests use `TEST_DATABASE_URL`, which defaults to `postgres://postgres:postgres@127.0.0.1:5432/campusbus_test`. Create that database first if it does not exist (`createdb campusbus_test`). They rebuild the schema on each run.

The E2E run builds its own `campusbus_e2e` database and starts its own API and web server. For Chromium, either run `npx playwright install chromium` or set `CHROMIUM_PATH=/path/to/chromium`.

Audit:

```bash
npm run audit   # npm audit --omit=dev (production dependencies)
npm audit       # full tree, including test tooling
```

Backup and restore: see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) (`npm run db:backup`, `npm run db:restore`).

## 7. Build and run in production mode

Before using this example, configure `API_PROXY_SECRET` and `PLATFORM_MFA_KEY` through your deployment environment. Keep them out of client builds and source control. Unset `DEMO_PASSWORD` and set `ALLOW_SIMULATED_GPS=false`.

```bash
npm run build
NODE_ENV=production \
DATABASE_URL=postgres://user:pass@host:5432/campusbus \
DATABASE_SSL=require \
APP_ORIGINS=https://your-app.example \
SERVE_CLIENT=true \
COOKIE_SECURE=true \
npm run start
```

In production the server refuses to start unless `COOKIE_SECURE=true`. Simulated GPS is disabled. The full variable list is in [DEPLOYMENT.md](DEPLOYMENT.md).

## Demo access procedure

The public `/demo` dashboards use a shared browser simulation, not real accounts, device GPS or a live tracking socket. No seed is needed. To exercise the server-backed development simulation instead, use the step 4 fixtures below.

1. Set `ALLOW_SIMULATED_GPS=true` in `.env` (it is `false` in the template), then run `npm run dev` and open http://localhost:5173.
2. Sign in as `driver1@campusbus.test` and start a trip. The simulated-trip option (development only, enabled by `ALLOW_SIMULATED_GPS=true`) replays the route without a phone. Simulated samples are labelled and never mixed with production samples.
3. Open a second private window, sign in as `student@campusbus.test`, and open route `R-1`. The bus marker moves as the simulated driver sends samples.
4. Sign in as `admin@campusbus.test` to see the fleet map and active trips.

## GPS permissions

- The driver's browser asks for location permission. Choose **Allow while using the app** (or "Allow" on desktop).
- Browsers only give location on `https://` pages. `http://localhost` is the one exception for development.
- Mobile browsers may pause GPS when the screen locks or the app goes to the background. CampusBus does not promise background tracking. Keep the driver screen open during a trip.
- Students' devices never send location. Only drivers do, and only during an active trip.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `ECONNREFUSED 127.0.0.1:5432` | PostgreSQL is not running. Start it (`npm run db:up` or your service). |
| `database "campusbus_test" does not exist` | `createdb campusbus_test`. |
| Port 4000 or 5173 in use | Stop the other process or change `PORT` and the Vite port. |
| Changes fail with 403 `FORBIDDEN_ORIGIN` | The page origin is not in `APP_ORIGINS` (comma-separated, no trailing slash). Write requests are checked against it. |
| Sign-in succeeds on HTTP production but the session is lost | Production requires HTTPS for the `Secure` cookie. Serve the app over TLS. |
| Every request returns 403 `PASSWORD_CHANGE_REQUIRED` after sign-in | The account has a temporary password. Change it on the password screen. Until then only `/api/auth/me`, `/api/auth/logout` and `/api/auth/change-password` are allowed. |
| Driver sees "Location permission is blocked" | Allow location for this site in browser settings, then restart the trip. |
| Bus shows "Weak signal" | The last accepted sample is 15–60 s old, or its accuracy is worse than 50 m. Check the driver's GPS. |
| Bus shows "Last known" or "Offline" | No fresh sample for more than 60 s, or the viewer's live connection is down. The position shown is the last one accepted. |
| Bus shows "Location unknown" | No accepted fix yet for this trip. The bus is not placed on the map. |
| Map is blank or grey | OpenStreetMap tiles are unreachable (offline, or a blocked network). Routes and stops still render. |
| `INVALID_STOP_ORDER` when saving a route | Stop positions must run 0..n-1 with no gaps. |
| `npm test` integration suite fails immediately | Database not reachable, or `TEST_DATABASE_URL` points at a database you cannot reset. |
