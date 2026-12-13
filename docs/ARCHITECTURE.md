# Architecture decisions and known limitations

Short, dated records of the choices that shape the code, followed by the limitations that remain. Update this file when a decision changes. Do not delete old decisions; mark them superseded.

For transition guards and source ownership, see [State and ownership map](STATE_MACHINES.md).

## Trace a live bus from a fix to a dashboard

1. `client/src/lib/driverTelemetry.ts` collects device fixes. Only an accepted response counts as a new server delivery. Distinguish permission, GPS acquisition, request state and server receipt.
2. `server/src/services/trips.ts` validates the assignment, trip source and ordered samples under lock. `shared/src/stops.ts` advances the persisted cursor after dwell. Do not infer arrivals from ETA or skip a missed stop.
3. `server/src/services/live.ts` reads the current trip, ordered stops and nine newest samples. `arrivals.ts` owns live ETA. `shared/src/domain.ts` defines the additive BusLive forecast. The older single-speed estimateEta helper is not the live predictor.
4. `server/src/realtime/hub.ts` publishes authorized updates. Keep college queries scoped and platform tickets separate. `shared/src/liveView.ts` reconciles versioned snapshots and removals. `client/src/lib/currentForecast.ts` projects countdowns on the server clock and hides non-live or expired estimates. Never mutate the socket store from a timer.
5. From the repository root after building shared, run `npm test -w server -- test/arrivals.test.ts` for deterministic traces. For real PostgreSQL and sockets use `cd client && npx playwright test zzzz-four-role-operations --project=chromium --trace off` with local disposable campusbus_e2e only. The harness resets its database. Never use a production URL.

At dwell confirmation, the trip transaction inspects up to 32 preceding samples. Displacement beyond a maximum 10 m noise allowance plus up to 10 m of slow movement resets the dwell. A higher reported speed requires positions consistent with a standstill for the entire candidate window. In overlapping fences the bus must be clearly nearer the new marker or have previously cleared the last fence with its entire accuracy circle. Migration 030 stores this departure evidence on the locked trip, enabling a second visit to identical coordinates after a loop. A GPS outage spanning the entire excursion leaves a repeat visit unconfirmed.

The live predictor compares median reported speeds with several displacement windows over the latest 15 seconds, ending at the last stationary sample. It discounts upload delay, withholds unresolved conflicting speeds and increases uncertainty for sparse readings, positional error and intermediate stops. These margins are heuristics. Timestamp, motion and overlap fixtures live in `shared/test/{telemetry,stops}.test.ts` and `server/test/arrivals.test.ts`.

Stop chords and a 20-second intermediate dwell are low-confidence heuristics. For calibration, first obtain verified direction-specific polylines, version them with ordered stops, and compare predicted versus confirmed arrivals by segment on held-out trips. Measure availability, absolute error and bias before changing confidence. Keep identifiers and raw GPS out of aggregate reports.

## System overview

```
┌────────────── client (React 19, Vite 7, Leaflet) ──────────────┐
│ pages: Student · Driver · Admin · SignIn/SignUp                 │
│ lib/live.ts: REST snapshot → socket subscribe → merge by version│
│              10 s REST poll until scoped feed is acknowledged                │
└──────────┬───────────────────────────────┬──────────────────────┘
           │ JSON /api (cookie + CSRF)      │ Socket.IO (WebSocket only)
┌──────────▼───────────────────────────────▼──────────────────────┐
│ server (Express 5, Socket.IO 4.8, one process)                  │
│  routes/ → services/ (transactions, FOR UPDATE)                 │
│  realtime/hub.ts: rooms route:<id>, fleet, user:<id>            │
│  retention timer (hourly)                                       │
└──────────────────────────────┬──────────────────────────────────┘
                               │ pg pool, parameterised SQL
                        ┌──────▼──────┐
                        │ PostgreSQL  │  users, sessions, buses, routes,
                        │   16        │  stops, schedules, assignments,
                        └─────────────┘  trips, bus_live, telemetry_samples,
                                         incidents, announcements, audit_events
```

`shared/` holds the pure domain rules (freshness, geofence progress, sample validation, time formatting). Client and server import the same functions, so the rules cannot drift.

## Assignment replacement and student state

Administrator assignment writes use the tenant query boundary and the existing database constraints. A replacement locks the current assignment, checks for a running trip, and ends the old assignment and creates the new one in the same transaction. Driver notifications and the live-state version advance with that transaction. After commit, the live hub publishes the bus state and invalidates the student fleet. Separately, explicit revocation ends a running trip when necessary. Retrying a revocation for an ended assignment leaves the bus and its current trip alone.

The student layout owns the saved-route list for the signed-in session. A successful save or unsave updates that list for the dashboard, Available Buses, Saved Routes and Schedules. A reload restores the list from the existing API. The route builder uses the browser data router to protect its unsaved draft during in-app navigation, and a browser unload prompt protects refreshes.

## Decisions

### ADR-001 Monorepo with npm workspaces
Three packages (`shared`, `server`, `client`) in one repository with one lockfile. Chosen over separate repositories to keep the domain rules shared and the release atomic. Alternatives rejected: a multi-service layout (not justified at this scale), a single package (blurs the browser and Node boundaries).

**Consequence.** Test tooling is hoisted to the root (`vitest` is a single root devDependency). Workspace-local copies caused broken `@vitest/*` resolution in the lockfile during development, so they were removed.

### ADR-002 Express 5 with `pg`, no ORM
Queries are written in SQL with parameters. The schema is in plain migrations. An ORM would add a second source of truth for constraints that matter most here (partial unique indexes, `FOR UPDATE`, `BIGINT` handling).

### ADR-003 Session cookies with a synchroniser CSRF token, not JWTs
- Session token: 32 random bytes in an `HttpOnly`, `SameSite=Strict` cookie, `Secure` in production. Only its SHA-256 is stored, so a database leak does not yield live sessions.
- CSRF: a per-session token returned by `/api/auth/me` and sign-in, stored server-side, sent as `X-CSRF-Token`. It survives a reload because it can be read back from the server.
- Origin allowlist on every state-changing request, in addition to the token.
- Revocation is immediate: disabling a user deletes sessions and disconnects sockets. JWTs would have needed a denylist to achieve the same.

### ADR-004 Password hashing with scrypt
`scrypt` (N=16384, r=8, p=1) from Node's `crypto`, with a random salt and a constant-time comparison. Chosen to avoid a native dependency. Unknown-email logins still run a hash comparison (`burnPasswordTime`), so response timing does not reveal which emails exist.

### ADR-005 Account lockout and per-IP limits, in memory
Five failed attempts per account in a 15-minute window lock that account, even for the right password. Per-IP limits cover login, sign-up and telemetry. Limits are in-memory per process. This is acceptable for one instance and is documented as a limitation for scale-out (see below).

### ADR-006 Realtime: Socket.IO over WebSocket only, with REST snapshot and polling fallback
- Snapshot first: every view fetches the current state over REST, then subscribes. The subscribe acknowledgement returns a fresh snapshot, which closes the gap between the two.
- WebSocket only on the client. Long-polling produced upstream `ERR_HTTP_HEADERS_SENT` errors in engine.io during testing. Disabling it removed the failure. Clients behind proxies that block WebSockets fall back to the 10-second poll, which is slower but correct.
- Server errors on the socket transport are contained in `index.ts`, which logs and continues only for that specific engine.io error and exits otherwise.

### ADR-007 Merge by monotonic version
`bus_live.version` increments on every accepted sample inside the same transaction. Clients keep the highest version per bus and ignore older messages. This prevents a delayed socket message or a slow snapshot from overwriting newer data, which the PRD requires.

### ADR-008 Telemetry: idempotent by `seq`, strictly ordered, plausibility-checked
- The driver's device sends `seq` strictly increasing per trip. A repeated `seq` returns `200 accepted:false DUPLICATE` and changes nothing, so retries are safe.
- Out-of-order `seq` or `recordedAt`, future or stale timestamps, invalid coordinates, poor accuracy and implausible jumps are rejected with 422. Plausibility allows the stated GPS accuracy, so jitter inside the uncertainty circle is not treated as movement.
- The trip row is locked `FOR UPDATE` while a sample is written, so concurrent samples serialise.
- Plausibility: the domain validator rejects a jump that implies more than 40 m/s, plus the stated accuracy. The API schema separately bounds the reported `speedMps` at 60 m/s, so an obviously bad value is refused before the domain check runs.

### ADR-009 Freshness is computed on the client from `receivedAt`
The server reports facts (position, `receivedAt`, accuracy, trip state). The client applies thresholds from `/api/config` to decide LIVE, Weak signal, Last known, Offline, Scheduled or Location unknown. Keeping the policy out of the server means threshold changes do not need a data migration, and the same function is unit-tested in `shared/`.

Clock skew is handled by treating a `receivedAt` in the future as age zero.

### ADR-010 Stop progression: radius, dwell, accuracy gate, monotonic cursor
- A stop is confirmed only after the bus stays inside the radius (default 50 m) for the dwell time (default 5 s) with fixes at or better than the accuracy gate (default 50 m).
- The cursor only moves forward, one stop per confirmation.
- Jitter around a stop is covered by property tests: no sequence of jittered fixes without a dwell advances the cursor.

### ADR-011 ETA is conservative (superseded by the live forecast contract below)
ETA uses remaining distance and recent reliable speed, with a speed floor and ceiling, and is shown with an uncertainty. It is `null` when speed is unknown or stale. The UI never shows a precise ETA from a guessed speed.

### ADR-012 Leaflet directly, not `react-leaflet`
Markers are created once and moved with `setLatLng`. The map fits bounds once, on first load, so user zoom is preserved on updates. Direct Leaflet avoids re-rendering the map on each position update.

### ADR-013 Route geometry is schematic
Stops are joined with straight legs and labelled as schematic. No road routing service is used, since none is approved and paid map APIs are excluded by the PRD. The UI says so.

### ADR-014 Simulated GPS is development-only and never mixed
`ALLOW_SIMULATED_GPS=true` enables a replay of a fixed path. Simulated trips are tagged `source = simulated`. Telemetry whose source does not match its trip is refused. The option is off in production and the config refuses it there.

### ADR-015 Retention in-process, hourly
A timer in the server deletes telemetry older than `TELEMETRY_RETENTION_DAYS` and expired or revoked sessions older than a day. Simple and sufficient for one instance. A scheduled database job would be the choice when there are several.

### ADR-016 Audit trail
Administrative actions (user changes, assignments, route and stop edits, incident resolution, bootstrap) write `audit_events` rows. Secrets, password hashes and tokens are never written. The audit log is read-only through the API.

### ADR-017 Security headers and CSP
- CSP: `default-src 'self'`, `script-src 'self'`, `frame-ancestors 'none'`. The Express policy sets `connect-src 'self' ws: wss:`; Vercel limits connections to the site and the configured backend. Both allow local and data images plus raster tiles from `tile.openstreetmap.org` and `maps.geoapify.com`. Vercel also allows `blob:` images.
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- `Permissions-Policy: geolocation=(self)` so only this origin may request location.
- `Cache-Control: no-store` on the API.

### ADR-018 Fonts are self-hosted
Inter is bundled through `@fontsource-variable/inter`. Nothing loads from a third-party font CDN, which keeps the CSP strict and avoids leaking visits.

### ADR-019 Dependency audit: `ws` override, `socket.io-client` not downgraded
- `npm audit` reported three high advisories against `ws` 8.0.0–8.22.2 through `engine.io-client`. `engine.io-client` pins `ws ~8.21.0`, so npm kept a nested 8.21.3.
- Resolution: root `overrides` set `ws` to `^8.23.1` and `engine.io-client`'s `ws` to `8.23.1`, and the lockfile was regenerated. Production audit now reports zero findings, and the installed `ws` is 8.23.1 everywhere.
- `socket.io-client` is **not** downgraded. npm's suggested fix was a downgrade, which was rejected.
- The browser bundle uses the native `WebSocket`, so the override affects only the Node side in practice. The override is still applied everywhere so the tree is consistent.

### ADR-020 Vitest 4.1.12; upgrade requires npm 11
Development advisories affected `vitest` up to 4.1.10 and `tinypool` (test toolchain only). The upgrade to vitest 4.1.12 failed under npm 10.9.x with an arborist error (`Cannot read properties of null (reading 'edgesOut')`) and succeeded under npm 11.21.3. The lockfile written by npm 11 installs cleanly with `npm ci` under npm 10.9 as well. Rule: change dependencies with npm 11 or later. `npm audit` reports zero findings.

### ADR-021 Vercel frontend, Render API and realtime, Neon data

Vercel serves the SPA and forwards same-origin HTTP requests to Render using a bounded Node proxy. The browser stores a host-only Strict cookie on Vercel. The proxy forwards the browser Origin and CSRF token. It authenticates the platform-provided client address separately from the user's session.

WebSockets go directly to Render. A CSRF-protected HTTP endpoint issues an origin-bound ticket linked to the session. PostgreSQL stores only the hash, caps validity at 60 seconds and atomically consumes it after checking the active session and user. Every reconnect requests a fresh ticket. Logout and credential changes disconnect associated sockets and an ongoing check covers revocations from another process. Render verifies Neon TLS certificates and names through the managed client trust store.

### ADR-022 Administrator-managed temporary passwords (original decision, superseded for student/driver self-service)
Before email recovery was introduced, a forgotten password was handled by an administrator. The administrator issues a 16-character temporary password (rejection-sampled, unambiguous alphabet). The stored hash is replaced, the account is flagged `must_change_password`, all sessions are revoked, and sockets disconnect. While flagged, the request gate (`passwordChangeGate`) refuses every API path except `/auth/me`, `/auth/logout` and `/auth/change-password`, and the socket handshake refuses the account. The password is returned once and never logged or audited. Administrator accounts cannot be reset this way, and an administrator cannot reset themselves, so no path raises privilege. Self-service change revokes every session and issues one new session to the caller.

### ADR-023 Production configuration fails closed
`assertProductionSettings` runs at startup and reports every violation at once: insecure cookies, a demo password, simulated GPS, a remote database without TLS, or a non-https origin. Earlier behaviour silently forced simulation off; now the process refuses to start, so a mis-set variable is visible at deploy time. Loopback addresses stay allowed so one machine can smoke-test a production build.

### ADR-024 Demo data is opt-in and refused in production
The demo password has no default. The seed refuses `NODE_ENV=production`, refuses to run without `DEMO_PASSWORD`, and refuses to add fictional accounts to a database that already holds non-demo accounts. It takes an advisory lock, so two concurrent seeds create the accounts once.

### ADR-025 Offset pagination with a window total
Admin lists take `limit` and `offset`, and return `total` from `count(*) OVER()` in the same query, so the total and the page are consistent. Limits are clamped (maximum 100, or 200 for audit). The admin screens show "Showing x–y of z" and move between pages with Previous and Next.

### ADR-026 All-API rate limit per address, in memory
Besides the sign-in, sign-up and telemetry limits, every API route has a coarse ceiling of 600 requests per minute per address. Health and readiness are exempt. Limits are in memory, so the supported topology is one process. Client addresses come from `X-Forwarded-For` only when `TRUST_PROXY` says how many proxy hops to trust.

### ADR-027 Entrypoint detection uses canonical file URLs
Comparing `import.meta.url` with `file://` plus `process.argv[1]` never matched paths with spaces or Windows drive letters. The server, migrations and seed then did nothing and exited 0. `isEntrypoint` compares against `pathToFileURL(path.resolve(argv1))`. Covered by unit tests.

### ADR-028 Backup and restore are plain `pg_dump` and `pg_restore`
Cross-platform Node scripts wrap the standard tools with no shell, refuse to overwrite a backup, require `--yes` to restore, and reject archives that do not contain tables. An automated drill proves the round trip (see `docs/BACKUP_AND_RESTORE.md`).

## Known limitations

### Product scope
- **Password recovery is role-specific.** Students and drivers can use email verification where mail is configured. Administrator accounts do not use that API. See the [state map](STATE_MACHINES.md#identity-and-enrollment) and [deployment guide](DEPLOYMENT.md).
- **No physical-device GPS verification in this release.** The procedure is in `docs/GPS_REAL_DEVICE_TEST.md`. Browser tests use a mocked `navigator.geolocation`; they show the app's handling, not the phone's behaviour.
- **Placeholder routes.** The seeded routes `R-1` and `R-2` and their stops and schedules are invented and labelled UNVERIFIED. Real routes are entered through the admin pages with surveyed coordinates.
- **Schematic geometry.** Routes are drawn as straight legs between stops.
- **Background tracking is not promised.** Mobile browsers suspend GPS and network when a screen locks or a tab is backgrounded. See `docs/GPS_REAL_DEVICE_TEST.md`.
- **No emergency dispatch.** Incidents go to administrators inside the app only.

### Operations
- **Single process.** Rate limits and the retention timer are per process (ADR-026).
- **No cloud deployment performed in this release.** Render, Neon and GitHub steps are documented in `docs/DEPLOYMENT.md` and were not executed.
- **Neon-specific backup features are not verified.** The scripts were run on local PostgreSQL 16 only.
- **Map tiles are not seen in the sandbox.** Tile loading and failure are tested through the DOM, with tile requests aborted in one test.
- **Fleet lists are not paged.** The live fleet snapshot covers all buses; the fleet is expected to be small.

### Realtime and client
- **WebSocket only.** A network that blocks WebSockets leaves live positions on the REST snapshot, polled every 10 seconds, which can be up to about 10 seconds older than a socket update.
- **Stale detection is client-side.** Positions show as stale or unknown from `receivedAt`; a device whose clock is far off is not detected.

### Security and compliance
- **Data protection.** Driver location is personal data. Telemetry retention is seven days by default; backups hold data for as long as the institution keeps them. The institution must set the backup retention period and who may see live positions.
- **Administrator reset depends on shell access.** Anyone with Render dashboard access can run `bootstrap:admin`. Restrict that access.
- **See `docs/SECURITY_AUDIT.md`** for findings, fixes and open risks.

### Known engineering debts
- The E2E run prints a benign `ECONNRESET` from the Vite WebSocket proxy at teardown.
- The seed command returned exit status 1 once during development and returned 0 on every later run. It could not be reproduced in round 3 (see `TEST_REPORT.md`); the cause is not known.
