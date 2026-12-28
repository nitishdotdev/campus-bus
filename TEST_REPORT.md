# Test report

## December 27 local candidate on 15e50dc

At 4253eda the [catalog and GPS changes](docs/mission-dec27.md) passed 818 checks in npm test, plus the optional benchmark separately. Lint, type checking, API compilation, client bundling and the 45-table recovery drill passed.

System Chromium passed driver-telemetry-lost-ack in 18.2 seconds. The zzzz-four-role-operations test timed out at 120 seconds during parallel workloads in the bus details step. An isolated rerun passed in 1.3 minutes with unchanged assertions and timeout. This establishes a passing run, not flake-free behavior. The journey exercised enrollment, fleet setup, driver assignment, simulated GPS, student reconnect, notices, suspension and session revocation. No real MFA account or moving vehicle was used.

## PR 98 provider integration and CI corrections

The follow-up passed 28 route-builder tests, 24 process isolation tests, lint and type checking. The provider contract tests use synthetic responses for Geoapify search, reverse and multi-leg driving geometry. No live provider credentials enter the test environment.

All 16 targeted Chromium cases passed with `npm run test:e2e -- marker-focus-scroll student-offline responsive-matrix route-builder route-pins`. This includes the three previously failing checks. The marker test now places its target strictly within its asserted boundary, the search test targets the fleet search region, and closed admin editors remove their contents from layout. Existing assertions remain in force. No physical GPS claim is made.

## PR 98 dashboard and route editing

Implementation revision `988597c07ce70558e31da2305bac954a8eeb7661`. Local Node 22, PostgreSQL 16 and system Chromium with synthetic data.

- `npm run lint`, `npm run typecheck` and `npm run build` passed.
- `npm test` passed 59 shared, 655 server, 42 script and 53 client cases.
- `npm run test:e2e -- route-pins route-builder demo-responsive demo-admin-desk driver-dashboard-refinement zz-driver-release student-workflows admin-scenarios` passed 40 Chromium cases. Coverage included saved stop IDs, lookup ordering, manual fallback, drag and undo, keyboard navigation, axe, theme switching, student chat and single-owner simulated driver telemetry.
- Reviewed demo screenshots for 29 routes at 320, 768, 1024 and 1440 px. Rechecked narrow admin row headings and the demo bus selector after correcting their widths. A separate Chromium touch simulation moved the pin by 48 px horizontally and 24 px vertically and restored its prior selection on undo.
- Hosted CI, the complete browser matrix, physical-device GPS and production providers are separate from these results. No live external geocoder or router was configured. Search without a provider is limited to the college catalog.

## PR 92 membership and database upgrade

Local PostgreSQL 16 tests passed for 159 integration cases and 39 platform account cases using separate runtime logins. The owner applied 44 migrations. Browser tests use synthetic accounts and simulated fixes. Session caches expire on sign-out or reload.

Run `node scripts/bench-eta.mjs <built-root>` from the repository with a disposable local TEST_DATABASE_URL. The historical script was unavailable. The reconstructed 200-stop, 13-trip workloads on Node 22.23.5 in development single-pool mode transferred 353,729 bytes on both 52fb9b2 and this implementation. After concurrent builds settled, warm and advancing p95 ranged from 5.61 to 14.12 ms. The cold sample took 56.51 ms. Readiness took 499 ms. With 25 subscribers, 300 concurrent requests succeeded in 1,751 ms. Peak RSS including settling reached 138.36 MiB. These measurements exclude hosted cold starts and physical GPS.

Earlier results below refer to their stated revisions.

## Final release-blocker resolution pass (`release/campusbus-prod-readiness`, after `1da19bb`)

Date: 2026-12-22. Reopened from draft PR #92 (`1da19bb5f7e83fa2046aebe9aacf75a0cadb46d9`, which passed GitHub Actions CI run [50997772148](https://github.com/nitishdotdev/campus-bus/actions/runs/50997772148): `verify` 59/574/40/51, 7/7 GPS mutations, `verify:recovery`, 244 Chromium, 3×7 sign-in, 0 vulns; Firefox 244; WebKit 244; Vercel Preview `dpl_3YPnknQJNaR8ZBLLTuaq8CTADTrc` `READY`).

### Fixes implemented in this pass

- **Migration `042` true least-privilege fix ([`042_eta_least_privilege_and_perf.sql`](server/migrations/042_eta_least_privilege_and_perf.sql)):** testing with a non-owner `cb_tenant_test` role having **zero** `public.*` table grants caught `42501: permission denied for table trip_stop_arrivals` in `SECURITY INVOKER` `live_bus_projection_cached` / `_v2`. Both functions are now `SECURITY DEFINER SET search_path = pg_catalog` with fail-closed non-null `campus_tenant.college_id()` checks and explicit `b.college_id` filtering on both fast and slow paths. Added regression test in `server/test/release-hardening.test.ts` (5/5 passed).
- **Four-dashboard functional audit fixes:** fixed misleading GPS availability wording in `client/src/pages/admin/Reports.tsx`, removed `stop.name` from `StopSurvey`'s `key` in `NewRouteBuilder.tsx` (preventing discarded readings while typing), added measured `±X m`/age diagnostics and 5 s clock-skew tolerance in `StopSurvey.tsx`, mounted `StopSurvey` in the existing-route editor (`client/src/pages/admin/Routes.tsx`) behind `VITE_FIELD_SURVEY=true`, cleared `ServiceNoticeForm` drafts on save, added manual refresh + double-click guard to `ChatReports.tsx`, and marked `docs/ADMIN_DASHBOARD.md`'s old single-campus selector note superseded.
- **Documentation & field-test prep:** added [`docs/BACKEND_MEMORY_AND_ARCHITECTURE.md`](docs/BACKEND_MEMORY_AND_ARCHITECTURE.md) and updated [`docs/GPS_REAL_DEVICE_TEST.md`](docs/GPS_REAL_DEVICE_TEST.md) for RKGIT Ghaziabad stop surveying, adaptive GPS cadence, multi-tab GPS standby, and the preview backend status.

### New empirical measurements

- **Backend memory (`node server/dist/index.js`, Node v22.23.5, PG 16.16, `DATABASE_POOL_MAX=10`):** startup **651 ms**; idle **82.99 MiB RSS** (63.56 MiB PSS); normal (12 WS + 100 REST) **148.65 MiB RSS** (129.01 MiB PSS); peak (25 WS + 300 concurrent REST, 300/300 HTTP 200 in 1,023 ms) **167.34 MiB RSS** (**147.62 MiB PSS**), 11 PG connections owned (10 pool + 1 LISTEN). **2.39× below the 400 MiB target.**
- **Go 1.24.3 minimal HTTP/JSON probe (outside repo):** startup **23 ms**, **6.29 MiB RSS** (6 threads). Rewrite **deferred** (no memory blocker; preserves shared TS domain logic and security parity).
- **Migration `042` locking & `SECURITY DEFINER` benchmark (50,000 `trip_stop_arrivals` / 15 MB + 10,000 `audit_events` / 2.1 MB):** total runtime **430 ms**, concurrent `SELECT` **11 ms**, concurrent `INSERT` **8 ms**, repeat migrate applied **0**, **11/11** cross-tenant / direct-helper / DDL / NULL-context checks passed (`42501` or `0 rows`).
- **200-stop synthetic ETA benchmark after `042` `SECURITY DEFINER` update (`after-042-secdef`):**

| Workload | Baseline (`1f80998`) | After `042` (`secdef`) | Delta |
| --- | ---: | ---: | --- |
| `cold` `getBusLive` | 60.87 ms / 12,332 B | 57.64 ms / 12,385 B | −5.3% ms |
| `warm40_incl_update` (p50 / p95 / bytes) | 12.65 / 16.04 ms / 318,721 B | 4.22 / 7.94 ms / 92,241 B | −66.6% p50, −50.5% p95, −71.1% bytes |
| `warm10_pure` (p50 / p95 / avg bytes) | 12.72 / 14.30 ms / 7,755 B | 3.86 / 6.10 ms / 2,093 B | −69.7% p50, −57.3% p95, −73.0% bytes |
| `advance20_incl_update` (p50 / p95 / bytes) | 12.73 / 14.38 ms / 155,909 B | 5.57 / 11.66 ms / 48,621 B | −56.2% p50, −18.9% p95, −68.8% bytes |
| `advance10_pure` (p50 / p95 / avg bytes) | 12.62 / 16.53 ms / 7,069 B | 5.05 / 6.13 ms / 2,128 B | −60.0% p50, −62.9% p95, −69.9% bytes |
| `allFix40` (p50 / p95 / bytes) | 12.79 / 15.30 ms / 319,445 B | 3.62 / 5.43 ms / 106,169 B | −71.7% p50, −64.5% p95, −66.8% bytes |
| `fleetSetupSummary20` (p50 / p95 / avg bytes) | 8.70 / 16.53 ms / 4,571 B | 3.50 / 6.89 ms / 1,383 B | −59.8% p50, −58.3% p95, −69.7% bytes |
| `studentFleetRows10` (p50 / p95 / avg bytes) | 84.26 / 92.38 ms / 13,705 B | 4.62 / 7.75 ms / 3,020 B | −94.5% p50 (18.2×), −91.6% p95, −78.0% bytes |

### Live read-only infrastructure probes (2026-12-22)

- **Production frontend (`https://mycampusbus.vercel.app`):** `/` HTTP `200` (CSP, HSTS, `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `Permissions-Policy`, canonical `Link`); unknown route HTTP `404` (`404.html`, `X-Robots-Tag: noindex`). `index.html` lacks `campusbus-revision` meta (older `2e81f44` deploy).
- **Production backend (`https://campus-bus-klef.onrender.com`):** initial cold-start request timed out (>25 s) / Vercel proxy returned Render `502`. After wakeup: direct `/api/ready` HTTP `200` (`x-campusbus-revision: 2e81f4439d36d17fb407f3df0d0497e6c38d2e57`); proxied `/api/ready` HTTP `200`; proxied `/api/config` HTTP `200` (confirms live `API_PROXY_SECRET` parity without reading values); direct `/api/config` without proxy key HTTP `503 BACKEND_UNAVAILABLE`.
- **Isolated preview backend (`https://campus-bus-isolated-release-preview.onrender.com/api/ready`):** HTTP `502` with `x-render-routing: no-deploy` (no active deploy).
- **Vercel env var names (no values read):** Production has `API_PROXY_SECRET`, `CAMPUSBUS_BACKEND_ORIGIN`, `VITE_SOCKET_URL`. PR #92 branch (`release/campusbus-prod-readiness`) has no branch-scoped preview env vars yet.
- **GitHub CodeQL default setup (`dynamic/github-code-scanning/codeql`, id `451964964`):** `configured` & `active` for `actions`, `javascript`, `javascript-typescript`, `typescript`; passed on PR #90 (`50518262481`), PR #91 (`50580269088`), `main` (`50752542698`), and PR #92 commit `027efcd` (run [51006492732](https://github.com/nitishdotdev/campus-bus/actions/runs/51006492732): `Analyze (actions)`, `Analyze (javascript-typescript)`, `CodeQL` all `success`). `code-scanning/alerts` API returned HTTP `403` for this integration token.

### CI `51006503970` (`027efcd`) root-cause fix (`hub.ts` subscribe/unsubscribe race)

- **Symptom:** on `027efcd`, Firefox passed (244/244) while Chromium (`verify`) failed `e2e/campusbus.spec.ts:195` (plus cascading `:247` and `fleet-tracking.spec.ts:59`) and WebKit failed `e2e/campusbus.spec.ts:90` (plus the same cascade) with student badge stuck on `Location unknown` despite `telemetryReplies: ["200 accepted=true reason=-"]`.
- **Root cause (confirmed from Playwright `trace.zip` WebSocket frames):** React StrictMode (or rapid route navigation in production) emitted `route:subscribe` (`#0`) → `route:unsubscribe` → `route:subscribe` (`#1`) within 7 ms. Request `#1` joined the room and ACKed `{ ok: true }`, then the stale request `#0` woke from its snapshot query and unconditionally called `void socket.leave(room)` in `server/src/realtime/hub.ts`, silently evicting the active `#1` subscription so the student never received `bus:update` while the driver received all 3 updates.
- **Fix:** replaced the pending-only `joining` map with `roomOwners` (tracking active + in-flight room tokens per socket, cleared on `leave` / denial / error / `releaseDriverRoute`) and added `leaveIfUnowned(room)` so superseded handlers across all 5 subscribe paths (`platform:operations:subscribe`, `platform:fleet:subscribe`, `route:subscribe`, `chat:subscribe`, `fleet:subscribe`) only leave a room when no active/newer owner holds it. Also guarded `chat:subscribe` catch and added error handling to `platform:operations:subscribe`.
- **Regression tests:** added `server/test/hub-subscribe-race.test.ts` (2/2 passed: proves superseded slow subscribe does not evict a newer fast resubscribe, and pure unsubscribe still leaves). Re-ran `live-assignment-sync.test.ts` (10/10), `tenant-isolation.test.ts` (33/33), `driver-revocation.test.ts` (4/4), `revocation-events.test.ts` (4/4), and `release-hardening.test.ts` (5/5).

### Local gates run on this revision

- `npm run lint`: pass (0 errors, 0 warnings); `npm run typecheck`: pass; `npm run build`: pass (`index-*.js` 438.02 kB / 137.18 kB gzip).
- `server/test/hub-subscribe-race.test.ts`: 2/2 passed; `server/test/release-hardening.test.ts`: 5/5 passed (new zero-`public.*`-grant test); `live-assignment-sync.test.ts` (10/10), `tenant-isolation.test.ts` (33/33), `driver-revocation.test.ts` (4/4), `revocation-events.test.ts` (4/4) passed; `eta-cache.test.ts` (5/5), `migrations.test.ts` (4/4), `rollback-compatibility.test.ts` (10/10) passed prior to the `SAVEPOINT` teardown-only edit.
- `scripts/*.test.mjs`: 40/40 passed. `client/src/` unit tests: 8 files / 51 passed.
- `npm run verify:recovery`: pass (44/44 tables match in row count and content fingerprint; tamper rollback + repeat restore OK).
- `npm run audit` and `npm audit`: 0 vulnerabilities.


## Production-readiness release candidate (`release/campusbus-prod-readiness`, based on PR #91 `1f80998`)

Date: 2026-12-22. Branch builds directly on PR #91 (`1f809982a24d95d5f7f13459b626910020ac9c27`, a strict descendant of `main` `2e81f44` and PR #90 `571cecc`). All local checks ran against Node 22, PostgreSQL 16.16 (local Docker), and Playwright browsers (`chromium-1248`, `firefox-1555`, `webkit-2370`).

### Local verification gates

- `npm run lint`: pass (0 errors, 0 warnings).
- `npm run typecheck`: pass (updated root script `-ws` to `--ws` for npm 12 compatibility; includes `shared` build, all workspaces, and `client` E2E typecheck).
- `npm run build` and `VERCEL_ENV=production VITE_SOCKET_URL=https://campus-bus-klef.onrender.com npm run build:web`: pass; zero `*.map` files in `client/dist`; production socket origin and revision meta tag verified. Bundle `index-*.js`: `438.06 kB` (`137.20 kB` gzip) vs baseline `438.03 kB` (`137.18 kB` gzip).
- `npm run seo:audit` (13 public URLs), isolated preview SEO audit (`--preview`), and `node client/scripts/seo-smoke.mjs`: pass.
- `shared`: 7 files / 59 tests passed.
- `server`: 52 files / 574 tests passed (including new `server/test/release-hardening.test.ts` and updated `arrivals.test.ts`, `migrations.test.ts`, `platformUsers.test.ts`, and `rollback-compatibility.test.ts`). The initial run caught a real regression where calling `passwordLoginLimits` twice split the shared failure limiter across `/api/auth/login` and `/api/super-admin/login`; fixed via shared `loginLimits` + `platformLoginSessionLimit` and verified passing.
- `scripts/*.test.mjs`: 40/40 passed.
- `client/src/` unit tests: 8 files / 51 tests passed (up from 6 files / 42 tests).
- `node scripts/test-reliability-mutations.mjs`: 7/7 GPS reliability mutations `KILLED`.
- `npm run verify:recovery`: pass (all 44 tables match in row count and content fingerprint through migration `042_eta_least_privilege_and_perf.sql`; same-count content tampering detected and rolled back; migration-current and repeat restore verified).
- `npm run audit` and `npm audit`: 0 vulnerabilities.
- Chromium E2E + axe (244 tests across 55 files, run in 3 sequential batches due to command timeout): 239 passed, 5 failed on batch 3 due to Workstream C copy/`role="status"` regressions (`Bus.tsx`, `PlatformSearch.tsx`, `AnalyticsExclusions.tsx`, `FounderReport.tsx`). After fixing those 4 files without weakening any test assertion, `super-admin-analytics.spec.ts` and `zz-driver-release.spec.ts` passed **14/14**.
- Sign-in stability (`e2e/live-connection.spec.ts` + `e2e/auth-session-race.spec.ts`), 3 independent runs: **7/7**, **7/7**, **7/7** passed.
- Captured screenshots (`CAMPUSBUS_CAPTURE=1`, gitignored) visually inspected for `student`, `driver`, `admin`, and `platform` at 1280 px and 390 px, plus `route-builder` at 390 px and `growth-analytics` desktop: clean hierarchy, borders, contrast, and zero horizontal overflow.

### 200-stop synthetic ETA and wire-byte benchmark (local PostgreSQL 16 + TCP byte proxy)

Synthetic route with 200 stops and 13 historical production trips, measured before (`1f80998`) and after migration `042_eta_least_privilege_and_perf.sql` (`campus_tenant.live_bus_projection_cached_v2` in `LANGUAGE plpgsql`):

| Workload | Baseline (`1f80998`) | After migration `042` (`plpgsql`) | Delta |
| --- | ---: | ---: | --- |
| `cold` `getBusLive` | 60.87 ms / 12,332 B | 54.28 ms / 12,385 B | −10.8% ms |
| `warm40_incl_update` (p50 / p95 / bytes) | 12.65 / 16.04 ms / 318,721 B | 5.51 / 9.42 ms / 92,241 B | −56.4% p50, −41.3% p95, −71.1% bytes |
| `warm10_pure` (p50 / p95 / avg bytes) | 12.72 / 14.30 ms / 7,755 B | 5.32 / 7.54 ms / 2,093 B | −58.2% p50, −47.3% p95, −73.0% bytes |
| `advance20_incl_update` (p50 / p95 / bytes) | 12.73 / 14.38 ms / 155,909 B | 7.12 / 13.19 ms / 48,621 B | −44.1% p50, −8.3% p95, −68.8% bytes |
| `advance10_pure` (p50 / p95 / avg bytes) | 12.62 / 16.53 ms / 7,069 B | 6.37 / 7.40 ms / 2,128 B | −49.5% p50, −55.2% p95, −69.9% bytes |
| `allFix40` (p50 / p95 / bytes) | 12.79 / 15.30 ms / 319,445 B | 5.02 / 6.81 ms / 106,169 B | −60.8% p50, −55.5% p95, −66.8% bytes |
| `fleetSetupSummary20` (p50 / p95 / avg bytes) | 8.70 / 16.53 ms / 4,571 B | 4.53 / 5.73 ms / 1,383 B | −47.9% p50, −65.3% p95, −69.7% bytes |
| `studentFleetRows10` (p50 / p95 / avg bytes) | 84.26 / 92.38 ms / 13,705 B | 6.62 / 13.19 ms / 3,020 B | −92.1% p50 (12.7×), −85.7% p95, −78.0% bytes |

Note: the target of historical ETA p95 < 20 ms on the 200-stop synthetic benchmark is met locally across every warm and advance workload (`5.73–13.19 ms` p95). An intermediate `LANGUAGE sql` version re-planned the correlated ETA query on warm hits; switching `live_bus_projection_cached_v2` to `LANGUAGE plpgsql` with a `FOUND` fast path eliminated that overhead.

### Evidence boundaries and unverified gates

- **Hosted CI (Chromium, Firefox, WebKit, CodeQL) and Vercel Preview:** run on the pushed draft PR branch SHA (see the PR checks for final hosted outcomes).
- **Render and Neon live inspection:** no Render or Neon credentials are connected in this VM; live backend config, `PASSWORD_RECOVERY_KEY`, `API_PROXY_SECRET` parity, Neon pooling, and hosted staging/production smoke tests were not executed here.
- **Physical-device GPS:** all browser GPS tests use emulated browser coordinates; real Android/iOS field testing (`docs/GPS_REAL_DEVICE_TEST.md`) remains unverified.
- **Agent delegation note:** this environment's subagent tool supports `inherit`/`flash_lite`/`flash`/`pro` rather than named Gemini 4 Neon/Helium tiers; subagents ran with `inherit`.

## Session startup recovery after a temporary API failure

Local candidate based on `2e81f44`: Node 22 typecheck (including E2E), frontend production build, and lint passed. Lint reported one existing `Schedules.tsx` hook dependency warning. Shared tests 59/59, client unit tests 34/34, and script tests 40/40 passed.

The four new Playwright cases passed on desktop and mobile profiles (8/8) against the built frontend and intercepted session responses, using Chromium 143.0.7499.0. Verified two bounded retries, recoverable error and keyboard retry without an early sign-in redirect, the password-change requirement after recovery, and unchanged handling of 401 and 403.

This was local, synthetic verification. No production access, GPS, or records were used. The full PostgreSQL-backed and hosted browser matrices remain release gates.

## Route builder stop lookup

Local checks against the increment based on `073db18`: lint, full typecheck (including E2E), and production build passed. All 17 route-builder provider tests and all 6 route-builder Chromium E2E tests passed with Node 22.23.5, PostgreSQL 16.16 and Chromium 156.0.8078.4. The browser tests use signed-in disposable data and controlled map provider responses. They verify provider errors preserve manual entry, selecting an ambiguous match—not merely searching—places the pin, toggling off automatic search does not send the unconfirmed draft, and a failed online request does not falsely report the browser as offline. A separate signed-in visual check found no page overflow at 320 or 1280 px; before/after captures were inspected.

Saved-route editor follow-up on `0cfadc0`: all 7 route-builder Chromium E2E cases passed. The added browser regression verifies that reordering a stop cancels its stale lookup, selection changes the draft pin count without saving, candidate buttons are disabled during the write, and saved stop IDs survive. Run shared-package builds before starting Vite E2E: the initial parallel run produced a same-URL reload mid-form at the time `shared/dist` was rebuilt; the sequential run passed without weakening the test.

Not verified: live provider credentials, licensing or regional accuracy, and the full hosted browser matrix. No provider was called and no production configuration was changed.

## Student sign-up simplification (branch `feat/simplify-student-signup`)

- Synced with `main` at `d6bafc4` (PR #44 and PR #47 merged). Local gates on the synced head: lint, typecheck, build, `npm audit --audit-level=high` (0 vulnerabilities), shared 47 of 47, server 458 of 458, full Chromium suite 170 of 170 (exit 0). Preview-specific checks against the Vercel preview are not yet run; see the release brief status.

Scope: the student sign-up page now has one compact form. It asks for full name, email, a choice between an invitation code and a college selected from the directory, password with a show toggle, a required Terms and Privacy checkbox, and a log-in link. Field-level errors appear inline. Server-side rules are unchanged: only opted-in colleges are offered, invitations are email-bound and single-use, and the role is never taken from the request body. No migration and no data change. The Terms checkbox is enforced in the client only, and no acceptance record is stored.

Gates, run locally on PostgreSQL 16 with the CI environment variables, on the branch head after these changes:

- `npm run lint` and `npm run typecheck`: pass.
- `npm test`: shared 47 of 47; server 458 of 458 (was 457, plus the new expired-invitation test). The CI helper tests also pass.
- `npm run build` and the Vercel-style web build (`VERCEL_ENV=production`): pass. No source maps are emitted, and the built page contains the production socket origin.
- `npm audit --omit=dev` and `npm audit`: 0 vulnerabilities.
- `npm run verify:recovery`: pass, including the repeatable restore.
- Playwright Chromium, full suite: 168 of 168 pass locally. The enrollment spec (5 of 5) includes an axe WCAG 2.x AA scan of the inline-error state, the 320 px layout check, and a regression test that the joining method is locked while a signup is pending.
- New real-stack Super Admin test: through the dashboard, a Super Admin creates six named local colleges in the disposable E2E database, opens each for enrollment, and students see only those. A closed college stays out of the directory and is refused by the API.
- Sign-in suites (`live-connection`, `auth-session-race`), three independent runs: 6 of 6 each run.
- Hosted CI on head `f72f9fc`: `verify`, `browsers (firefox)` and `browsers (webkit)` all succeeded. Chromium 168 of 168, Firefox 168 of 168, WebKit 168 of 168. Server 458 of 458, shared 47 of 47. No tests skipped (`# skipped 0`). Run: https://github.com/nitishdotdev/campus-bus/actions/runs/48965768346
- The Playwright browser CDN is blocked in this sandbox. Firefox and WebKit ran only in CI.
- Screenshots (inspected by eye at 320 px and 1280 px): [`docs/verification/signup-redesign/`](docs/verification/signup-redesign/).

Not claimed: hosted deployment, physical-device GPS, and production readiness. No deploy was run.

## Combined dashboard acceptance: four roles, one new college

The isolated [four-role operational spec](client/e2e/zzzz-four-role-operations.spec.ts) passed on Chromium with the application from integration head `c67ca7365b5f81c389a968cd1ff9d134f41b6bcd` (1/1, 23.2 s test; 26.4 s including startup). The same spec passed twice consecutively on the preceding integration tree (2/2, 48.6 s). These are local runs on PostgreSQL 16 and the pinned Chromium binary, not GitHub Actions or production evidence.

- A new test operator uses the real password, operator-authorized MFA enrollment and TOTP login flow; this session creates a college and opens public enrollment. A student then explicitly picks that new college during browser signup.
- An ordinary college administrator creates a bus, route with ordered stops, driver and assignment. The driver's notification and persisted acknowledgement precede starting a trip. No map marker exists before the first accepted fix.
- Playwright supplies simulated **device** coordinates through the browser Geolocation API. The real telemetry endpoint accepts them; the admin and student snapshots and rendered maps agree. After the student's real WebSocket is disconnected, the driver moves; the student's selected bus catches up visually when the socket reconnects.
- Archiving the active bus returns `409 TRIP_ACTIVE`; ending the trip leaves readable history. Student and driver views receive a published announcement and its removal. A second college's signed-in student does not see the test bus or notice in its default lists. The ordinary admin's settings survive reload, no platform-only management controls are shown, and the platform overview returns `403 FORBIDDEN_SCOPE`. Direct mutation authorization is also covered in [platform account integration tests](server/test/platformUsers.test.ts).
- **Scope:** A pre-existing college administrator is a fixture; external administrator invitation mail, physical GPS, hosted deployments and the complete cross-browser/viewport matrix are separate gates. No successful application responses are mocked. The test closes enrollment and signs the operator out; it never connects to a non-loopback database.

## Phase 6: assignment receipts and real-time updates

[Phase 6 verification](docs/PHASE6_REALTIME.md) separates independent local tests from the pending stacked-branch CI. The out-of-order student fleet regression failed before the fix and passed after it.

## Final deployment verification, PR #21

[CI at `3621bc0`](https://github.com/nitishdotdev/campus-bus/actions/runs/48560045115) passed all three jobs. Chromium, Firefox and WebKit each passed 114 E2E tests, including the three-role lifecycle, accessibility and nine-width matrix. Shared and server suites passed 47 and 265 tests. Lint, typecheck, build and both dependency audits passed. The existing 26-table backup and restore drill remains the recovery baseline.

Deployment review reproduced the unconfigured Preview's `503 BACKEND_UNAVAILABLE` and verified that the production Render API independently returned readiness and revision `49992b6046c4d9615f38b3d5204ca9a013251e74`. That API serves an older revision and is separate from the staging target. The protected Preview uses a standalone Render service and an empty Neon project provisioned for PR #21. The staging configuration and rollback procedure are in [Deployment](docs/DEPLOYMENT.md#pr-21-staging).

The release audit identified a trip/live-bus lock-order inversion between concurrent revocation and telemetry. The cleanup transaction now acquires the trip row first, matching driver writes. The audit also found that the static frontend CSP allowed only the production socket host. The Preview alias now selects a staging-specific CSP, and the proxy forwards the public API revision header.

### Release audit follow-up

- The first isolated stage deployment at `2682e50` reported the same revision in the Vercel HTML, proxied readiness header and direct Render probe. The browser signed into all three roles, retained each session after reload, and confirmed the exact-origin CSP, host-only secure cookies and direct WebSockets. The deployed browser received a driver assignment, started a trip and advanced to the next stop using an emulated browser location. Desktop and mobile views were captured in each role.
- Sign-in and session issuance now share the login schema's email normalization. The focused rate-limit and login-load suites passed 10 tests, and the focused revocation and proxy suites passed 4 and 6 tests respectively.
- The first hardening CI run passed Firefox and WebKit (114 each). Chromium passed 113 tests and failed while positioning a marker 0.03125 px outside the test setup's edge band. The test now places the marker inside the band with a margin while retaining the geometry, scrolling and selection assertions.
- No migration or production data change was needed. Stage accounts and trip records exist only in the dedicated database. Production is still on the earlier API revision. Its Render service currently uses Free compute, which can sleep and is below the always-on plan documented in the Blueprint. Physical-device GPS and the production smoke gate are separate from staged browser emulation.

## Administrator and student workflows, PR #21

Base checkpoint `de2b882`. Administrator checkpoint `a083af2` and student checkpoint `4367284` were pushed to draft PR #21.

| Gate | Evidence |
| --- | --- |
| Shared tests | 47 passed |
| Server tests | 265 passed on PostgreSQL 16, including the 30 tenant-isolation tests and regression coverage for replacement and repeat revocation |
| Lint, typecheck, production build | Passed locally on Node 22. |
| Audits | Production and full dependency audits each reported zero vulnerabilities |
| Firefox route editor | Passed create, save and reorder after reload, coordinate rejection, and dismissing a discard prompt at 390 px |
| Firefox Schedules | The baseline route overflowed at 1024 px by four pixels. The revised student matrix passed all nine widths. A separate authenticated measurement confirmed that the collapsed stop list has no layout box and its expanded box fits the viewport. |
| Responsive and accessibility | Chromium passed the nine-width matrix for all three roles and the administrator, driver and student accessibility scans. Firefox passed the student matrix including the expanded schedule. |
| Browser workflow regressions | Chromium passed assignment create, replace, revoke and duplicate prevention. Chromium and Firefox passed saved-route cross-page persistence and a live two-student message exchange. |
| Screenshots | Reviewed the administrator overview and 390 px route editor, the student schedule at 1024 px, and the driver dashboard. |
| Browser suite gate | The Chromium suite at `4367284` exposed an assertion that still expected the old Paused label. After the assertion was updated, the isolated socket drop and recovery scenario passed. Fresh full browser runs are required on the updated revision. |
| Vercel preview | Both checkpoint previews built successfully. Their `/api/ready` returned `503 BACKEND_UNAVAILABLE`. The backend origin, proxy secret and socket URL are scoped to Production. No separate CampusBus preview API was listed. Authenticated role checks are blocked. |
| Recovery | The prior 26-table restore passed. This checkpoint leaves migrations and storage unchanged. |

The first concurrent browser run reused a disk-based administrator session across separate test databases. The scenario suite now keeps session state inside each test worker. The whole suite must still complete after the change. Playwright's optional GTK dependency preflight was skipped in the local WebKit test environment after a page-load check confirmed that the bundled headless WPE browser could run.

## Shell, student cards and checkpoint gates (PR #21, checkpoint after `72ac05a`)

**CI on `72ac05a`.** `verify` and `browsers (webkit)` passed. `browsers (firefox)` failed in two tests. Both are fixed in this checkpoint, and neither has been run in Firefox locally, because the sandbox has no Firefox binary.
- `responsive-matrix`, student `/student/schedules` at 1024 px: Firefox reports `p`, `ol.nb-trip-route` and `li` 4 px past the viewport. **The first fix did not work.** CI on `56f682a` still failed this way. The card columns became `minmax(min(260px, 100%), 1fr)`, which did not change Firefox's result. The current checkpoint also bounds each card to its track (`width: 100%`, `max-width: 100%`), and the `details` and `summary` elements may shrink. Chromium shows zero overflow at 1024 and 1280 px. Firefox must be confirmed by CI, because the sandbox has no Firefox binary.
- `layout.spec.ts` at 320 px, all three browsers on `56f682a`: axe `target-size` flagged the zoom-in control on `/driver`. The recenter control moved to the top-right and crowded it. The recenter control is now bottom-left (`ff103d3`).
- `admin-scenarios`, route reorder: the test reloaded before the "Save stops" request had finished, so Firefox showed the old order. The test now waits for "Stops saved in order." before reloading. The product code is unchanged.

**Shell.** Desktop sidebars for student, driver and administrator now stretch the full row height. Previously the sidebar background stopped at the viewport edge on tall pages (before and after captures in the session). Only the inner wrapper sticks and scrolls. On phones and tablets the drawer is the single scroll container. Captured at 1280 px: student Available Buses, driver dashboard and administrator overview.

**Student.** Available Buses cards group facts into tiles, highlight only the bus's own next stop, and use a Save route toggle. The timeline rule moved to the student stylesheet, where student pages load it. The map's recenter control moved to bottom-left. The duplicate map caption on the student dashboard is removed.

**Administrator.** Quick-action labels wrap inside their tiles. Overflow of "Post Announcement" is fixed.

**Local Chromium runs on this checkpoint (sandbox, Chrome 158, Playwright-started servers):**
- Full suite before the final map fix: 111 passed, 1 failed. The failure was `layout.spec.ts` at 320 px. Axe `target-size` flagged `.leaflet-control-zoom-in` on `/driver`, because the recenter control I had moved to the top-right crowded the zoom controls on a narrow map.
- Fix: the recenter control moves to bottom-left, away from the zoom controls and the attribution. Re-run of `layout`, `responsive-matrix`, `zz-driver-release`, and `map-rendering`: 20 passed.
- Student-facing specs (`campusbus`, `map-rendering`, `student-responsive`, `responsive-matrix`, `zz-integrated-workflow`): 17 passed, before the final map fix.
- Administrator route scenario and the nine-width matrix for all three roles: 16 passed, before the final map fix.

**Engineering gates.** `npm test`: all passed, 47 and 264 tests across the two test projects. `npm run build`: passed. `npm run audit`: exit 0. `npm run lint`, client typecheck and root typecheck: passed. The recovery drill was not repeated, because this checkpoint changes no migration, schema or storage code.

**Cross-college review.** The existing `tenant-isolation.test.ts` covers reads, writes, chat, saved routes, assignments, telemetry, occupancy, end-trip, sockets and tickets across colleges. I reviewed those cases and found no new defect, so no server test was added.

**Not verified or not done:**
- Firefox and WebKit runs on this checkpoint: pending CI.
- Vercel preview with real authenticated sessions: not inspected in this checkpoint.
- Design skill installs (Impeccable, UI UX Pro Max, Frontend Design, Playwright MCP, axe-core): not attempted again. The sandbox blocks outbound hosts other than package managers, as recorded earlier.
- Administrator workflows (route builder mobile alternatives, the bus and driver assignment lifecycle, and the empty and error states of the management tables) and the student Chat, Schedules, Saved Routes, Announcements and Account pages: not redesigned in this checkpoint.

## Driver dashboard redesign and responsive matrix (PR #21, in progress)

Local runs in this sandbox, Chromium 158 through `CHROMIUM_PATH`. Playwright started its own servers. Firefox and WebKit could not be run locally, so they come from CI.

- `zz-driver-release`, `zz-driver-notifications`, `zz-integrated-workflow` and `operations`: 15 passed in the last run.
- `campusbus.spec.ts`: 9 passed.
- `responsive-matrix.spec.ts` (rewritten, see below): 3 passed, one test per role across 9 widths.
- `npm run lint`, client typecheck and root typecheck: passed.

**Responsive matrix.** Each role signs in once and visits each route once, then resizes the same page through 320 to 1920 px. This replaces a full reload at every width, which sent about 1,500 requests as one account. At each width it asserts: no API response other than 2xx or 304 (so no unexpected 401, 429 or 5xx); a seeded, authenticated value on routes with a known marker (for example `Total buses` at least 1, `CB-01` on driver and bus pages); no error or authentication text; no page-level overflow; and no overlap between visible buttons, links and fields outside maps and dialogs.

**Defects found by these checks and fixed:**
- After a driver ended a trip, a telemetry send still in flight could replace "Trip ended. Location sharing has stopped." with "The server closed this trip." The end action now marks the trip as ended by the driver, and the server-close message is suppressed for it. Covered by the integrated workflow, step 12.
- Two skip links overlapped at the top of every administrator page. The administrator layout's own link is removed, and its `<main>` now uses `id="main"`, the same target as the global link.
- The redesign had dropped the link from the dashboard to My Bus and the `aria-live` region for GPS status. Both are restored.

**Test assertions changed on purpose** to match the redesign. These are not weakened checks:
- The greeting is text, not a heading.
- The no-assignment copy reads "You have no bus assigned, so there is no trip to run."
- With no assignment, the page shows no trip controls. A disabled Start button is no longer rendered as a placeholder.
- ETA is a definition-list value, not a link.
- The map selector is `.nb-ops-map`, the new name of the driver map section.

**Backup and restore drill** (`npm run verify:recovery`, with `RECOVERY_BASE_URL` set to a local role that can create databases): passed. All 26 tables matched after restore. The restored schema was migration-current. A second restore onto a populated database also matched. The drill ran against local test databases only.

**Not verified yet:** a single full Chromium run after these changes, Firefox and WebKit in CI, and the Vercel preview.

## Intermittent 429 in the administrator revoke call (PR #21, checkpoint `2ef7116`)

The failing CI step was `client/e2e/zz-driver-notifications.spec.ts` at the administrator's `PATCH /api/admin/assignments/:id`. It returned `429 RATE_LIMITED` in the Chromium and Firefox jobs at `49e9ed8`.

**Which limiter.** The 429 body, captured by the revised assertion message in `419b2e9` and `2a18927`, named `budget: request-budget` and `scope: user`. That is the signed-in budget in `server/src/app.ts`: 600 requests per minute, keyed by account.

**Why it happened.** One administrator page load sends 10 to 20 API calls in development, because StrictMode mounts each fetch twice (measured locally: `/admin` 18, `/admin/trips` 20, `/admin/buses` 10). The responsive matrix loads 12 administrator routes at 9 widths on one account, and the suite signs the same demo accounts into many contexts. Every context drew on one account budget, so the budget ran out within a minute. The test passes locally in isolation and in full runs on Chrome 158, so the failure depends on timing: it depends on how many requests land in one fixed minute.

**Fix.** The signed-in budget is now keyed by browser session (`session:<token hash>`), not by account. Each browser keeps its own 600 per minute. The per-address backstop is unchanged. Regression test: `server/test/rateLimitSharedNetwork.test.ts`, one account signed in from two browsers. It fails under the old key and passes under the new one.

**Tradeoff.** An account signed in from N browsers can now make up to N times 600 authenticated requests per minute. The per-address backstop (3000 per minute) still bounds one address. This is recorded in `docs/SECURITY_AUDIT.md`.

**Verification.** Server suite: 261 / 261 passed locally, including the new test. CI run `48513564312` on `2ef7116`: `verify` (Chromium, including `zz-driver-notifications`), `browsers (firefox)` and `browsers (webkit)` all passed. Before the fix, the same commit range failed in Chromium and Firefox at the same assertion.

**Not verified here.** Playwright's bundled Chromium and the Firefox and WebKit binaries cannot be downloaded in this session (the sandbox proxy blocks their CDN), so the cross-browser results come from GitHub Actions only.

## Public landing page and information pages

All six public routes were checked as a production build. The Vercel route table resolves each clean URL to HTML with a route-specific title, canonical URL and social tags. The generated sitemap has six entries. Protected URLs use the noindex app shell, and API requests retain the existing proxy destination.

| Gate | Local result |
|---|---|
| Lint, typecheck, full build and Vercel production-mode frontend build | Passed |
| Shared unit and property tests | 29 / 29 passed |
| Server unit and PostgreSQL integration tests | 120 / 120 passed |
| Focused browser tests for the public routes, landing page and authentication | 41 / 41 passed |
| Public layouts, 320, 375, 390, 768, 1024, 1280, 1440 and 1920 CSS px | No horizontal overflow detected |
| axe WCAG 2.2 AA checks on all public routes, desktop and mobile | Zero violations in the tested views |
| Production and full dependency audits | Zero vulnerabilities reported |
| PostgreSQL recovery drill | All 15 tables matched after restore. A repeat restore also matched. |

The last complete local run of the initial candidate had 86 passes, five failures and two skipped cases. The tracking and driver failures passed in isolated reruns, including the skipped fleet scenarios. An early failed live trip could leave a trip active and affect tests expecting an idle driver. The clean GitHub run passed all 93 tests, including the live trip and fleet scenarios. See [initial candidate CI](https://github.com/nitishdotdev/campus-bus/actions/runs/47660220231).

The final candidate adds the shared yellow and italic Bus wordmark to the public header, footer, tracking preview, sign-in and signup layouts, and the social image. Public browser tests check the accessible CampusBus link and styled Bus badge. The student dashboard displays announcements marked as alerts. Administrators receive driver incident reports. FAQ item 5 points students to Announcements.

The Privacy Policy now distinguishes the configured raw GPS cleanup from the latest position and operational records. Email is the channel for access, correction, deletion and privacy requests. Account disablement stops access and does not erase the record. The Terms describe role access, expected use and the limits of tracking estimates. The repository does not establish the legally responsible entity, the backup or operational-record retention schedule, or a deletion turnaround. The published text makes no promises about those items. See the [official commencement notice](https://www.meity.gov.in/static/uploads/2025/11/c56ceae6c383460ca69577428d36828b.pdf) for the phased dates of India’s DPDP Act.

Release evidence is tied to the merge revision in [PR #15](https://github.com/nitishdotdev/campus-bus/pull/15), the [main CI runs](https://github.com/nitishdotdev/campus-bus/actions/workflows/ci.yml?query=branch%3Amain), and the [automatic production release runs](https://github.com/nitishdotdev/campus-bus/actions/workflows/production.yml). Acceptance requires matching frontend and backend revisions, direct verification of all six public URLs, and all 48 production smoke checks. Physical-device GPS testing remains pending.

## Administrator dashboard (feat/neubrutalist-admin-dashboard, merged in PR #11)

Scope and coverage are in `docs/ADMIN_DASHBOARD.md`. The administrator area and its server additions changed. The server additions are `GET /api/admin/stats`, `GET /api/admin/reports`, and an optional `q` search on `GET /api/admin/users`. No migrations, tables or dependencies were added. Student and driver pages were not restyled. Local PostgreSQL and the e2e database were used. Production was read through the existing release workflow only.

Merged as `96da4da` (merge of `e7b868f`) after CI passed on the PR head.

| Gate | Result on `e7b868f` |
|---|---|
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run build` | Passed |
| `npm test`: shared unit and property suite | 29 / 29 passed |
| `npm test`: server unit and PostgreSQL integration suite | 119 / 119 passed |
| `npm run test:e2e`, full Chromium suite including axe | 85 / 85 passed |
| Live connection lifecycle (`live-connection.spec.ts`) | 4 / 4 passed |
| `admin-dashboard.spec.ts`, 10 viewports from 320 × 640 to 1920 × 1080 | Passed. No document overflow. |
| `npm run audit` and `npm audit` | 0 vulnerabilities |
| The brief's 35 scenarios | 35 automated, 0 partial. See `docs/ADMIN_DASHBOARD.md`. |
| CI on the merged commit `96da4da` | Passed (run `47605762690`) |

Defects found and fixed in this work, each covered by a test:

- The bus marker had no `bus-marker` hook, so the fleet-marker assertion found nothing.
- Screen-reader-only table headings extended the page past the viewport at 320 to 390 px.
- The closed mobile sidebar sat off-screen, which the layout check flags.
- The account button had no accessible name on phones.
- The live-fleet bus row appeared in two tables, so two assertions were ambiguous.
- Dark theme failed WCAG contrast on black text over dark tone surfaces and on yellow headings.
- The logout scenario revoked the session the other administrator tests shared.
- Each admin page load opened two socket tickets in development, because React StrictMode mounts effects twice. One shared connection now owns the socket. A page load now requests one ticket, and in-app navigation requests none (measured: 22 to 11 tickets over 11 full loads, and 0 for 9 in-app clicks).
- Leaving the fleet map while a zoom animation was running threw a Leaflet error. The fit is now unanimated and the map stops animations before removal.
- Two assertions depended on run order (a hard-coded unread count, and an ambiguous bus row). They now describe what the page shows.

Run notes:

- The Playwright browser download is blocked by the sandbox proxy. The run used Google Chrome through the existing `CHROMIUM_PATH` setting. No proxy or TLS setting was changed.
- Socket tickets are limited to 30 per minute per user. This limit was not raised. Full reloads cost one ticket each, and in-app navigation costs none.
- Sign-in attempts are rate limited. The admin specs sign in once and reuse the stored session.
- One earlier full run had a single unexplained driver-journey failure that did not reproduce in three later full runs.

Not verified, and why:

- Physical-device GPS, real mobile signal loss, and background or screen-lock behaviour were not tested. Automated tests use the browser geolocation mock and simulated telemetry failures.
- Fonts from the reference are not bundled, so the dashboard uses Inter.

### Production state after merge

> **Superseded.** This snapshot describes `96da4da` and the failures seen then. The current result is in [Final production acceptance](#final-production-acceptance-main-at-1a68765-48-of-48) below (48 of 48 at `1a68765`). The rows are kept as history.

| Item | Result |
|---|---|
| Render `campus-bus` readiness for `96da4da` | Ready (`wait-for-render` passed in runs `47606381746` and `47606756361`) |
| Vercel production deploy from `96da4da` | Succeeded in run `47606381746`. The frontend revision check passed. Vercel project `campus-bus-yjtp` owns `ccampusbus.vercel.app` (checked by the workflow). |
| Production release workflow, `workflow_run` after CI | Gates passed. Deploy succeeded. Smoke suite failed (run `47606381746`). |
| Three-role smoke suite | 26 of 28 checks passed. Failures: administrator sign-in returns `401 INVALID_CREDENTIALS`. Driver sign-in fails, and the driver smoke email has no production account. The student role passes. The full 48-check target is not reached. |
| Read-only account-binding diagnosis (run `47606756361`) | Administrator: the email matches an active administrator; the password binding has no line break; sign-in still returns 401, so the secret does not match that account's password. Student: matches an active student. Driver: the email has no account. |
| Legacy Vercel project `campus-bus` | Not modified. Its `CampusBus` repository is not reachable from this session. |

Blockers that need the owner (no account or secret was changed here):

1. `SMOKE_PASSWORD` does not match the production administrator's password. Either correct the GitHub `production` secret or change the account password, by the owner's decision.
2. `SMOKE_DRIVER_EMAIL` has no production account. Provide an existing active driver's smoke credentials, or create a driver account.

After both are fixed, run **Production release** on `main` with `verify-deployment` to complete the 48-check suite.

### Final production acceptance (`main` at `1a68765`, 48 of 48)

Result: automated production acceptance **passed**. The three-role smoke suite passed 48 of 48 checks on the release commit, in two separate workflow runs. Physical-device GPS testing has **not been run** and remains pending.

| Item | Result | Evidence |
|---|---|---|
| CI on the release commit | Passed on `main` for `1a68765`. | CI run `47647798427` (push, success) |
| Production release (`deploy-release` on `main`) | Succeeded. The Vercel production deploy, the frontend revision check, Render readiness and the three-role smoke suite all passed. The job ran, so the `CAMPUSBUS_DEPLOY_ENABLED` gate evaluated to `true` at that time. | Run `47652279006`, job `release` |
| Three-role smoke suite (release job) | **48 of 48 checks passed.** | Run `47652279006`, log line "48 of 48 checks passed." |
| Independent production verification (`verify-deployment` on `main`) | **48 of 48 checks passed.** Render reported `1a68765` ready and the frontend served `1a68765`. | Run `47652296063`, log line "48 of 48 checks passed." |
| Frontend and Render serve the same revision | Passed. The frontend revision meta tag and Render readiness both report `1a68765`. | Runs `47652279006` and `47652296063` |

Earlier failing rounds, kept for history: 26 of 28 checks at `96da4da` (run `47606381746`), and 32 of 38 checks at `4bd456a` (run `47615682321`). Between `4bd456a` and `1a68765`, the only repository change to the deployed code path was the production workflow file. The server code did not change, so the fix lay in the GitHub `production` secrets or in the production accounts. This session did not change either and cannot read them, so the specific correction is not recorded here. The owner should record what was changed.

The driver-side `403` seen in the earlier round matched the password-change gate (`PASSWORD_CHANGE_REQUIRED`). Its exact cause was not captured then, so that match is a hypothesis, not a confirmed root cause.

The release trigger was disabled temporarily in PR #14. This change restores the `workflow_run` trigger, so a successful CI run on `main` starts the release again while `CAMPUSBUS_DEPLOY_ENABLED` is `true`.

Not verified: physical-device GPS, real mobile signal loss, and background or screen-lock behaviour. Browser GPS mocks are not physical-device evidence. The checklist below covers these and has not been run.

#### Physical-device GPS checklist (manual; not run)

Run each device once on the production frontend with a real driver account and a real route. Do not use simulated trips for this checklist. Record device model, OS, browser version, date and time (IST), and the run ID or screenshot for each step.

**Android Chrome**
1. Sign in as the driver on a phone outdoors with GPS enabled. Grant location when prompted. Confirm the permission shows "Allow" in site settings.
2. Start a trip on an assigned bus. Confirm the status shows LIVE within 10 seconds and the reported accuracy is shown.
3. Walk or drive for at least 3 minutes. Confirm the admin fleet map on a second device moves the marker and the timestamp advances.
4. Turn Wi-Fi and mobile data off for about 60 seconds. Confirm the driver UI shows the offline or retry state, not a false success. Restore the connection. Confirm samples resume with no duplicate or out-of-order positions on the admin map.
5. Deny location permission. Confirm the driver sees a clear error and no position is sent. Restore the permission.
6. Lock the screen for 2 minutes during a trip. Note whether tracking pauses. This is expected behaviour to record, not necessarily a failure.
7. End the trip. Confirm the bus shows STALE or OFFLINE after the freshness threshold, not LIVE.

**iOS Safari**
1. Repeat steps 1–3 above. Note whether Safari asks for "While Using the App" or "Allow Once" and record the choice.
2. Repeat step 4 (network loss and recovery). Confirm no duplicate or out-of-order positions.
3. Switch to another app for 2 minutes and return. Record whether tracking resumes automatically or requires the driver to act.
4. Check Settings → Privacy & Security → Location Services for Safari. Record the setting observed.
5. Repeat step 7 (end trip, stale state).

**Both devices, pass criteria**
- No driver position is shown at (0, 0) or any invented location.
- Accuracy values above the configured threshold do not advance a stop or show as LIVE.
- Screenshots of the driver and admin views are attached to the test record.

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
| Authenticated production smoke | Superseded. This was blocked by HTTP 401 `INVALID_CREDENTIALS` for the designated administrator at the time. The current result is 48 of 48 at `1a68765`, see [Final production acceptance](#final-production-acceptance-main-at-1a68765-48-of-48). |

The [driver scenario matrix](docs/DRIVER_DASHBOARD.md#scenario-coverage) maps all 50 scenarios to evidence, including labelled placeholders and tests with controlled browser responses. The [screenshot gallery](docs/verification/driver-dashboard/README.md) contains all 11 viewport captures, desktop and mobile dark-theme captures, and an active-trip image. The browser suite exercises keyboard focus, automated axe checks, placeholding unsupported actions, failed trip-end recovery, GPS watcher cleanup and location fan-out. Physical GPS, recovery after real mobile signal loss, and background or screen-lock behavior remain separate [device acceptance checks](docs/GPS_REAL_DEVICE_TEST.md).

Superseded: the production deployment at the time of this round was `e821de8`. The current production revision is `1a68765`, see [Final production acceptance](#final-production-acceptance-main-at-1a68765-48-of-48). The release candidate is in [draft PR #9](https://github.com/nitishdotdev/campus-bus/pull/9). See the [production verification run](https://github.com/nitishdotdev/campus-bus/actions/runs/47512841644) and [read-only administrator audit](https://github.com/nitishdotdev/campus-bus/actions/runs/47512939737). The consumed one-time recovery workflow is manually disabled.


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

## Multi-college remediation (PR #18, branch `remediation/multi-college-security-hardening`)

Scope: tenant isolation at runtime, socket ticket binding, audit attribution, explicit recovery configuration, and frontend security headers. Audited base: `d196249`.

### Changes verified

| Area | Evidence |
|---|---|
| Two-college isolation (`server/test/tenant-isolation.test.ts`) | Colleges share bus codes, route codes, stop names, driver names and schedules. Cross-college probes for students, admins, drivers, chat, saved routes, stats, search, sockets, campus settings, assignments and user actions must match a nonexistent-id response exactly. Mutation check: bypassing tenant scope on `GET /api/routes` fails the suite. |
| Audit attribution | A College B self-service password change was stored under College A. Fixed. Regression test in the same suite. |
| Socket tickets bound to college (migration 015) | Redemption requires the ticket college to match the live user's college. Mutation check: removing the match fails the binding test. Also covered: single use, origin binding, expiry, revoked sessions, and exactly one winner under 8 concurrent redemptions. |
| Recovery drill configuration (`recovery-config.ts`) | No built-in credential. Missing or malformed `RECOVERY_BASE_URL` fails before any connection. Unit tests cover four cases. |
| Frontend headers (`client/vercel.json`) | Read from a live preview response (see below): `Content-Security-Policy`, `Strict-Transport-Security: max-age=63072000; includeSubDomains`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`. |

### Commands and results (local, commit `2b96aee`)

| Command | Result |
|---|---|
| `npm run lint` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run build` | exit 0 |
| `npm test` | shared 29 passed; server 158 passed (includes the isolation suite and recovery-config tests) |
| `npm run verify:recovery` (explicit `RECOVERY_BASE_URL`) | `RECOVERY CHECK PASSED`: 25 tables match, 15 migrations, repeatable restore |
| `npm run test:e2e` | 94 passed on Chromium. The sandbox used a Chromium 1243 build linked to the expected 1255 path, so this is not official-version evidence. |

### GitHub Actions (CI on PR #18)

- Attempt 1 on `2b96aee`: failed in `e2e/live-connection.spec.ts` (`beforeAll` admin sign-in did not leave `/signin` within 20 s). Cause not diagnosed.
- Attempt 2 (`gh run rerun --failed`): passed.
- The sign-in path is unchanged by this PR. Treat the attempt 1 failure as an open flake.

### Live preview headers

Preview: `campus-bus-yjtp-33em2p46w-nitishsolves-projects.vercel.app`, deployment `dpl_4CdNdNhGAFUSXMe4DD8e2BEs5Vj1`, READY, built from `2b96aee`. Read through a temporary share link created with approval; the link expires 8 December 2026 at 10:42 UTC.

The response headers match the policy in `client/vercel.json`. The HTML also carries a meta CSP injected by `client/vite.config.ts`. That tag already exists on `main`. Its `connect-src` contains the Render host only when `VITE_SOCKET_URL` is set at build time. The production build sets it (CI checks `wss://campus-bus-klef.onrender.com` in `client/dist/index.html`). The preview build does not, so live sockets will not work on the preview.

### Not verified

- Firefox and WebKit: not run. The current CI workflow runs Chromium only.
- Browser-level CSP console check on a live response: the sandbox cannot reach `*.vercel.app`, so no in-browser violation check was run against the deployed page.
- Live map and socket behaviour on the preview: `VITE_SOCKET_URL` is not set for the preview build.
- Production: not yet deployed at the time of writing. See the release record below.

## Final remediation candidate

Commits from `86be18b` (remote base) through `c2b0e83`, plus the chat-lifecycle test commit. Local PostgreSQL 16. Commands run from the repository root.

| Gate | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | PASS |
| Typecheck | `npm run typecheck` | PASS |
| Production build | `npm run build` | PASS |
| Shared tests | `npm run test -w @campusbus/shared` | 33 passed |
| Server tests | `TEST_DATABASE_URL=... cd server && npx vitest run` | 218 passed, 21 files |
| Dependency audit (all) | `npm audit` | 0 findings |
| Dependency audit (production) | `npm audit --omit=dev` | 0 findings |

New test files in this stage: `revocation-events` (4), `driver-revocation` (2), `proxyForwarding` (5), `rateLimitSharedNetwork` (3), `loginLoad` (8), `loginLimitConfig` (8), `directAccess` (8), `listenerConnection` (5), `productionConfig` (6), `securityHeaders` (1), `chatLifecycle` (5).

Browser tests (Playwright, Chromium, Firefox, WebKit) were not run. The sandbox cannot download browsers. CI logs for the Firefox failure are not reachable from here.

Results from earlier stages are in the sections above and are not repeated here.

## Post-release acceptance (production revision 4af9e75)

Release: PR #18 merged to `main` as `4af9e75bc0495c08ebe8a8d6654da94f2ccd0934`. Main CI: https://github.com/nitishdotdev/campus-bus/actions/runs/48245988246 (success). Production release workflow: https://github.com/nitishdotdev/campus-bus/actions/runs/48247969168 (success). Both frontend and backend serve this revision.

Each result is tagged with who ran it. Nothing here is marked verified unless it was run.

| Check | Result | Verified by |
| --- | --- | --- |
| Automated CI, all browsers | 567/567 test executions (Chromium 97, Firefox 97, WebKit 97, repeated stability 15, shared 33, server 228, recovery drill, audits) | Operator report; CI conclusion checked on GitHub |
| Production smoke | 57/57 (general 15, admin 12, student 18, driver 12) | Operator report |
| `GET /api/ready` | 200, `{"status":"ready"}` | Operator report, from a laptop |
| `GET /api/config` | 503, `BACKEND_UNAVAILABLE` | Operator report, from a laptop |
| Security headers on the backend | HSTS `max-age=63072000; includeSubDomains`, CSP present, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` present | Operator report, from a laptop |
| Migration 015 | Applied; `college_id` nullable by design (see `docs/MIGRATION_015.md`) | Code and migration file on `main` |
| Neon session-revocation listener | Connected | Operator report |

### How to read the `/api/config` result

In `server/src/app.ts`, the `/api` proxy boundary runs before session checks. In `NODE_ENV=production`, every `/api` request without a valid `x-campusbus-proxy-key` is refused with `503 BACKEND_UNAVAILABLE`, except `/api/health` and `/api/ready`, which stay open for platform probes. A request with a wrong key gets the same response. `/api/config` is not exempt. So the recorded `503` for `/api/config` is the expected response to a direct, keyless request. It is a local-middleware contract, and it shows that the request was refused at the boundary. It does not by itself prove that the operator's request carried no key, because the request headers were not captured.

Resolved discrepancy: the earlier note expected `401` for a protected route requested directly without the proxy key. The implemented contract is `503 BACKEND_UNAVAILABLE`, because the proxy boundary runs before session checks in production (fail closed). The earlier paragraph in this section said a request with no proxy header was not refused. That was true before fix R-10 (`c2b0e83`) and is no longer true. `server/test/directAccess.test.ts` asserts the current contract: a direct request with no key is refused with 503, a wrong key gets the same response as a missing key, the correct key reaches the route (200), and `/api/health` and `/api/ready` stay open for platform probes.

Verification scope: the `directAccess` result is local middleware verification (local PostgreSQL 16, in-process app). The `/api/config` row in the production table is a single operator observation. Production verification of the correct-key path, through the Vercel proxy, is a separate check that is listed under "Still not verified".

### Still not verified

- Physical-device GPS on a real road, in a real bus. The procedure is `docs/GPS_REAL_DEVICE_TEST.md`, status NOT EXECUTED. Simulated and authenticated-socket tests do not establish it.
- Live dashboard synchronization in production, with a real driver, student and administrator on the same college.
- Stop progression on a real route. A Chromium browser test passes locally (see below) but has not run in CI, Firefox or WebKit. The stops are seeded placeholders, so this does not verify real stop positions.
- Network recovery on a real device. The simulated connection-drop tests exist and pass in CI; a real signal loss is not verified.
- Browser CSP console behaviour on the live page. Not checked, and not needed unless a required request is blocked.
- The rollback deployment and the Neon snapshot are retained until final acceptance.

### Known limitations carried forward

- API rate limits are per client address. Students behind one campus NAT share one address and one budget (600 requests per minute on `/api`). Measure this on the real campus before relying on it.
- A telemetry sample rejected by the server (for example `FUTURE_TIMESTAMP` from a device clock running fast) is not yet confirmed to be shown to the driver. Check the driver app's handling on a device.

### Stop progression, Chromium (branch `release/post-release-acceptance`)

New test in `client/e2e/campusbus.spec.ts`: "driver passes stops in order; student and admin see the next stop advance". The simulated bus starts at Main Gate and holds inside the 50 m radius for 14 s (the e2e dwell is 2 s). It then drives to Hostel Block and holds again. The test asserts that the student row and the admin popup show Library (placeholder) as the next stop. The server's rules are unchanged: one stop per confirmed arrival, no backward movement, and the future-timestamp and geofence checks still apply.

Results, run locally by the agent on Chromium with one worker and a local PostgreSQL 16:

- The new test passed four times: once alone, once in the full file, and twice with `--repeat-each=2`.
- The full `campusbus.spec.ts` passed 9 of 9, including the existing trip test.
- Lint and typecheck produced no errors.
- Not run: CI, Firefox, WebKit, and any physical device.

A stale `shared/dist` build made the app fail to load locally, with `mergeBusState` missing from the export. Rebuilding `shared` fixed it. This is a local build artifact. CI builds `shared` before the browser tests.

### Map rendering and empty states (branch `feat/campusbus-map-workflow`)

Cause of the broken street map: `client/vercel.json` sends a document-wide `Referrer-Policy: no-referrer`. OpenStreetMap's tile usage policy needs a Referer, so tile requests were refused. The fix sets `referrerPolicy: 'strict-origin-when-cross-origin'` on the tile layer only (`client/src/lib/mapGeometry.ts`). The browser applies that to the tile `<img>` elements, so the document header and its other protections are unchanged.

Other changes in the same commit: a ResizeObserver re-measures both maps when their container is hidden, resized or relaid out; maps start from the first valid stop or accepted bus position instead of a fixed campus point; coordinates that are non-finite, out of range, or (0, 0) are never drawn; the fleet map draws each route in its own colour with a text legend; route layers are rebuilt only when stop content changes; both maps show an empty state when nothing valid exists. Route lines are labelled as schematic. The driver's no-assignment screens now have a "No bus assigned yet" heading.

New tests, `client/e2e/map-rendering.spec.ts` (3 tests). The referrer test adds the production `no-referrer` header to app documents, because the dev server does not send it, and then checks the Referer each tile request carries. Verified: it fails without the fix (Referer `undefined`) and passes with it (`http://127.0.0.1:5173/`).

Results, run locally in this session on Chromium 1243, with PostgreSQL 16 and the client's Playwright 1.64.1 configuration:

- Lint, typecheck and production build: pass.
- `npm test`: shared 33/33, server 228/228 (same counts as the baseline before these changes).
- Full Chromium browser suite: 101 passed, 0 failed.
- Not run locally: Firefox and WebKit (CI runs them), and any physical device.

Finding during the work: starting the student map at a world-level zoom made the driver-trip test fail, because the bus marker never moved on the student's map. Starting from the first valid point, or from a campus-centred point, passed. The fix starts from real data, so no coordinate is invented.

Still not verified:

- A real OpenStreetMap tile response with the new Referer in production. The local sandbox's egress policy returns 403 for `tile.openstreetmap.org`, so no real tile request could be made from here. The deterministic tests answer tiles locally.
- The ResizeObserver path is not directly asserted by a test. It is covered by code review only.
- Driver assignment notifications are real-time only. The assignment row persists, but no separate persistent notification record exists yet.
- The student "Select a bus to start tracking" state is not implemented. The student panel auto-selects a bus, so the no-selection state never occurs. Changing this is a product decision.

## CI failure remediation (branch `feat/campusbus-map-workflow`, head `55d023c`)

CI was red on `b3e9d2f` in run `48362870515`: `browsers (firefox)` and `browsers (webkit)` failed while
`verify` passed. The GitHub API refuses job logs to this session (403, "Must have admin rights"), so the
failure was reproduced locally instead of read from the log.

Local reproduction: Playwright 1.64.1 Firefox and WebKit, the Ubuntu 24.04 libraries they need extracted
into a private library directory, and PostgreSQL 16 from `@embedded-postgres/linux-x64`. The first full
Firefox run gave 97 passed, 3 failed and 4 did not run, and named the two defects below.

| Gate (this sandbox, head `55d023c`) | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | exit 0 |
| Typecheck (shared, server, client, e2e) | `npm run typecheck` | exit 0 |
| Production build | `npm run build` | exit 0 |
| Shared unit and property tests | `npm test` (shared) | 47 / 47 passed, 6 files |
| Server unit and integration tests | `npm test` (server) | 260 / 260 passed, 25 files |
| Student availability | `server/test/student-availability.test.ts` | 10 / 10 passed |
| Tenant isolation | `server/test/tenant-isolation.test.ts` | 30 / 30 passed |
| Firefox browser suite | `npx playwright test --project=firefox` | 104 / 104 passed, 22.3 min, exit 0 |
| Chrome-family browser suite | `npx playwright test --project=chromium` | **Not usable here.** The browser process crashes with a protocol error in this sandbox. |
| WebKit browser suite | `npx playwright test --project=webkit` | **Not usable here.** The bundle does not start with the extracted libraries. |
| Production dependency audit | `npm run audit` | 0 vulnerabilities |
| Full dependency audit | `npm audit` | 0 vulnerabilities |
| Backup and restore drill | `npm run verify:recovery` | **Not run.** The embedded PostgreSQL package has no `pg_dump` or `pg_restore`. |

Defects, found by the reproduction and fixed:

| # | Defect | Evidence | Fix |
| --- | --- | --- | --- |
| F-1 | The marker identity spec timed out after 180 s. Its first selection opened a popup over the second marker, and pointer clicks on the covered marker retried until the timeout. | Firefox log, `e2e/marker-identity.spec.ts`: "leaflet-popup-content-wrapper … intercepts pointer events", "Test timeout of 180000ms exceeded" | Spec ends both simulated trips so the markers hold still, selects the second bus from the fleet table, closes a popup before the next selection, and uses bounded waits |
| F-2 | A timed-out spec left driver2's trip running, so the next spec failed on a disabled start button and four tests did not run. | Firefox log: `operations` "GPS signal unavailable" resolved to `<button disabled>`, 4 did not run | Cleanup ends trips through the driver API in `finally`, so it runs even after a timeout |
| F-3 | The landing page overflowed a 390 px viewport when fonts could not load: 412 px. | Firefox log: `Expected: <= 390, Received: 412`; hero `h1` measured 408 px with the fallback font | `client/src/styles/landing.css` caps the hero heading and its lines to the column at phone widths |
| F-4 | A student's route view and route socket snapshot listed a bus whose `bus_live.route_id` was stale or seeded, without a current assignment. | Code review; the fleet list already excluded such buses | One availability predicate now serves the fleet list, `GET /api/routes/:id/live` and `route:subscribe`; regression tests added |

GitHub Actions on `55d023c` (run `48375031697`): `browsers (firefox)` passed and `browsers (webkit)`
passed. `verify` failed at "Browser end-to-end and accessibility tests (Chromium)". The failing test name
is not available to this session, because the job log requires an authenticated request. It is the only
open gate on this head.

### Two runs on the same code (`55d023c` and `f323b9b`, which differs only in documentation)

| Job | Run `48375031697` (`55d023c`) | Run `48382061060` (`f323b9b`) |
| --- | --- | --- |
| `verify` (lint, typecheck, build, server and shared tests, recovery drill, audits, Chromium suite, three sign-in runs) | failed at the Chromium browser step | **passed** |
| `browsers (firefox)` | **passed** | **passed** |
| `browsers (webkit)` | **passed** | failed at the WebKit browser step |

A third run (`48386893503`, `f0f70a4`) repeated the pattern: `verify` and Firefox passed, WebKit failed. Each
browser job has failed while the code under test did not change, and every job has also passed on
unchanged code. That pattern is flakiness in the browser suites, not a defect that a code change can target.
The failing test names are still unknown, because the job logs need an authenticated request and this
session has no GitHub token. Until a log names the test, guessing at a change would risk weakening a
spec that is not the cause.

WebKit also cannot run in this sandbox independently of CI: its WPE headless browser aborts with
"Could not create EGL display: no supported platform available" after the system libraries are supplied.
Chromium's full build does start, but its local results are not comparable with CI, because this sandbox
has no system font set and the screenshot and layout checks differ.

## Merge of `feat/campusbus-map-workflow` into `main`

The pull-request head `51c8d14` passed every CI job in run `48390766164` (verify, Firefox and WebKit).
The branch was merged into `main` as `46e2397` and pushed.

| Item | Result |
| --- | --- |
| PR head CI (all jobs) | **Passed**, run `48390766164` |
| Merge commit on `main` | `46e2397` |
| CI on `main` for `46e2397` | Run `48393952521`: `verify` passed, `browsers (firefox)` passed, `browsers (webkit)` **failed** |
| Production release triggered | **No.** The release job requires a successful CI run on `main` |
| Production revision observed | `4af9e75b`, unchanged from before the merge (`ccampusbus.vercel.app`) |

The WebKit job has now failed in three of five runs and passed in two, always on unchanged application
code. Its job log needs an authenticated request, so the failing test name is still unknown. The
Playwright report that CI uploads on failure cannot be downloaded without the same credentials. This
sandbox cannot run the WebKit build: the WPE headless browser aborts with
"Could not create EGL display: no supported platform available", with and without a software EGL and an
X server attempt.

Open items for the owner or a session with GitHub credentials:

1. Read the WebKit failure in run `48393952521`, job `148625090140`, with `gh run view --log-failed`.
2. Fix or, if the log shows an environment crash, rerun that job.
3. After a green CI run on `main`, the production workflow deploys automatically when the repository
   variable `CAMPUSBUS_DEPLOY_ENABLED` is `true`.

### Second CI run on `main` (`d850777`) and what the timing shows

Run `48396938542`: `verify` passed (513 s), `browsers (firefox)` passed (601 s), `browsers (webkit)`
failed (534 s). The only WebKit run that passed on this code took 573 s for the same step, so the
failure happens in the last few percent of the suite, not early. Playwright runs one worker in file
order, so that places it in the last specs: `zz-driver-notifications`, `zz-driver-release` or
`zz-integrated-workflow` (the integrated three-role workflow, which clicks a map marker and reads its
popup).

The exact test is still unknown. The failure artifact `playwright-report-webkit` (6.7 MB) exists but
its download returns `401 Requires authentication`, and the job log returns `403 Must have admin rights
to Repository`. A session with repository credentials can read either one.

## Release candidate: `fix/campusbus-final-release` (PR #20)

This section separates three kinds of evidence. **Run** means executed here or in GitHub CI and read from the job
log. **Reviewed** means checked by reading the code and existing tests, not by running them. **Owner-assisted**
means a check that needs a person, a physical device or an external service, and was not run.

### Run

| Check | Where | Result |
|---|---|---|
| ESLint on changed files | local (Node 22) | Pass |
| `npm run typecheck -w @campusbus/client` | local | Pass |
| `npm run typecheck:e2e -w @campusbus/client` | local | Pass |
| Admin bus-marker press regression (`marker-focus-scroll`) | GitHub CI, WebKit, run `48474271535` | 3 of 3 passed |
| Shared live-map press regression (`live-map-press`, student and driver) | GitHub CI, WebKit, run `48474271535` | Failed 3 of 3: the marker never appeared because the setup ended the trip |
| Same two specs after the setup fix (`6193c6c`) | GitHub CI, WebKit, run `48475022352` | 3 of 3 passed (live-map 2 tests + admin regression) |

Earlier evidence for the admin marker defect is unchanged: red run `48463371233` (3 of 3), green run `48468474073`
(regression 5 of 5, full WebKit suite 2 of 2 at 105 of 105 each). Full CI on PR #20 for the previous head `885b22a`:
run `48471254215`, with verify, Chromium, Firefox and WebKit all passing.

Not run here: Playwright browsers cannot be downloaded in this sandbox, and there is no PostgreSQL, so the
server integration suite and the recovery drill ran only in CI. The full matrix for the final head is the PR's
latest `CI` run, linked from the PR description.

### Reviewed (code reading and existing test names)

- **Assignment enforcement.** Starting a trip locks the assignment row and requires an active assignment, an active
  bus and an active route (`server/src/services/trips.ts`). Telemetry requires the trip to belong to the caller and to
  be active. Revocation (`PATCH /assignments/:id`), disabling a bus or route, and disabling a driver all end the
  assignment, end any active trip and clear `bus_live` through `clearLiveAssignments`, so later samples get
  `TRIP_NOT_ACTIVE`. Existing tests: `prevents conflicting active assignments`, `disabling a driver publishes the
  release of a bus that has no active trip`, `a snapshot taken before an assignment ends cannot overwrite the newer state`.
- **Driver snapshot after disablement.** The driver route snapshot requires a current active assignment, so a
  disabled bus or route drops out of it. No change needed.
- **Student HTTP and WebSocket visibility.** Both use the one availability rule in `services/live.ts`
  (`studentRouteSnapshot`), and the socket checks route status for students. Existing tests: `students stop seeing a
  disabled bus in the fleet`, `students do not see an enabled bus that has no route assignment`.
- **Cross-college isolation.** Database access goes through `collegeDb`, and socket rooms include the college id.
  Existing tests: `college boundaries` describe block, and `isolates driver snapshots and socket updates for buses on
  the same route`.
- **Socket authorization.** Origin check, single-use ticket, admin-only fleet subscription, driver rooms keyed to the
  driver, chat membership check. Existing tests: `rejects unauthenticated sockets and restricts fleet to admins`,
  `rejects malformed, expired and revoked tickets`.
- **GPS authorization.** Only the trip's own driver can post samples, and simulated and production sources cannot
  be mixed (`SOURCE_MISMATCH`).
- **Migrations.** Migrations are plain SQL applied in filename order, and CI runs them against PostgreSQL through
  `npm test` and `verify:recovery`. No new migration was added on this branch.
- **Proxy documentation.** `docs/DEPLOYMENT.md`, `docs/ARCHITECTURE.md`, `docs/TRUST_ARCHITECTURE.md`,
  `docs/SECURITY_AUDIT.md` and `docs/RELEASE_CHECKLIST.md` all describe the same topology: same-origin HTTP through the
  Vercel proxy with `API_PROXY_SECRET`, and direct Render sockets with one-use tickets. No conflict was found.
- **Error states.** Each listed state has a visible message or recovery action in code: admin live-update failure,
  stale and missing fixes ("No accepted fix yet"), tile failure and offline notices in `LiveMap`; driver no assignment,
  GPS permission denied, GPS unavailable, weak accuracy, server rejection (422), network retry and offline, assignment
  ended and trip ended notices; student no selected bus, no buses available, invalidated selection, paused live
  updates, unavailable location, ETA shown as "Unavailable" rather than estimated. Not exercised at runtime.

No defect was found in the security review that needed a code change.

### Owner-assisted (not run)

- Physical-device GPS on a phone: permission prompts, real accuracy, and the trip path. See the physical-device checklist above.
- Real street tiles from the external map provider in production. The sandbox cannot reach it.
- Production acceptance of the final commit after merge, using the Render and Vercel smoke steps in `docs/RELEASE_CHECKLIST.md`.

### Limitations that remain

- Live-map press regression has no red control on pre-fix code, so its ability to fail on the old code is inferred from
  the admin defect it mirrors, not shown.
- Error-state coverage is by code reading. No runtime test drives each listed state.
- Map drags that start directly on a bus marker no longer pan the map. This is accepted.

## UI refinement pass: administrator mobile drawer (feat/production-ui-ux-refinement)

Scope of this pass: the administrator mobile drawer, map layering and drawer focus. The rest of the production UI
refinement brief (responsive shell for all roles, route builder, assignment workflow, fleet and driver and student
redesigns) is not done in this pass.

Defect reproduced in Chrome 158 at 390×800 and 360×640 before the change: Leaflet tiles, zoom controls, route lines,
bus markers and attribution painted above the open drawer (`elementFromPoint` returned a bus marker inside the drawer's
area). The administrator portrait overlapped the first three navigation labels, and the drawer covered the header.

Changes: `.leaflet-container` isolated with `isolation: isolate`; drawer moved below the header with `dvh` height;
portrait kept in normal flow; scrim starts below the header; focus moves into the drawer on open, returns to the menu
button on close and is trapped while open; body scroll locked while open.

Results (chromium, local PostgreSQL 16, Google Chrome 158):
- `npm run lint`: exit 0.
- `npm run typecheck` (includes e2e typecheck): exit 0.
- `npm run build`: exit 0.
- `npm run audit` (production dependencies): 0 vulnerabilities.
- `npm test`: shared 47 passed; server 260 passed.
- `npm run test:e2e -- --project=chromium`: 107 existing tests passed before the drawer change and 107 passed after
  it. The new `admin-mobile-drawer.spec.ts` (2 viewports) fails on the original code and passes with the change.

Not run in this pass: Firefox and WebKit projects, the full e2e matrix at 320/430/540/912/1024/1440/1920 px, the
`verify:recovery` drill, the full `npm audit` (dev tree), and physical-device or external map-tile checks (tiles are
blocked in this environment).

## Checkpoint 2: student Available Buses toolbar and actions, responsive matrix

Changes: the Available Buses filter panel uses one grid so fields align at every width. The "Saved routes only" checkbox
is a labelled 44px control instead of an unlabelled box. Card action buttons keep their full label and take a row on
narrow cards instead of wrapping onto three lines.

Verification (chromium, local PostgreSQL 16, Chrome 158):
- `npm run lint`, `npm run typecheck`, `npm run build`: exit 0.
- Chromium e2e full suite: 107 passed (before the new spec was added), including the drawer regression spec.
- New `client/e2e/responsive-matrix.spec.ts`: 9 widths (320 to 1920) x 18 student, 6 driver and 12 administrator
  routes. No page-level horizontal overflow and no unclipped off-viewport element on any route at any width: 3 passed.
- Before-and-after screenshots at 360 and 1440 px were inspected by eye for this screen.

Findings not fixed in this checkpoint (recorded so they are not lost):
- Driver Trips does not show the assigned bus, route, next stop or GPS status at the top of the screen, which the brief
  asks for first. Planned departures use full-width rows on desktop.
- Student cards show each detail as a stacked label and value on phones, which makes the page long. Not changed yet.
- Accessibility scans, Firefox and WebKit projects, visual regression baselines, cross-college authorization tests,
  the three-role integrated workflow and the backup and restore drill are not run for this checkpoint.

## Production and PR #21 endpoint probe (2026-12-10, GitHub Actions)

Run from the `endpoint-probe` workflow because the build sandbox cannot reach these hosts. Status codes and non-secret headers only.

| Origin | Path | Result |
|---|---|---|
| `ccampusbus.vercel.app` (production) | `/api/health`, `/api/ready`, `/api/config` | 200 |
| `ccampusbus.vercel.app` (production) | `/api/auth/me` (no session) | 401 `UNAUTHENTICATED` |
| `campus-bus-klef.onrender.com` (production) | `/api/health`, `/api/ready` | 200, `x-campusbus-revision: 49992b6046c4d9615f38b3d5204ca9a013251e74` |
| `campus-bus-klef.onrender.com` (production) | `/api/config`, `/api/auth/me` (direct, no proxy key) | 503 `BACKEND_UNAVAILABLE`, as the proxy-key guard requires |
| `campus-bus-pr21-staging.onrender.com` | `/api/health`, `/api/ready` | 200, `x-campusbus-revision: 67565ac7b0a4d560e73e093e3ae6f048128b787b` |
| `campus-bus-pr21-staging.onrender.com` | `/api/config`, `/api/auth/me` (direct, no proxy key) | 503 `BACKEND_UNAVAILABLE`, as the guard requires |
| Feature-branch Preview | any path | 302 to Vercel deployment protection, so the probe cannot reach it |

Finding: production Vercel-to-Render proxying works at the time of the probe. The PR #21 staging backend and the feature-branch Preview used different `API_PROXY_SECRET` values, which is a likely source of the Preview `503 BACKEND_UNAVAILABLE`. Both were rotated to one new value on 2026-12-10. The Vercel Preview rebuild after rotation was not confirmed from this environment; verify it in a browser before treating the Preview as fixed.

## Super Admin, draft PR #28

The starting checkpoint was `27b87ac290a777f4c6410be2c99ab9244ac7e3a5`. Its Actions run recorded successful lint, typecheck, build, integration and restore steps before it was superseded. [Checkpoint Actions run](https://github.com/nitishdotdev/campus-bus/actions/runs/48765004332)

Local PostgreSQL 16 passed the account-link and fleet regression suite. The full suite at the account/operations increment passed 47 shared, 384 server and 5 release helper tests. The Chromium Accounts and Fleet tests passed, including the 320 px viewport and WCAG axe scan. Fresh, staged-data, and repeated backup/restore checks passed locally. Production and full dependency audits both reported zero vulnerabilities. Firefox and WebKit verification uses GitHub Actions because the local Firefox profile initialization and WebKit system dependencies blocked those launches.

The final local shared, PostgreSQL server and release-helper totals were 47, 388 and 5. Server cases exercised password link expiry and concurrent use, cross-college access, socket authorization and revocation, audit correlation, and realtime notification delivery across the four roles.

The full Chromium suite passed 126 tests on a stable checkout. GitHub Actions passed 126 tests in Firefox and 126 in WebKit and completed its Chromium browser step at `8c0f6bc`. The later audit-correlation increment passed the two focused Chromium tests, all eight platform fleet viewport checks in that suite, lint, typecheck, build, the Vercel source-map and release metadata checks, and both dependency audits. [Cross-browser Actions run](https://github.com/nitishdotdev/campus-bus/actions/runs/48770059371)

## Independent Super Admin release audit

The exact requested baseline passed the full GitHub verify job and 126 browser tests in each of Chromium, Firefox and WebKit. An independent Chromium workflow exercised real HTTP, WebSockets and PostgreSQL 16, with a stub only for mail transport and synthetic campus records. All 12 platform sections were inspected at eight viewport widths and scanned at 390 px. [Baseline Actions](https://github.com/nitishdotdev/campus-bus/actions/runs/48772846676) · [Audit and screenshot index](docs/SUPER_ADMIN_RELEASE_AUDIT.md)

The follow-up local suite passed 47 shared, 392 server, and 5 release-helper tests. The isolated backup and restore drill passed. Production and full dependency audits reported zero vulnerabilities. The PR checks track CI for the published follow-up head.

## Four-dashboard tracking checkpoint

Base `1357d0a`. All tests used synthetic local accounts, loopback PostgreSQL and browser geolocation fixtures. No migration. Revert the feature commits and rebuild client and server together to roll back.

- Local lint, typecheck (including E2E) and production build passed. `npm test` passed 48 shared, 468 server and 24 Node checks.
- Local recovery matched all 33 tables twice. Production and full npm audits reported zero vulnerabilities.
- Chromium exercised real MFA-backed test college creation, admin setup, GPS, socket interruption, stop advancement, trip termination, suspension, reactivation and audit history. Local Firefox could not open its profile and WebKit lacked native libraries. Hosted CI is required.
- Estimates follow ordered stop chords using recent accepted speeds or displacement, with 20 seconds per intermediate stop. Uncertainty is heuristic. No road geometry, measured historical error or external traffic data is implied. Receding, stationary and stale traces suppress estimates. Missed stops require confirmation and are never skipped automatically.
- Field GPS, background OS behavior, budget handset performance, external delivery and production were not tested. No public or authentication screen changes.

## PR 92 Docker runtime revision

Local Docker, Node 22.23.5 and disposable PostgreSQL 16. The synthetic isolation canary blocked sibling and supervisor environment, memory, file descriptor and signal access and checked immutable code. The two-college production entrypoint fixture passed through migration 045, all four role logins, MFA, tenant denial, WebSocket delivery and revocation. The single-college 25-socket, 300-read workload reached 343.32 MiB aggregate RSS and 365.27 MiB summed high-water. A separate two-college interleaving experiment reached 341.05 MiB aggregate RSS. Its cumulative historical high-water sum exceeded 400 MiB because it includes exited workers. One college process can be resident at a time. Alternating colleges pay process startup latency.

Local suite during implementation passed 59 shared, 653 backend, 42 script and 51 client tests. The final queue change passed 32 targeted tests. Build, typecheck, lint, both audits and the 45-table local recovery drill passed. Hosted and physical-device checks remain separate.

The original local Chromium run passed 246 tests and lost one trace during concurrent cleanup. The unchanged test passed separately. PR 92 CI passed all three browsers. Render rejected cross-UID signaling during the initial rollout. With CAP_KILL removed in a local Docker container, the revised worker startup and pipe shutdown passed the isolation probe and full two-college workflow fixture including all four roles and WebSockets.

Render port handoff — A connected idle probe prevented net.Server.close from returning in a local reproduction. Closing probes on accept passed the regression test and all 28 targeted isolation and queue checks. The Docker two-college workflow passed with CAP_KILL removed. Render readiness still requires hosted confirmation.

Release checks — The hosted gateway returned 401 for unrecognized API roots. The Git-based production build omitted its revision tag. Six focused gateway tests passed including JSON 404 without session lookup. ESLint and API and client builds passed. A production build with only the Git SHA emitted the correct campusbus-revision meta tag. A hosted anonymous Socket.IO connection through the Cloud HTTPS proxy received UNAUTHENTICATED.

## Phase 2 dashboard and live view

See [Phase 2 evidence](docs/phase2-live.md) for 166 server checks, 62 shared checks, ten passing browser scenarios, five Firefox launch failures, the slower dashboard measurements and the snapshot benchmark. The browser tests preceded the shared rebuild.

## December 27 Phase 2 final checks

On f00c0f1 the rebuilt dashboard, map and mobile navigation suites passed 36/36 across Chromium, Firefox and WebKit. The isolated ETA and production memory benchmark passed its 400 MiB gate. The earlier Firefox failure occurred before the first application page. See [dashboard, live view and memory evidence](docs/phase2-live.md) for both the concurrent and quiet timing results.
