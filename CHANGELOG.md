# Changelog

## Unreleased

### Changed
- Driver dashboard redesigned in the neubrutalist style, sharing the student shell: header with unread bell and profile menu, eight-item sidebar, welcome banner, four statistic cards from real data, Live Trip & Location map, Current Trip panel, Trip Controls, Quick Actions and Recent Announcements (`docs/DRIVER_DASHBOARD.md`).
- Driver pages moved to nested routes under `/driver`: Dashboard, My Trips, My Bus, Live Location, Announcements, Trip History and Settings. The old `pages/Driver.tsx` was removed.
- Trip Controls appear before the map on mobile. The driver keeps one GPS watcher across internal navigation, sends at most one sample in flight, and drops stale fixes. Driver snapshots and sockets expose only the bus on the active assignment.
- End Trip asks for confirmation, keeps map controls below the dialog, and leaves location sharing active if the end request fails.
- The theme helpers moved to `client/src/lib/theme.ts`. The student layout re-exports them; student behaviour is unchanged.
- `GET /api/driver/assignment` adds a `bus` object with the bus capacity and status.

### Added
- `GET /api/driver/trips`: the signed-in driver's own trips, newest first, filterable by status and paginated. Other drivers' trips are never returned.
- Driver GPS state adds an "insecure page" permission state.
- The production smoke workflow verifies all three existing account roles, including role boundaries, CSRF, WebSocket ticket reuse and session revocation.
- Icons for play, pause, stop, alert, navigate and refresh.

### Not added, on purpose
- Pause and resume stay visible as disabled controls. Private location links, vehicle registration and type, notification preferences, and passenger updates have labelled unavailable states.
- Driver profile editing remains unavailable. Theme preference is saved on this device.

### Changed
- Student dashboard redesigned in the neubrutalist style: header with unread bell and profile menu, sidebar navigation, welcome banner, four statistic cards from live data, Live Bus Tracking map with route and bus selection, Tracked Bus panel, Quick Actions and Latest Announcements (`docs/STUDENT_DASHBOARD.md`).
- Student pages moved to nested routes under `/student`: Dashboard, Available Buses, Routes & Stops, Schedules, Announcements and Settings. The old `pages/Student.tsx` was removed.
- `LiveMap` accepts optional selection, click-to-select and recenter props. Driver and admin maps are unchanged unless they opt in.

### Added
- Available Buses and Schedules pages, built from existing endpoints.
- Per-browser read state for announcements, used by the unread count.

### Not added, on purpose
- Bus Chat and Saved Routes: not in the PRD. The Quick Action slot that the reference gives to Saved Routes now opens Available Buses.

## Release candidate: round 3 final (2026-12-04)

### Added
- Responsive layout browser tests at 320, 360, 390, 768 and 1280 px for every key page, with axe checks (`client/e2e/layout.spec.ts`, 10 tests).
- Production smoke script `npm run smoke` (`scripts/smoke.mjs`): health, readiness, JSON 404 for unknown API paths, SPA routing, Socket.IO handshake, security headers, GPS simulation disabled, demo sign-in refused, and cookie flags on sign-in when credentials are supplied.
- Readiness tests (`server/test/readiness.test.ts`, 3 tests).

### Changed
- `/api/ready` returns 503 with `migrations_pending` until every migration file on disk has been applied, not merely the migration table exists.
- The SPA fallback returns JSON 404 for `/api` and `/socket.io` paths instead of the app shell.
- The driver page offers the simulated trip only when `/api/config` reports `simulatedGpsAllowed`.
- Table wrappers are keyboard-focusable labelled regions, contained for absolutely positioned labels, and cannot widen their card.

### Fixed
- Admin buses, drivers, students and routes scrolled the whole page sideways at 320 and 360 px.
- Scrollable tables were not reachable by keyboard (axe `scrollable-region-focusable`).
- A simulated trip button appeared in production builds.

### Not changed
- No new product features. No change to the verified 111 tests except additions listed above (now 124 tests in total).
- Still open: real-device GPS, screen lock and background tracking; Windows; cloud deployment; GitHub publication (connector returned 403 on repository creation); 360 px and 768 px visual review.

## Round 3: production hardening, administrator password recovery, operations (2026-12-04)

### Added
- **Administrator-managed password recovery.** Admins issue a 16-character temporary password to a student or driver. The user must change it before any other action. Every session ends on issue and on change. Audited as `user.temporary_password_issued` and `user.password_changed`, without the password. (`migrations/002_password_recovery.sql`, ADR-022.)
- `POST /api/auth/change-password`, `POST /api/admin/users/:id/temporary-password`, and `mustChangePassword` in sign-in and session responses. (`docs/API.md`.)
- **Students screen** in the admin area, with temporary-password issue and enable/disable. Drivers screen gains the same action.
- **Change-password page** (`/account/password`). Every other page redirects there while a temporary password is in use.
- **Pagination controls** on admin buses, drivers, students, routes, assignments, open incidents and announcements. APIs return `total`. (ADR-025.)
- **Per-address API rate limit** of 600 requests per minute on all API routes; health and readiness exempt. (ADR-026.)
- **Backup and restore scripts** (`scripts/db-backup.mjs`, `scripts/db-restore.mjs`) and an automated **recovery drill** (`npm run verify:recovery`). (`docs/BACKUP_AND_RESTORE.md`, ADR-028.)
- **Driver GPS states**: position unavailable, timeout, last-fix age with a stale warning, and an offline indicator. Sending resumes when the network returns.
- **Map failure notice** when street tiles cannot load; bus positions and stops stay visible.
- **Deployment files**: `render.yaml` (one web service, pre-deploy migrations, health check), `.github/workflows/ci.yml` (every gate on PostgreSQL 16 and Chromium), `.nvmrc` pinned to 22.23.5.
- **Documentation**: `docs/SECURITY_AUDIT.md`, `docs/BACKUP_AND_RESTORE.md`; rewritten `docs/DEPLOYMENT.md`, `TEST_REPORT.md`; updated `README.md`, `CLAUDE.md`, `AGENTS.md`, `PRD.md`, `docs/API.md`, `docs/ARCHITECTURE.md` (ADR-020 to ADR-028), `docs/GPS_REAL_DEVICE_TEST.md` (browser limits and staging checklist), `.env.example`.
- **Tests**: 32 server tests added (password recovery, pagination, rate limit, production configuration, migrations, seed); 7 browser tests added (accessibility on admin and driver pages, recovery, GPS unavailable, reload mid-trip, connection loss, map failure, live-link reconnection).

### Changed
- **Production fails closed** (ADR-023). Startup refuses insecure cookies, a demo password, simulated GPS, a remote database without TLS, and non-https origins, and reports every problem at once. Previously simulated GPS was silently forced off; the process now refuses to start with it set.
- **Demo seed**: no password default; requires `DEMO_PASSWORD`; refuses production; refuses to add demo accounts to a database that already holds real accounts; serialised by an advisory lock (ADR-024).
- `TRUST_PROXY=0` in production logs a warning, because it makes per-address limits shared.
- The admin screens list 20 rows per page; the API default is 50 and the maximum 100 (200 for the audit log).
- Brand links no longer override their visible text with `aria-label`, so the accessible name matches what sighted users see (WCAG 2.5.3).
- `engines.node` is `>=22.9.0` (required by `--env-file-if-exists`). `.nvmrc` is `22.23.5`.
- ESLint applies Node globals to `.mjs` files.
- Driver page: the trip-ended callback is held in a ref, so it no longer restarts the telemetry timer on unrelated renders.

### Fixed
- **CLI and server silently did nothing on paths with spaces or Windows drive letters** (ADR-027). Affected `npm start`, migrate, seed and bootstrap. Round 2.
- **Vitest 4 upgrade** completed (4.1.12). The failing resolution was an npm 10.9 resolver bug; npm 11 succeeds (ADR-020). Dev-only advisories are cleared; `npm audit` reports 0.
- **Vitest 4 deprecation** (`test.poolOptions`) replaced with top-level `maxWorkers`. Round 2.
- **Empty `DEMO_PASSWORD=`** in the example env would have broken every command; empty now means unset.
- **Brand link accessible name** mismatch found by the new axe checks.

### Behaviour changes to note
- Production with `ALLOW_SIMULATED_GPS=true` now refuses to start (was silently overridden).
- Production with `DEMO_PASSWORD` set now refuses to start.
- `POST /api/auth/login` and `GET /api/auth/me` return a `mustChangePassword` field.
- Admin list responses include `total`; the `routes` list is under `routes` with `total`.

### Not changed (still open)
- Physical-device GPS, screen-lock behaviour and real mobile network loss: not verified. Procedure in `docs/GPS_REAL_DEVICE_TEST.md`.
- Cloud deployment (Render, Neon, GitHub): not performed. Procedure in `docs/DEPLOYMENT.md`.
- Single-origin topology needs owner confirmation (Vercel not used; ADR-021).
- Windows install and startup not run on Windows.
- Multi-factor authentication not implemented.
- Seed exit status 1 from round 1: not reproduced; cause unknown.
