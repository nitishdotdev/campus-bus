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
