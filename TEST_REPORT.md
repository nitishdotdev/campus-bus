# Test report

## Administrator dashboard (feat/neubrutalist-admin-dashboard)

Scope and coverage are in `ADMIN_DASHBOARD.md`. Only the administrator area and its server additions changed: `GET /api/admin/stats`, `GET /api/admin/reports` and an optional `q` search on `GET /api/admin/users`. No migrations, tables or dependencies were added. Student and driver pages were not restyled. Local PostgreSQL and the e2e database were used; no production data or accounts were touched.

| Gate | Result |
|---|---|
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm test`: shared unit and property suite | 29 / 29 passed |
| `npm test`: server unit and PostgreSQL integration suite | 118 / 118 passed |
| `npm run test:e2e`, full Chromium suite including axe | 77 / 77 passed (three consecutive full runs after the test fixes below) |
| `admin-dashboard.spec.ts`, 10 viewports from 320 × 640 to 1920 × 1080 | Passed. No document overflow. Captures in `docs/verification/admin-dashboard/`. |
| `npm run audit` (production tree) | 0 vulnerabilities |
| `npm audit` (full tree) | 0 vulnerabilities |
| The brief's 35 scenarios | 30 automated, 5 partial, 0 not automated. **Not fully met** until the five partial scenarios are closed or accepted. |

Defects found and fixed during this run, each with a test that now covers it:

- The bus marker had no `bus-marker` hook, so the fleet-marker assertion found nothing. The marker now carries that class.
- Screen-reader-only table headings were absolutely positioned with no positioned ancestor. They extended the document past the viewport at 320 to 390 px. The table wrapper, panels and main column are now positioned, and the main column clips horizontal overflow.
- The closed mobile sidebar sat off-screen, which the layout check flags. It is now removed from layout when closed.
- The account button had no accessible name on phones, because its text was hidden with `display: none`. The text is now visually hidden, so it stays in the name.
- The live-fleet bus row appeared in two tables, so two assertions were ambiguous. They are now scoped to the table with the caption "Buses with a reported position".
- Dark theme failed WCAG contrast on black text over dark tone surfaces, and on the yellow headings. Text on tone surfaces now uses a theme-aware token, and yellow surfaces take dark text in dark mode (commit `40690f0`).
- The logout scenario revoked the session the other administrator tests share, so later tests were signed out. Logout now runs last in its file.

Run notes:

- The Playwright browser download is blocked by the sandbox proxy (`cdn.playwright.dev` returns 403). The run used the installed Google Chrome through the existing `CHROMIUM_PATH` setting. No proxy or TLS setting was changed.
- The first full run reported driver failures. They were cascades from the failing admin marker test leaving a trip active. A baseline check at `HEAD` passed the same driver tests, and the same tests passed after the fixes.
- Several sign-ins in one run can hit the sign-in rate limiter. The limiter is not relaxed. The admin specs sign in once and reuse the stored session.
- Navigating eleven admin pages in a row can exceed the per-user socket-ticket limit (30 a minute). The live view then falls back to polling. Scenario 35 counts these responses and reports the count; any other console error still fails the test. The limit was not raised.
- Two driver and admin assertions depended on run order (a hard-coded unread count and an ambiguous bus row). They now describe what the page shows. The production-facing behaviour was not changed.

Not verified in this release, and why the merge is held:

- Five scenarios are partial: 5 (disabled administrator), 13 (two markers asserted together), 18 (device disconnection on the administrator view), 24 (editing a route's own fields) and 29 (administrator trip status UI).
- No physical-device GPS test. The browser geolocation mock is used.
- Fonts from the reference are not bundled, so the dashboard uses Inter.
- Nothing was deployed. Production state, read on this run:
  - Render service `campus-bus` (`srv-dc9bn5t9el5s73b8jmm0`) has a live deploy from `bbe76d8`, which is the current `origin/main`. The earlier `e821de8` deploy is deactivated.
  - The `verify-deployment` run `47550212513` failed. Its pinned `RELEASE_SHA` (`e821de8`) is no longer `main`, so `wait-for-render.sh` exits before it queries the live service. This is a stale pin, not a live-service result.
  - Vercel project `campus-bus` (`prj_4aJOvFiy7Kk2ai4YaIR182280xAf`) has a READY production deploy built from `9183739`. That commit is not an ancestor of `origin/main` in this checkout and was not reconciled.
  - Production sign-in was not re-tested in this run.
  - The production workflow (`.github/workflows/production.yml`) no longer pins a release SHA or checkout ref. It derives the release from the dispatched commit, confirms it is still the tip of `origin/main`, and only runs from `main`. Its first run after merge has not happened.
  - Last authenticated production smoke (earlier run): the administrator sign-in returned 401 `INVALID_CREDENTIALS`. The driver smoke binding has no matching production account. Both require the owner to supply corrected secrets or accounts. Neither was changed here.

## Driver dashboard release candidate

The recovered implementation starts at `199d3aa031a2edf790269a715783146d007b34d8`. The older student, ZIP, and production reports below are historical snapshots.

| Gate | Result |
|---|---|
| `npm run lint` and `npm run typecheck` | Passed |
| `npm run build` and Vercel production-mode frontend build | Passed. The built HTML included the expected revision and the frontend produced zero `.map` files. |
| `npm test`, shared unit and property tests | 29 / 29 passed |
| `npm test`, server unit and PostgreSQL integration tests | 102 / 102 passed, including REST and socket isolation for two drivers on one route |
| `npm run test:e2e`, full Chromium suite | 62 / 62 passed, including the 11-viewport check and automated WCAG 2.2 AA axe checks |
| `npm run audit` and `npm audit` | 0 vulnerabilities in both dependency trees |
| `npm run verify:recovery` | Passed. All 15 tables matched after restore, and the repeat restore also matched. The drill used disposable local databases. |
| Production-mode loopback smoke using the actual HTTP proxy handler and a separate API and Socket.IO process | 48 / 48 passed, including all 33 authenticated checks across the three roles |
| Current deployed revision, public production smoke | 15 / 15 passed at `e821de83a983dbda744f3c5c9c7618bfdd2cacc0` on both Vercel and Render |
| Authenticated production smoke | Blocked. The live sign-in returned HTTP 401 `INVALID_CREDENTIALS` for the designated administrator. The read-only Neon audit confirmed that the configured email matches an active administrator. |

The [driver scenario matrix](docs/DRIVER_DASHBOARD.md#scenario-coverage) maps all 50 scenarios to evidence, including labelled placeholders and tests with controlled browser responses. The [screenshot gallery](docs/verification/driver-dashboard/README.md) contains all 11 viewport captures, desktop and mobile dark-theme captures, and an active-trip image. The browser suite exercises keyboard focus, automated axe checks, placeholding unsupported actions, failed trip-end recovery, GPS watcher cleanup and location fan-out. Physical GPS, recovery after real mobile signal loss, and background or screen-lock behavior remain separate [device acceptance checks](docs/GPS_REAL_DEVICE_TEST.md).

The existing production deployment is still on `e821de8`. The release candidate is in [draft PR #9](https://github.com/nitishdotdev/campus-bus/pull/9). See the [production verification run](https://github.com/nitishdotdev/campus-bus/actions/runs/47512841644) and [read-only administrator audit](https://github.com/nitishdotdev/campus-bus/actions/runs/47512939737). The consumed one-time recovery workflow is manually disabled.


## Student dashboard redesign (feat/neubrutalist-student-dashboard)

Scope and decisions are in `docs/STUDENT_DASHBOARD.md`. Only student pages and the opt-in map controls changed. The API and database are unchanged. Local PostgreSQL 16 and Google Chrome were used. The test database was seeded by the e2e global setup, and no production data was touched.

| Gate | Result |
| --- | --- |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run build` (shared, server, client) | Passed. The student screens load as lazy chunks. |
| `npm test`: shared unit and property suite | 29 / 29 passed |
| `npm test`: server unit and PostgreSQL integration suite | 98 / 98 passed |
| `npm run test:e2e` (Chromium, full suite, final run before the last notice fix) | 58 / 58 passed |
| Targeted re-run after the last notice fix (dashboard, route page, WCAG, 390 px, 320–390 px layout) | 16 / 16 passed |
| `npm run audit` (production tree) | 0 vulnerabilities |
| `npm audit` (full tree) | 0 vulnerabilities |

Browser checks that were added or changed in this branch:

- The student dashboard test checks the summary tiles, every navigation item, and that Bus Chat and Saved Routes are absent.
- Student flows wait for the dashboard URL after sign-in before navigating to `/student/routes`. The previous assertions on the route page and the tracking flow are unchanged.
- The auth keyboard and theme test now also audits the dashboard in dark mode. Its console-error check ignores failed requests to the OpenStreetMap tile host, which this sandbox cannot reach.
- Dark-theme axe colour-contrast run on every student page: no violations.
- Horizontal overflow measured on the dashboard and the route page at 11 viewports, from 320 to 1920 px: 0 px at every size.

Two defects were found and fixed during this work: a 26 px overflow in the header at 320 px, and a profile control with no accessible name once its text was hidden on mobile.

Not verified in this release:

- No physical-device GPS test. The tracking flow uses the browser geolocation mock, as before.
- Real street tiles were not visible. The sandbox cannot reach the OpenStreetMap tile host, so screenshots show the map's own notice.
- The driver and admin dashboards were not restyled. The cross-role visual comparison the brief asks for is therefore not done.
- The reference fonts (Archivo Black, Space Grotesk) are not bundled. Headings use Inter.
- Fresh-database migration, seed, restart and the backup and recovery drill were not repeated for this branch, because the schema did not change.
- Only Chromium was used. Keyboard checks are automated, not a manual screen-reader pass.
- No deployment to Vercel, Render or Neon was attempted.

Screenshots from this run are in `docs/verification/student-dashboard/`: the 1536 × 1024 and 1366 × 768 desktop dashboards, the 390 × 844 phone dashboard, and the 1536 × 1024 route page.

## One-time administrator recovery

Lint, typecheck and the API build passed. The recovery transaction was verified against a disposable local PostgreSQL database. Preflight rejected an email owned by another user. Recovery rejected a mismatched preflight fingerprint, updated only the disabled administrator, revoked that administrator's session and ticket, recorded one audit event, and rejected a repeat operation. Student and driver fixtures and their sessions were preserved.

## Role-specific authentication

- The shared suite passed 29 of 29 tests and the server suite passed 98 of 98. The PostgreSQL integration matrix covers all nine combinations of stored role and requested role, disabled accounts for each role, and missing or invalid roles. Rejected requests issued neither cookies nor session rows.
- Lint, typecheck and the production build passed. Both dependency audits reported zero vulnerabilities. The local backup and recovery drill matched all 15 tables.

## Production release gate follow-up

- Verified that the API build stamp and Vercel HTML marker match the checkout SHA. The API build rejected a mismatched Render SHA, readiness returned the stamped SHA in the PostgreSQL integration suite, and the polling script accepted the live matching Render SHA and rejected a superseded release.
- Lint, typecheck and the production build passed. The client output contained zero `.map` files. The shared suite passed 29 of 29 tests and the server suite passed 84 of 84. Both dependency audits reported zero vulnerabilities. The local recovery drill matched all 15 tables.
- The public Render deployment returned HTTP 200 and reported `e44c56ae2a37bc8bbd5c5b90e322a1555cad5bb9`. The corresponding GitHub workflow passed readiness and stopped at Vercel because its production deploy token was missing. The Vercel alias still returned HTTP 404 for anonymous session and login requests at the time of the check.

## Production split verification

| Gate | Isolated result |
| --- | --- |
| Lockfile install, lint, typecheck, API and Vercel production builds | Passed |
| Shared unit and property suite | 29 / 29 passed |
| Server unit and PostgreSQL integration suite | 84 / 84 passed |
| Chromium browser and accessibility suite | 56 / 56 passed |
| Production-mode loopback smoke | 21 / 21 for each of student, driver and administrator, and 21 / 21 after restarting the backend |
| Backup/restore and migration | All 15 tables matched. A pre-migration user survived the additive migration. |
| Dependency audit | Zero vulnerabilities in both full and production trees |
| Vercel configuration and build | Provider JSON schema accepted the configuration. The Vercel production builder emitted the proxy as a Node 22 function with API routes ahead of the SPA. The client build emitted no source maps and allowed the configured Render WSS origin in CSP. |

The split smoke ran the actual proxy handler and the backend in separate processes. Browser sign-in persisted in a regular Chromium profile and a fresh private context with third-party cookies blocked. Browser journeys exercise cookie-free direct sockets on a distinct origin, role checks, GPS fixtures, stale and offline states, token renewal and reconnection. The physical-device GPS procedure remains separate.

Before deployment, the production Vercel origin returned HTTP 404 for the session probe and login POST. Its JavaScript advertised a source map that returned HTTP 403. The Render API readiness endpoint returned HTTP 200 and the anonymous session probe returned HTTP 401. The production database binding, TLS negotiation, live role accounts and deployed WebSockets require provider access for verification. See the [deployment and rollback procedure](docs/DEPLOYMENT.md).

## Neubrutalist authentication verification

| Gate | Local result |
| --- | --- |
| Lockfile install, lint, typecheck and production build | Passed |
| Shared unit and property suite | 29 / 29 passed |
| Server unit and PostgreSQL integration suite | 76 / 76 passed |
| Chromium end-to-end suite | 56 / 56 passed, including 17 new role and authentication cases |
| Database backup and restore | Passed |
| Production and full-tree npm audits | Zero vulnerabilities in both |

Chromium covered all ten requested selector sizes. The four public authentication forms also fit 320 px in both themes. A production-mode browser check confirmed theme persistence under the deployed CSP, the role selector's noindex header and the student sign-in link. See the [visual comparison and screenshots](docs/verification/campusbus-auth/README.md).

## Neubrutalist landing page verification

| Gate | Local result |
| --- | --- |
| Lockfile install, lint, typecheck and production build | Passed |
| Shared unit and property suite | 29 / 29 passed |
| Server unit and PostgreSQL integration suite | 71 / 71 passed |
| Chromium end-to-end suite | 39 / 39 passed, including 15 landing-page tests |
| Production-mode smoke test on loopback | 15 / 15 passed |
| Backup and restore drill | Passed, all 14 tables matched |
| Production and full-tree npm audits | Zero vulnerabilities in both |

The built landing page was captured and compared at 1440 px desktop, the supplied 1056 × 1494 reference dimensions, 768 px tablet and 390 px mobile. See the [visual comparison, screenshots and mobile Lighthouse results](docs/verification/campusbus-landing/README.md).

## Independent release verification

The foundation published to GitHub matched the original archive byte for byte. A production-mode smoke rerun exposed duplicate Express and Socket.IO handling of the polling handshake. The server now registers the Express request listener before attaching Socket.IO. The rerun passed all 15 checks and logged no response-header error.

The clean install, lint, typecheck, production build, 100 shared/server tests, both dependency audits and the recovery drill passed independently. The recovery drill used PostgreSQL and client tools 16.15, matched all 14 tables, and verified that migrations and restoration were repeatable. These results are local. The deployment and physical-device checks below describe the original archive's verification status.

Repository state: round 3 (2026-12-04), built from `CampusBus.zip`. This report lists only commands that were run, with their results. Anything not run is **NOT VERIFIED**. Physical-device GPS, cloud deployment (Render, Neon, GitHub, Vercel) and production readiness are **NOT VERIFIED** and must not be read as passed.

## Environment

| Item | Value |
|---|---|
| OS | Ubuntu 24.04 (sandboxed Linux VM) |
| Node.js | v22.23.5 (`.nvmrc`) |
| npm | 10.9.9 for `npm ci`; 11.21.3 for the vitest upgrade (ADR-020) |
| PostgreSQL | 16.15, local, `127.0.0.1:5432` |
| Client tools | `pg_dump` / `pg_restore` 16.15 |
| Browser | Chromium 143 from the `@sparticuz/chromium` npm package, via `CHROMIUM_PATH`. Playwright's CDN is blocked here. |
| Map tiles | `tile.openstreetmap.org` is not reachable from the sandbox. Tile success was **not seen**; tile failure is tested. |
| Windows | **Not run.** Windows-specific behaviour was reasoned from code and tested with spaces in the path on Linux. |

## Summary

| Gate | Command | Result |
|---|---|---|
| Clean install | `npm ci` | **Pass** (lockfile; also passes under npm 10.9 and 11) |
| Lint | `npm run lint` | **Pass** (exit 0) |
| Typecheck | `npm run typecheck` | **Pass** (exit 0) |
| Production build | `npm run build` | **Pass** (exit 0) |
| Unit and property (shared) | `npm test` (shared) | **29 / 29 passed** (4 files) |
| Server unit and integration | `npm test` (server) | **71 / 71 passed** (6 files) |
| Backup and restore drill | `npm run verify:recovery` | **Pass** (all 14 tables match; restore repeatable) |
| Browser end-to-end, accessibility and layout | `npm run test:e2e` | **24 / 24 passed** (3 spec files) |
| Production dependency audit | `npm run audit` | **0 findings** |
| Full dependency audit | `npm audit` | **0 findings** |
| Deprecation output in tests | `npm test` | None |

Skipped tests: **none**.

### Reconciling the test count

| Round | Count reported | What it contained | Corrected total |
|---|---|---|---|
| 1 | 68 | 29 shared + 32 server integration + 7 browser | 68 |
| 2 | "36 integration" | 32 integration + **4 unit** tests for the entrypoint guard (`server/test/entry.test.ts`). The round-2 label was wrong. | 72 (29 + 36 + 7) |
| 3 | 111 (final release count) | see below | **124** (29 + 71 + 24) |

Round 3 server count, 71 = 36 (carried from round 2) + 35 new:

| File | Tests | Kind |
|---|---|---|
| `shared/test/*` (4 files) | 29 | unit and property |
| `server/test/integration.test.ts` | 44 (32 carried + 8 password recovery + 3 pagination + 1 API rate limit) | integration, real PostgreSQL and real Socket.IO |
| `server/test/entry.test.ts` | 4 | unit, entrypoint path handling |
| `server/test/config.test.ts` | 12 | unit, production fail-closed rules and development defaults |
| `server/test/migrations.test.ts` | 4 | integration, migration apply, idempotency, concurrency, rollback |
| `server/test/seed.test.ts` | 4 | integration, seed refusals and concurrent seeding |
| `server/test/readiness.test.ts` | 3 | unit, readiness ready / migrations pending / migration table missing |

Browser count, 24 = 7 carried + 7 in `client/e2e/operations.spec.ts` + 10 in `client/e2e/layout.spec.ts` (five widths, two groups each).

## Round 3 changes and their verification

| Change | Verification |
|---|---|
| Administrator-managed temporary password; forced change; session revocation; audit without secret | Integration (8 tests); E2E "administrator issues a temporary password…" |
| Admin cannot reset admins or self; students cannot use the endpoint; CSRF required | Integration |
| Sockets refuse a must-change account; reset disconnects open sockets | Integration (socket disconnect test) |
| Pagination on every growing admin list | Integration (3 tests) |
| Per-address API limit (600/min), health exempt | Integration |
| Fail-closed production configuration | Config unit tests (12) |
| Demo password has no default; seed refuses production, empty `DEMO_PASSWORD`, real databases, concurrent runs | Seed tests (4); config tests |
| Migration idempotency, concurrent migrators, rollback | Migration tests (4) |
| Backup, restore, refusal cases, row-count comparison | `verify:recovery` |
| Driver GPS states: unavailable, denied, timeout, last fix age, offline | E2E unavailable test; denied test (existing); offline test |
| Reload mid-trip resumes same trip | E2E reload test |
| Connection loss and resumption | E2E offline test (network emulated) |
| Socket drop and reconnect on admin fleet | E2E live-link test (socket closed by the test) |
| Map tile failure notice, bus positions still shown | E2E map test (tile requests aborted) |
| Admin and driver pages pass WCAG 2.2 AA axe checks | E2E accessibility test (seven admin sections and driver page) |
| Brand link accessible name matches visible text | Found by the axe test, then fixed (`label-content-name-mismatch`) |
| Responsive layout at 320, 360, 390, 768 and 1280 px: no page-level horizontal scroll, no offending element outside a scroll container, no serious or critical axe violations | `layout.spec.ts` (10 tests); fixed in this round: grid cards grew to table width, `sr-only` labels extended the page, table scroll regions were not keyboard-focusable |
| Simulated trip control hidden unless the server allows simulated GPS | Smoke check `GPS simulation is disabled`; UI now reads `/api/config` |
| SPA fallback never serves the app shell for `/api` or `/socket.io` paths | Smoke check `unknown API path is JSON 404`; fallback guard in `app.ts` |
| Readiness requires every shipped migration to be applied | `readiness.test.ts` (3 tests) |
| Production smoke test against a production-mode server with a fresh database | `npm run smoke`: 15 of 15 checks passed (run in this round, see below) |

## Defects found in round 3

| # | Found by | Defect | Fix |
|---|---|---|---|
| R3-1 | Review of round 2 | Empty `DEMO_PASSWORD=` in `.env.example` would have failed validation for every command | Empty treated as unset; config test added |
| R3-2 | Operations E2E (axe) | Brand link accessible name "CampusBus home" did not contain its visible text "CampusBus" | `aria-label` removed on brand links; name now matches visible text |
| R3-3 | Operations E2E | Test helper navigated before sign-in completed | Helper waits for navigation away from `/signin` (test bug, not app bug) |
| R3-4 | Operations E2E | Test reused the sign-in helper for a deliberately wrong password | Test drives the form directly (test bug, not app bug) |
| R3-5 | Lint | Unused import in new spec; `.mjs` files had no Node globals | Import removed; ESLint Node globals extended to `.mjs` |
| R3-6 | Layout check, 320 and 360 px | A table card in a grid grew to the table's width, so admin buses, drivers, students and routes scrolled sideways | `min-width: 0` on stack and shell children; `max-width: 100%` on table wrappers |
| R3-7 | Layout check | Screen-reader labels inside table headers were absolutely positioned against the page, extending its scroll width | Table wrappers are `position: relative`, so the labels are clipped inside them |
| R3-8 | Layout check, axe | Scrollable table regions could not be reached by keyboard | Wrappers are focusable, labelled regions with a visible focus ring |
| R3-9 | Visual review of driver screen | The simulated-trip button was shown in production builds; the server refuses simulated trips there | Button shown only when `/api/config` reports `simulatedGpsAllowed` |
| R3-10 | Review of readiness | `/api/ready` only checked that the migration table existed, not that every shipped migration had run | Readiness compares applied migrations with the migration files on disk (`readiness.test.ts`) |

## Commands and results in detail

### Lint, typecheck, build
`npm run lint` → exit 0. `npm run typecheck` → exit 0 (shared, server, client). `npm run build` → exit 0; client 99 modules, built in about 4.8 s.

### Unit, property and integration
`npm test` → shared 29/29 across 4 files; server 71/71 across 6 files; no deprecation output.

### Recovery drill
`npm run verify:recovery` → source database built from migrations and demo seed (14 tables); backup refused to overwrite; restore without `--yes` refused; non-archive file rejected; restore into empty database; **all 14 tables match**; restored schema migration-current; second restore onto populated database matches. `RECOVERY CHECK PASSED`.

### Browser end-to-end
`npm run test:e2e` → 24/24 passed in about 3.7 minutes (three spec files, one global setup).

Items in the browser log that are benign: `ECONNRESET` and `EPIPE` lines from the Vite WebSocket proxy at teardown. They did not affect any assertion.

### Audits
`npm run audit` → `found 0 vulnerabilities`. `npm audit` → `found 0 vulnerabilities`.

## Verification matrix (original 25 PRD scenarios)

Status key: **Verified** = an automated test or a run in this report covers the scenario. **Partial** = some of it is covered. **Not verified** = not tested here.

| # | Scenario | Status | Evidence |
|---|---|---|---|
| 1 | Duplicate email registration | Verified | Integration; round-1 smoke 409 |
| 2 | Empty or malformed submissions | Verified | Integration; smoke `INVALID_JSON` |
| 3 | Repeated incorrect passwords; rate limiting | Partial | Account lockout verified (integration). Per-address sign-in limit is configured but not separately tested. |
| 4 | Repeated login or reset requests | Verified (by design and tests) | Login lockout (integration). There is no public reset endpoint, so there is no reset-request flood path. Administrator reset issued twice, with sessions revoked each time (integration). |
| 5 | Expired or revoked session | Verified | Integration |
| 6 | Student attempts admin API | Verified | Integration; E2E students cannot reach admin pages |
| 7 | Student attempts driver telemetry | Verified | Integration |
| 8 | Unauthenticated API and socket access | Verified | Integration; smoke 401 |
| 9 | Public admin or driver sign-up attempts | Verified | Integration |
| 10 | Admin creates and disables a driver | Verified | Integration |
| 11 | Route with invalid stop ordering | Verified | Integration |
| 12 | Conflicting bus or driver assignments | Verified | Integration |
| 13 | Driver attempts another driver's trip | Verified | Integration |
| 14 | Concurrent trip start requests | Verified | Integration (exactly one success) |
| 15 | GPS permission denied | Verified (browser, mocked) | E2E (existing) |
| 16 | GPS unavailable or inaccurate | Verified (browser, mocked) | E2E unavailable state; inaccurate fixes rejected by API and domain tests |
| 17 | Invalid coordinates or future timestamps | Verified | Integration and unit |
| 18 | Duplicate or out-of-order telemetry | Verified | Integration; property tests |
| 19 | Jitter near stop geofence | Verified | Unit and property tests |
| 20 | Driver loses connection | Verified (browser, network emulated) | E2E offline test. Real mobile-data loss not tested. |
| 21 | Student and admin see accepted bus marker updates | Verified | E2E (existing, two sessions); integration |
| 22 | Browser reload and socket reconnect | Verified (browser and server) | E2E reload mid-trip; E2E admin socket drop and reconnect; integration resubscribe |
| 23 | End trip and reject further telemetry | Verified | Integration |
| 24 | Mobile and desktop keyboard, responsive navigation | Verified (automated); visual review at 320 and 390 px only | Layout spec at 320, 360, 390, 768 and 1280 px for every key page: no page-level overflow, no offending element, no serious axe violation. Keyboard focus: sign-in (E2E). Visual review: see Responsive layout results. |
| 25 | Fresh database migration, seed, restart, production build | Partial | Migrate, seed, bootstrap, build, recovery drill and a production-mode smoke run on a fresh database are verified. A restart of the production process under load was not run. |

Summary: 23 verified, 2 partial (rows 3 and 25), 0 not verified. Row 4 is verified by design and by tests; no public reset endpoint exists.

## Not verified

- **Physical-device GPS** on any phone (manual checklist in `docs/GPS_REAL_DEVICE_TEST.md`).
- **Real mobile network loss**, screen lock and app switching. Browser tests emulate network and mock geolocation.
- **Map tiles visible** (sandbox cannot reach the tile server). Tile failure is tested.
- **Windows** install and startup. Path handling tested on Linux only.
- **Cloud deployment**: Render service, Neon database, GitHub repository, and any deployed smoke test (HTTPS, WSS, cookies over HTTPS).
- **Clean-directory verification of the final ZIP**: see the final section.
- **Performance and load.** No measurements were taken.
- **Independent penetration test.** See `docs/SECURITY_AUDIT.md`.
- **Restore into Neon.** The restore procedure was run on local PostgreSQL only.

## Known issues carried forward

- The seed command returned exit status 1 once in round 1 and returned 0 on every later run. Round 3 runs (seed unit tests, the recovery drill, and the browser setup) all exited 0. The round-1 exit was not captured, so its cause is unknown. It is not counted as a pass.
- Fleet snapshot and live socket feed are not paged (fleet expected to be small).
- Rate limits and the retention timer are per process.
- Benign WebSocket proxy `ECONNRESET` lines at browser test teardown.


## Responsive layout results (this round)

`client/e2e/layout.spec.ts` loads the sign-in, student, live route, driver and seven admin pages at 320, 360, 390, 768 and 1280 px. It checks page-level horizontal scroll, elements extending past the viewport outside intentional scroll containers, and serious or critical axe violations. Result: 10 of 10 passed after the fixes listed in the Round 3 table.

Visual review: screenshots were taken at 320 px (student route, admin buses) and 390 px (driver). Observed: the student route shows the placeholder-route heading, the tile-failure notice, and stops; the driver screen keeps its controls within the viewport; the admin navigation wraps onto several rows at 320 px. The navigation is usable but takes up vertical space; it was not redesigned. No overlapping controls were seen in the reviewed screenshots. Overlap was not measured automatically.

Not checked: 360 px and 768 px screenshots were not reviewed by eye (the automated checks passed at those widths). Desktop screenshots were not reviewed.

## Production smoke test (this round)

Run against `NODE_ENV=production`, `SERVE_CLIENT=true`, `COOKIE_SECURE=true`, `DATABASE_SSL=disable` on loopback (the only permitted non-TLS case), a fresh database with migrations and only the bootstrap administrator, and `npm run smoke` with sign-in credentials. Result: 15 of 15 checks passed. The database contained one account, with role `admin`. The server logged the expected `TRUST_PROXY is 0 in production` warning.

This is a local production-shape test. It is not a test of Render, Neon or any public origin.

## Verification not performed in this release

- Real-device GPS, screen lock, app switching and background tracking: not verified (manual checklist in `docs/GPS_REAL_DEVICE_TEST.md` and `docs/DEPLOYMENT.md`).
- Windows install and startup: not run.
- Render, Neon, GitHub and any public HTTPS origin: not verified (no access from the sandbox; the GitHub connector returned 403 on repository creation).
- Map tile rendering with real tiles: not verified (tile server unreachable from the sandbox).
- Load and performance: not measured.
- 360 px and 768 px visual review and desktop visual review: automated checks only.

## Clean-directory verification of the delivered ZIP

Procedure: the final `CampusBus.zip` was extracted into an empty directory. In that directory, in order: `npm ci`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, `npm run verify:recovery`, `npm run test:e2e` (Chromium via `CHROMIUM_PATH`), `npm run audit`, `npm audit`.

| Step | Result |
|---|---|
| `npm ci` (npm 10.9.9, lockfile) | exit 0, 352 packages added |
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run build` | exit 0 |
| `npm test` | exit 0: 29 shared and 71 server tests passed |
| `npm run verify:recovery` | exit 0: `RECOVERY CHECK PASSED` |
| `npm run test:e2e` | exit 0: 24 of 24 passed |
| `npm run audit` (production) | exit 0: 0 vulnerabilities |
| `npm audit` (full) | exit 0: 0 vulnerabilities |

This run used the ZIP before this section was appended. The only later change is this document, so the archive now differs from the verified tree in this file alone.

Total automated tests: 124 (29 shared, 71 server, 24 browser). Result: all passed.
