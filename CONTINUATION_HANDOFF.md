# CampusBus — Continuation handoff

**Remote base:** `86be18b` (PR #18, branch `remediation/multi-college-security-hardening`)
**Latest local commit:** `599cb1e` (not yet pushed)
**Patch:** `0001-Publish-live-state-after-admin-changes-and-hide-disa.patch`, apply with `git am` on `86be18b`.

## Implemented (progress check #16, admin dashboard slice)

- Assignment create and end, bus status changes, and route disable or rename now publish the affected bus state to live rooms. Previously admin fleet and route views kept showing a released driver or a disabled route until reload.
- `fleet:subscribe` and driver `route:subscribe` now join the room before reading the snapshot. This closes a window where an update during the snapshot read was lost.
- Disabled buses are excluded from the student fleet and from student route snapshots.

## Files changed

- server/src/routes/admin.ts (publish helper; assignment, bus and route handlers)
- server/src/realtime/hub.ts (join-before-snapshot; route snapshot filter)
- server/src/services/live.ts (`routeSnapshot` option; student fleet filter)
- server/src/routes/public.ts (student route live filter)
- server/test/integration.test.ts (new describe: "live state follows administrative changes")

## Test evidence (local, PostgreSQL 16)

- Lint: pass. Typecheck: pass.
- Server suite: 161/161 (was 159/159 before the two new tests).
- New tests fail on the pre-fix code (`expected undefined to be 'Driver 9'`, `expected true to be false`) and pass after the fix.

## Remaining tasks

- Driver dashboard audit (#16). Not started.
- Student dashboard audit (#16). Not started.
- Client handling of `busStatus: 'disabled'` in live views is unverified. Confirm disabled buses leave the map.
- Security audit (#17). Not started.
- Firefox CI failure: unresolved, logs not accessible from this environment.
- Browser verification (#14) and production release (#18): not started.

## Resuming

1. `git am` the patch, or push `599cb1e` if write access is available.
2. Start PostgreSQL 16 and set `TEST_DATABASE_URL`.
3. `npm ci`, then `npm run lint && npm run typecheck && (cd server && npx vitest run)`.

## Update: admin reconciliation (commit ba767fd)

- Every admin mutation that changes a bus's live state now bumps `bus_live.version`:
  assignment end, bus edit, route disable or change, and driver disable (including buses
  whose assignment ended without an active trip). The client accepts an update only when its
  version is not older than the version it holds, so an older snapshot cannot overwrite newer state.
- Driver disable publishes the release of buses whose assignment ended, even without an active trip.
- Student route views (`hideDisabled` scope) remove buses an administrator has disabled.
- Verified: integration 94/94 before the last commit, server 163/163 after it.
  Both new tests fail on the previous commit (`expected 1 to be greater than 1`,
  `expected undefined to be defined`) and pass on this one.
- Lint, typecheck and `npm run build` pass. Shared tests 29/29.
- Client Playwright tests not run: the sandbox cannot download browsers.

## Known gaps (not verified)

- Driver dashboard: telemetry requires an active assignment on every request (`NO_ASSIGNMENT`).
  Its socket is not removed from the driver route room when an assignment is revoked, so the
  revoked driver receives one final release event and nothing after it. Not yet covered by a test.
- Student dashboard: rendering, ETA and freshness display, and the disabled-route case
  (students cannot subscribe to inactive routes, but live events for a route already joined are not checked).
- Route rename does not change `routeCode`, so rename propagation only matters for the name field.
- Cross-dashboard browser verification and security audit (#17) are not started.

## Update: driver revocation, student ETA and merge (commit fdec66e)

Commits since 86be18b, in order: 599cb1e, 054bd77, ba767fd, fe26a30, fdf5190, fdec66e.

- Driver revocation: releasing an assignment emits `assignment:released` to the driver's sockets and removes their socket
  from the driver route room. A new assignment emits `assignment:assigned` to the new driver. The driver dashboard refetches
  on either event, which clears the trip and stops the GPS watcher.
  Verified: `driver-revocation.test.ts` (two colleges), 2/2 pass; the release-notice assertion fails on fe26a30.
  Limitation: the leaked-update assertion passes on both old and new code. No current publish path reaches a released
  driver's socket, so that check is a guard, not a demonstrated vulnerability.
- Student ETA: `etaLabel` shows an ETA only for LIVE or DEGRADED positions, on the dashboard, available buses and route views.
- Live merge: `mergeBusState` in shared, 33/33 shared tests. Disabled buses are kept in state and filtered on read, so a late
  active event cannot resurrect them.
- Dev seed script bumps bus versions on route changes.

## Still open

- Security audit (#17): not complete. Checked so far: production dependency audit (0 high), SQL interpolation scan (none),
  hardcoded secret scan (none). Not checked: trusted proxy, rate limits under load, CSP/HSTS on live responses, backup restore.
- Socket session revalidation runs every 30 s, so a revoked session can stay connected up to 30 s.
- Trip chat membership is checked only at subscribe time. A student removed from a trip keeps receiving chat events until they reconnect.
- Client rendering, map marker removal and route list refresh after route disable: not verified in a browser.
- Browser suites (Chromium, Firefox, WebKit) and the three live-connection runs: blocked in this sandbox.

## Update: session revocation, proxy and rate limits, production rules (commit 04b83f8)

Commits since 86be18b: 599cb1e, 054bd77, ba767fd, fe26a30, fdf5190, fdec66e, 687aef8, 102e258, 78955a6, 04b83f8.
Patches 0001-0011 in outputs cover 86be18b..HEAD, one per commit, in order.

Verified (server 184/184, shared 33/33, lint, typecheck, production build pass):

- Session revocation: revocations announce themselves via pg_notify in the same transaction; the realtime hub
  LISTENs and closes matching sockets at once. Regression: revocation-events.test.ts (fails on 687aef8, passes on 102e258).
  The periodic sweep remains a fallback.
- Chat authorization: membership is granted for eligible live trips and never deleted, so there is no
  "removed from trip" operation. Chat access ends with the session or account, which the revocation fix now covers.
  Cross-college trip identifiers return the same response as a missing trip.
- Trusted proxy: forwards only allow-listed request headers; client address comes from x-vercel-forwarded-for;
  client-supplied address and proxy-key headers are not forwarded. Wire-level tests: proxyForwarding.test.ts (5).
- Rate limits: signed-in requests use a per-user budget; anonymous requests keep a per-address budget;
  a per-address backstop (5x) runs before the session lookup. Regression: rateLimitSharedNetwork.test.ts
  (fails on 687aef8: the quiet student gets 429 behind a busy student's address).
- Production configuration: API_PROXY_SECRET is now required; the existing production fixtures include it.
  Tests: productionConfig.test.ts (6).
- Security headers: backend responses carry CSP, nosniff, no-referrer, X-Frame-Options DENY, Permissions-Policy and HSTS
  (securityHeaders.test.ts). Frontend headers are in client/vercel.json (configuration, not deployed-response, verified).
- Backup and restore: `npm run verify:recovery` passes; it fails safely (exit 1) without RECOVERY_BASE_URL.
  Manual check on a restored copy of the local test database: indexes present, tenant views present and
  isolating (foreign college 0 users, own college 4), /api/ready 200, student login 200.
- Dependency audit (npm registry): 0 findings at critical, high, moderate and low, including dev dependencies.
  Limit: this checks known advisories only.
- Source scans: no SQL built from interpolated values; no `public.` references in app code except the readiness
  check; retention job is intentionally global and scopes chat retention per college.

## Decisions needed

- Login limit: 60 attempts per IP per 15 minutes is shared by everyone on a campus address. Per-account failure
  limits still apply. Raising the per-IP limit is a product decision, not made here.
- Direct backend access: /api accepts requests with no proxy key. Per-address limits still apply to them, but
  requiring the key would also need the socket and test paths reviewed.

## Still open

- Deployed response headers on Vercel and Render production or preview: not verified from this environment.
- Browser suites (Chromium, Firefox, WebKit), the three live-connection runs and CI logs: blocked in this sandbox.
- TEST_REPORT.md, CAMPUSBUS_AUDIT_FINDINGS.md and the compliance matrix: not updated in this session.
- Dashboard rendering in a browser (admin map, driver GPS flow, student ETA labels): not verified.
- Production smoke tests and merge of PR #18: not started.

## Final remediation candidate

**Remote base:** `86be18b` (unchanged on the remote branch when checked through the GitHub connector).
**Local head:** the commit that contains this section. Patches run `86be18b..HEAD`.
**Local gates at this head:** lint, typecheck, build pass. Server 218/218 (21 files). Shared 33/33. Dependency audit 0 findings.

Commits in order (after `86be18b`):

1. `599cb1e` admin live-state publish and student hide-disabled
2. `054bd77` handoff
3. `ba767fd` live-version reconciliation
4. `fe26a30` handoff
5. `fdf5190` driver release and assignment notices
6. `fdec66e` student ETA and shared merge
7. `687aef8` handoff
8. `102e258` session revocation via LISTEN/NOTIFY
9. `78955a6` per-user API budget and proxy tests
10. `04b83f8` required proxy secret, HSTS, listener release fix
11. `acd5804` handoff
12. `c2b0e83` sign-in limits, production trust boundary, dedicated listener connection
13. chat-lifecycle tests and release documents (see `git log -1`)

**Patch application:** `git am` the patches in numeric order on `86be18b`. The archive `CampusBus-final-remediation-patches.zip` contains them and `PATCH-MANIFEST.txt`.

**Read first:** `docs/RELEASE_CHECKLIST.md` (verdict and blockers), `docs/TRUST_ARCHITECTURE.md`, `CAMPUSBUS_AUDIT_FINDINGS.md`, `docs/DASHBOARD_MATRIX.md`, `TEST_REPORT.md` (final section).

**Verdict:** not ready to merge. Blockers are listed in `docs/RELEASE_CHECKLIST.md`.

## Current status (2026-12-09, after merging `feat/campusbus-map-workflow`)

The verdict above is historical. `feat/campusbus-map-workflow` is merged into `main` as `46e2397`
(PR #19). It brings the map rendering fixes, driver assignment notifications, student and fleet
synchronization, the student availability rule (fleet list, route view and route socket snapshot),
and the fixes for the Firefox and WebKit CI failures.

- Pull-request head `51c8d14`: every CI job passed (run `48390766164`).
- CI on `main` for `46e2397` and `d850777`: `verify` and Firefox passed, WebKit failed both times.
- The WebKit failure lands in the last few seconds of a suite that takes about 573 s when it passes,
  which points at the last spec, `zz-integrated-workflow`. The job log (`403`) and the uploaded
  Playwright report (`401`) both need repository credentials to read.
- Production is **not** redeployed. The release job needs a successful CI run on `main`, and the last
  observed production revision is `4af9e75b`.

Next action: read the WebKit log or report with repository credentials, fix that spec, then let the
release workflow run. See the last section of `TEST_REPORT.md` for the evidence.

## Checkpoint: WebKit marker diagnostic (branch `fix/campusbus-final-release`)

- Base: `main` at `8645fe40`, which is three commits past merge `46e23971`. Those commits change only
  `CONTINUATION_HANDOFF.md` and `TEST_REPORT.md`, so the failing code is identical to that merge.
- Failing job: WebKit job `148625090140` in main CI run `48393952521`. `zz-integrated-workflow.spec.ts`
  clicks the admin bus marker at step 9. The click returns without error, and `.fleet-popup` never appears.
- This checkpoint is diagnostic only. It adds `client/e2e/support/marker-diagnostics.ts`, a recorder that
  runs inside the test and attaches its record on failure. It wraps step 9 in the spec without changing
  any assertion. Product code is untouched. Nothing here is permanent logging.
- `.github/workflows/webkit-diagnostic.yml` runs the failing spec five times as separate Playwright processes,
  each with a database reset. It uploads per-run evidence. It is temporary and will be removed after the fix.
- Local verification: `eslint` on the changed files passes. `typecheck:e2e` passes. The Playwright WebKit
  browser and Postgres cannot run in this environment, so the reproduction runs in GitHub CI only.
- Not yet established: the root cause. The next step is reading the diagnostic artifact from the workflow run.
- Diagnostic commit `352013d5`, run `48446374950` (https://github.com/nitishdotdev/campus-bus/actions/runs/48446374950):
  the failing spec passed 5 of 5 as isolated processes, each with a database reset. The failure is not
  reproduced in isolation, so the trigger is state from the full WebKit suite. Next: two full-suite runs
  with the failure record printed to the job log.

## Resolution: WebKit marker press (branch `fix/campusbus-final-release`)

Root cause, from the instrumented full-suite WebKit runs (job logs, runs `48450897983`, `48456810392`, which
reproduced the failure in 3 of 6 passes):

- The admin bus marker sits in a Leaflet map container with `tabindex`. A press on the marker focused that container.
- The map extended below the viewport. Between mouse-down and mouse-up the page scrolled (0 to 256 px, 1116 px map
  bottom in an 860 px viewport), so the marker moved away from the pointer and the release landed on the map.
- The map's click handler then cleared the selection, so no popup opened.

Fix (`client/src/components/admin/FleetMap.tsx`): a native `mousedown` listener on each bus marker element, added
on the marker's `add` event. It calls `preventDefault()` (no focus change) and `stopPropagation()` (the map
container never sees the press). Two earlier attempts did not work and are recorded here so they are not repeated:
`preventDefault` on Leaflet's marker `mousedown` event, and `stopPropagation` on that event. Neither prevented the
focus, and the regression output showed scrollY 141 during the press with `div.fleet-map` active. The cause of
those failures was not established; the native listener does work.

Regression test: `client/e2e/marker-focus-scroll.spec.ts`. It sets the viewport from the measured marker position,
asserts the page is unscrolled and the map extends below the viewport, then presses and releases at the marker.
It asserts the scroll position during the press and after release, then the selection.

Verification (WebKit, GitHub CI, branch commit `1bfbeec`, run `48468474073`):

- Regression spec: 5 of 5 independent passes green. Before the fix it failed 3 of 3 (run `48463371233`).
- Full WebKit suite: 2 of 2 passes green, 105 of 105 each, including the regression spec.

Known scope notes:

- The native listener stops a drag that starts on a bus marker from panning the map. Accepted; to confirm in review.
- `LiveMap.tsx` (student, driver and admin route-preview maps) now uses the same protection through the shared
  helper `client/src/lib/markerPress.ts` (commit `a4c793f`). Regression: `client/e2e/live-map-press.spec.ts`.
  Its first version ended the trip in setup, which removed the marker because students and drivers see a bus
  position only while its trip is active. Fixed in `6193c6c`. Verified in focused run `48475022352` (3 of 3,
  WebKit). A red control for the live-map spec on pre-fix code was not run.
- Release requirements status is recorded in `TEST_REPORT.md`, section "Release candidate: fix/campusbus-final-release".
