# CampusBus

CampusBus is a multi-college bus tracking and transport management web app. Students see their own college’s buses on a map. Drivers share GPS during trips. College administrators manage their fleet, routes and service updates; platform administrators onboard and manage colleges. Student enrollment uses an invitation or an eligible college’s opt-in registration.

The product requirements are in [PRD.md](PRD.md). See [Contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), [Security](SECURITY.md), and the [Operations Runbook](docs/OPERATIONS_RUNBOOK.md) before contributing or releasing. Engineering rules for contributors and agents are in [CLAUDE.md](CLAUDE.md) and [AGENTS.md](AGENTS.md). Verification results are in [TEST_REPORT.md](TEST_REPORT.md).

**Status:** Automated verification passes locally and in CI. The production smoke suite passed 48 of 48 checks at `1a68765` (see TEST_REPORT.md). Physical-device GPS testing is **not run**, so GPS-dependent production readiness is **not verified**. Student and driver self-service recovery uses a verified email address. Administrator recovery is managed separately.

## Stack

- TypeScript monorepo with npm workspaces: `shared/`, `server/`, `client/`
- Frontend: React 19, React Router 7, Vite 7, Leaflet with OpenStreetMap tiles
- Backend: Node.js, Express 5, Socket.IO 4.8, PostgreSQL 16 via `pg`
- Tests: Vitest and fast-check (unit and property tests), Vitest against a real PostgreSQL database (integration), Playwright with axe (browser end-to-end)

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
cd CampusBus
npm install
cp .env.example .env
```

Edit `.env` before continuing. At minimum set `DEMO_PASSWORD` (development seed only) and `BOOTSTRAP_ADMIN_*` if you will use the bootstrap command. The file must sit at the repository root, because the server reads `../.env` from its own folder.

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

Public admin signup does not exist. Create the first admin with the bootstrap command.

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

This creates fictional users, buses and routes. It refuses to run when `NODE_ENV=production`, and it is safe to run more than once.

| Role | Email | Password |
|---|---|---|
| Administrator | `admin@campusbus.test` | `DEMO_PASSWORD` |
| Driver | `driver1@campusbus.test` | `DEMO_PASSWORD` |
| Driver | `driver2@campusbus.test` | `DEMO_PASSWORD` |
| Student | `student@campusbus.test` | `DEMO_PASSWORD` |

- Buses `CB-01` to `CB-03`. Driver 1 is assigned to `CB-01` on route `R-1`. Driver 2 is assigned to `CB-02` on route `R-2`.
- Routes `R-1` and `R-2` are **placeholders labelled UNVERIFIED**. Their stops and schedules are invented. Replace them with RKGIT's real data before any real use.

## 5. Develop

```bash
npm run dev
```

- Web app: http://localhost:5173
- API: http://127.0.0.1:4000 (health at `/api/health`, readiness at `/api/ready`)

Vite proxies `/api` and `/socket.io` (WebSocket) to the API.

### Public landing page

The landing page at `/` opens `/choose-role` for login or registration. Student registration is public. Driver and administrator accounts use sign-in only. Its interactive tracking demo uses a fictional bus, stops and ETAs. It works without fleet API requests, a WebSocket or browser location permission. The dashboard routes load their tracking code when opened by an authorized user.

[Landing page verification and screenshots](docs/verification/campusbus-landing/README.md) · [Authentication verification and screenshots](docs/verification/campusbus-auth/README.md)

## 6. Test

```bash
npm run lint          # ESLint 9 flat config, all workspaces
npm run typecheck     # TypeScript, all workspaces
npm test              # shared unit and property tests, then server unit and integration tests
npm run verify:recovery  # backup and restore drill against local PostgreSQL (needs pg_dump, pg_restore)
npm run test:e2e      # Playwright: journeys, GPS states, reconnection, recovery and axe checks
```

Integration tests use `TEST_DATABASE_URL`, which defaults to `postgres://postgres:postgres@127.0.0.1:5432/campusbus_test`. Create that database first if it does not exist (`createdb campusbus_test`). They rebuild the schema on each run.

The E2E run builds its own `campusbus_e2e` database and starts its own API and web server. For Chromium, either run `npx playwright install chromium` or set `CHROMIUM_PATH=/path/to/chromium`.

Audit:

```bash
npm run audit        # npm audit --omit=dev (production dependencies)
npm audit            # full tree, including test tooling
```

Backup and restore: see [docs/BACKUP_AND_RESTORE.md](docs/BACKUP_AND_RESTORE.md) (`npm run db:backup`, `npm run db:restore`).

## 7. Build and run in production mode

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

In production the server refuses to start unless `COOKIE_SECURE=true`. Simulated GPS is disabled. The full variable list is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Demo access procedure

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

## Deployment

[Vercel](https://mycampusbus.vercel.app) serves the SPA and proxies browser HTTP API requests on its own origin. [Render](https://campus-bus-klef.onrender.com) runs the API and direct ticket-authenticated Socket.IO connections. Render uses Neon PostgreSQL with TLS. See the [deployment and rollback instructions](docs/DEPLOYMENT.md).

## Documentation index

- [PRD.md](PRD.md): requirements, with the approved refinements appended
- [CLAUDE.md](CLAUDE.md) and [AGENTS.md](AGENTS.md): contributor and agent rules
- [docs/API.md](docs/API.md): HTTP and Socket.IO contract, error codes
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): topology, first-time setup, environment, administrator recovery, rollback
- [docs/BACKUP_AND_RESTORE.md](docs/BACKUP_AND_RESTORE.md): backup, restore and the recovery drill
- [docs/SECURITY_AUDIT.md](docs/SECURITY_AUDIT.md): security review, findings and open risks
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): architecture decisions and known limitations
- [docs/GPS_REAL_DEVICE_TEST.md](docs/GPS_REAL_DEVICE_TEST.md): real-device GPS test procedure (not yet executed)
- [TEST_REPORT.md](TEST_REPORT.md): commands, results, skips and verification matrix

## Map attribution

The map shows "© OpenStreetMap contributors" through the Leaflet attribution control, as the OpenStreetMap tile policy requires. Keep that attribution visible in any fork or deployment.

## Licence and third-party assets

Fonts are self-hosted from `@fontsource-variable/inter` (SIL Open Font License). Map tiles are OpenStreetMap data (ODbL). No paid map API is used.
