# CampusBus API contract

Base path: `/api`. All bodies are JSON (`Content-Type: application/json`, 16 kB limit). Responses are `application/json` with `Cache-Control: no-store`.

This document describes version 1, the only API version. A breaking change needs a new major version and an update to this file.

## Conventions

### Authentication

- Sign-in sets an `HttpOnly`, `SameSite=Strict` cookie named `cb_session`. It is `Secure` in production (`COOKIE_SECURE=true` is required there).
- Session lifetime is `SESSION_TTL_HOURS` (default 12). Sessions are revoked on sign-out, on account disable, and on expiry.
- Tokens are random; only their SHA-256 hash is stored.

### CSRF and origin

- Safe methods (`GET`, `HEAD`, `OPTIONS`) are exempt.
- Every other request must send an `Origin` header that is in `APP_ORIGINS`. Otherwise: `403 FORBIDDEN_ORIGIN`.
- Every other request that has a session must send `X-CSRF-Token` equal to the token returned by `POST /api/auth/login`, `POST /api/auth/signup` or `GET /api/auth/me`. Otherwise: `403 CSRF_FAILED`.

### Errors

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "Check the highlighted fields.", "details": { "fieldErrors": { "email": ["Invalid email"] } } } }
```

`details` appears for validation errors. Codes:

| HTTP | Code | Meaning |
|---|---|---|
| 400 | `INVALID_JSON` | Body is not valid JSON. |
| 400 | `VALIDATION_FAILED` | Schema rejected the body or a path parameter. Unknown fields are rejected too. |
| 401 | `UNAUTHENTICATED` | No valid session. |
| 401 | `INVALID_CREDENTIALS` | Wrong email or password. The same message is used for unknown emails. Also returned by change-password for a wrong current password. |
| 403 | `FORBIDDEN` | Signed in, but the role is not allowed. |
| 403 | `FORBIDDEN_ORIGIN` | Origin not allowed. |
| 403 | `CSRF_FAILED` | Missing or wrong `X-CSRF-Token`. |
| 403 | `ACCOUNT_DISABLED` | Account is disabled. |
| 403 | `PASSWORD_CHANGE_REQUIRED` | The account holds a temporary password. Only `/api/auth/me`, `/api/auth/logout` and `/api/auth/change-password` work until it is changed. |
| 403 | `RESET_NOT_ALLOWED` | Administrator passwords cannot be reset through the API. |
| 422 | `CANNOT_RESET_SELF`, `SAME_PASSWORD` | Use the change-password flow for your own account; a new password must differ from the current one. |
| 404 | `NOT_FOUND` | Resource missing, or not visible to the caller (for example a draft route). |
| 409 | `EMAIL_TAKEN`, `CODE_TAKEN` | Unique value already used. |
| 409 | `DRIVER_ALREADY_ASSIGNED`, `BUS_ALREADY_ASSIGNED` | Active assignment already exists. |
| 409 | `TRIP_ALREADY_ACTIVE`, `TRIP_NOT_ACTIVE` | Trip state conflict. |
| 409 | `NO_ASSIGNMENT` | Driver has no active assignment to start a trip. |
| 409 | `BUS_TRIP_ACTIVE`, `ROUTE_IN_SERVICE` | Cannot disable or change while in use. |
| 409 | `CANNOT_DISABLE_SELF` | Administrators cannot disable their own account. |
| 409 | `BUS_DISABLED`, `ROUTE_DISABLED`, `DRIVER_DISABLED`, `INVALID_DRIVER`, `DUPLICATE_DEPARTURE` | Business rule violated. |
| 422 | `INVALID_COORDINATES`, `LOW_ACCURACY`, `INVALID_TIMESTAMP`, `FUTURE_TIMESTAMP`, `STALE_TIMESTAMP`, `OUT_OF_ORDER`, `IMPLAUSIBLE_SPEED` | Telemetry sample rejected and not stored. The code is the rejection reason. |
| 422 | `SOURCE_MISMATCH` | Telemetry source (production or simulated) does not match the trip. |
| 409 | `TRIP_NOT_ACTIVE` | Telemetry sent for a trip that has ended. |
| 422 | `INVALID_STOP_ORDER` | Stop positions are not 0..n-1 in order. |
| 422 | `SIMULATION_DISABLED` | Simulated trip requested while simulation is off. |
| 429 | `RATE_LIMITED` | Too many requests for this limit. Limits are per process and in memory (see `docs/DEPLOYMENT.md`). Signed-in requests have 600 per minute per browser session, 1,800 per minute per account across all its sessions, and anonymous requests have 600 per minute per address (backstop 3,000 per address). Sign-in attempts are capped at 120 per account per 15 minutes. The 429 body names the budget in `details` (`budget`, `scope`). |
| 500 | `INTERNAL` | Unexpected error. Details are logged, not returned. |

A repeated `seq` is not an error. It returns `200` with `accepted: false, reason: "DUPLICATE"` and changes nothing. Every other rejected sample returns `422` (see the table above). See the telemetry section below.

### Pagination

Every admin list accepts `limit` and `offset`. The default `limit` is 50 and the maximum is 100 (200 for the audit log). The admin screens request 20 per page. `offset` below zero is treated as 0. Each list responds with `{ items | <collection>, total, limit, offset }`, where `total` counts all matching rows so the screen can show "Showing x–y of z". Lists paged this way: `users`, `buses`, `routes` (under `routes`), `assignments`, `trips`, `incidents`, `announcements`, `audit`. The admin fleet snapshot (`/api/admin/fleet`) and the live socket feed are not paged; they cover the fleet, which is small.

### Time

Timestamps are ISO 8601 UTC strings. Clients display them in `Asia/Kolkata`.

## Health

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/api/health` | none | `200 {"status":"ok"}` (process is alive). |
| GET | `/api/ready` | none | `200 {"status":"ready"}` when the database answers, otherwise `503`. |

## Public configuration

### `GET /api/config` (no auth)

Returns the tracking thresholds and client settings:

```json
{
  "thresholds": { "liveMaxAgeS": 15, "staleAfterS": 60, "poorAccuracyM": 50 },
  "geofenceRadiusM": 50,
  "telemetryIntervalMs": 5000,
  "simulatedGpsAllowed": false,
  "timeZone": "Asia/Kolkata"
}
```

`thresholds` come from `TRACKING_LIVE_MAX_AGE_S`, `TRACKING_STALE_AFTER_S` and the accuracy limit. `simulatedGpsAllowed` is `true` only in development with `ALLOW_SIMULATED_GPS=true`.

## Auth

### `POST /api/auth/signup` (no auth, Origin required)

Creates a **student** account only. Role cannot be supplied.

Body (strict): `email`, `fullName` (1–120 characters) and `password` (10–128 characters). Production requires exactly one additional field: `collegeSlug` for an active college accepting public signup, or `invitation` for a private code bound to the student’s email. The server rechecks eligibility when it creates the account.

- `201` → `{ "user": { id, email, fullName, role: "student" }, "csrfToken": string }` and sets the session cookie.
- `400 INVITATION_REQUIRED` if neither method is supplied in production; `400 VALIDATION_FAILED` if both are supplied or a field fails validation. A closed college returns `400 COLLEGE_UNAVAILABLE`; an unrecognized or expired code in the expected format returns `400 INVALID_INVITATION`.
- `409 EMAIL_TAKEN`, `429 RATE_LIMITED` (20 per IP per 15 min).

### `POST /api/auth/login` (no auth, Origin required)

Body (strict): `{ "email": string, "password": string, "role": "student" | "driver" | "admin", "enrollmentToken"?: string }`. Only `admin` may supply `enrollmentToken`.

- `200` → `{ "user": {…}, "mustChangePassword": boolean, "csrfToken": string }` and sets the cookie. When `mustChangePassword` is true, the client must send the user to change-password before anything else.
- For platform access, sign in with `role: "admin"`. A successful password check returns an `mfa` challenge rather than a platform session. First-time setup also requires an operator-issued `enrollmentToken`.
- `400 VALIDATION_FAILED` for a missing or invalid role. A mismatch with the account's stored role returns `401 INVALID_CREDENTIALS`. A disabled account with matching credentials and role returns `403 ACCOUNT_DISABLED`. Neither response issues a session. Repeated failures can return `429 RATE_LIMITED`.
- After 5 failed attempts for an account within the default 15-minute window, that account is locked for the window, even for the correct password. The default address limit is 200 failed attempts per window. A separate limit of 120 attempts per account includes successful sign-ins.

### `GET /api/auth/me`

- `200` → `{ "user": {…}, "mustChangePassword": boolean, "csrfToken": string }`
- `401 UNAUTHENTICATED`

### `POST /api/auth/change-password` (signed in, CSRF required)

Body (strict): `{ "currentPassword": string, "newPassword": string (10–128) }`

- `200` → `{ "user": {…}, "mustChangePassword": false, "csrfToken": string }`. Every existing session for the account is revoked, and a new session cookie is set for the caller.
- `401 INVALID_CREDENTIALS` for a wrong current password (counted per account against the failure limit; 5 failures per window).
- `422 SAME_PASSWORD`, `400 VALIDATION_FAILED`.
- Allowed while `PASSWORD_CHANGE_REQUIRED` applies; the only other calls allowed then are `/api/auth/me` and `/api/auth/logout`.
- Audited as `user.password_changed` (no password in the entry).

### `POST /api/auth/logout`

- `204` and revokes the session. Requires CSRF.

### Password recovery is administrator-managed

There is no self-service reset and no reset email. An administrator issues a temporary password (below); the user then changes it at their next sign-in. Only students and drivers can be reset. See `docs/DEPLOYMENT.md` for the procedure for administrator accounts.

## Signed-in reads

These require any signed-in role.

| Method | Path | Notes |
|---|---|---|
| GET | `/api/routes` | Active routes with stops, schedules and assigned bus summary. Draft routes are visible only to admins. |
| GET | `/api/routes/:id` | One route with ordered stops and schedules. |
| GET | `/api/routes/:id/live` | Snapshot `{ buses: BusLive[], serverTime }`. Students and admins receive the route fleet. Drivers receive only the bus on their active assignment and get `NOT_FOUND` for other routes. |
| GET | `/api/announcements` | Published, unexpired announcements, newest first (fixed window of 50). |

### `BusLive`

```json
{
  "busId": 1,
  "busCode": "CB-01",
  "routeId": 1,
  "routeCode": "R-1",
  "tripId": 12,
  "tripActive": true,
  "source": "production",
  "nextStopIndex": 2,
  "stopCount": 5,
  "nextStopName": "Placeholder Stop C",
  "completed": false,
  "etaToNextStopS": 240,
  "etaUncertaintyS": 90,
  "position": { "lat": 28.6692, "lng": 77.4538, "accuracyM": 12, "headingDeg": 92, "speedMps": 8.4, "recordedAt": "2026-12-04T10:15:03.000Z", "receivedAt": "2026-12-04T10:15:03.400Z" },
  "version": 304,
  "serverTime": "2026-12-04T10:15:04.000Z"
}
```

- `position` is `null` when no accepted fix exists. Never treat a missing position as coordinates.
- `etaToNextStopS` and `etaUncertaintyS` are `null` when there is not enough reliable speed data.
- `receivedAt` is the server time of acceptance. Freshness uses the earlier of receipt and device capture so a delayed fix cannot look fresh.
- The client computes the tracking status (LIVE, DEGRADED, STALE, OFFLINE, SCHEDULED, UNKNOWN) from `receivedAt`, `recordedAt`, `accuracyM` and the thresholds above.

## Driver (role: `driver`)

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/api/driver/assignment` | – | `{ assignment, bus, route, activeTrip, telemetryIntervalMs }`; `assignment.acknowledgedAt` is an ISO timestamp or null. |
| POST | `/api/driver/assignments/:id/acknowledge` | `{}` | Returns `200 { acknowledgedAt }` for the driver's exact active assignment. Retries return the first receipt; an ended or unavailable assignment returns 404. |
| POST | `/api/driver/trips` | `{ "source": "production" \| "simulated", "scheduleId"?: number, "assignmentId"?: number }` (default `production`) | `201 { trip }` |
| POST | `/api/driver/trips/:id/telemetry` | see below | `200 { accepted, reason?, nextStopIndex, completed, serverTime }` |
| POST | `/api/driver/trips/:id/end` | – | `200 { trip }` (idempotent) |
| POST | `/api/driver/incidents` | `{ "type": "BREAKDOWN" \| "MEDICAL" \| "ACCIDENT" \| "DELAY" \| "OTHER", "note"?: string (≤500) }` | `201 { incident }` |

Send the `assignmentId` shown to the driver on trip start. If it differs from the locked active assignment the server returns `409 ASSIGNMENT_CHANGED`. Refresh and require another driver confirmation. The server always resolves ownership from the session.

### Telemetry body (strict)

```json
{ "seq": 42, "lat": 28.6692, "lng": 77.4538, "accuracyM": 12, "recordedAt": "2026-12-04T10:15:03.000Z", "headingDeg": 92, "speedMps": 8.4, "source": "production" }
```

- `seq`: integer ≥ 1, strictly increasing per trip.
- `lat`/`lng`: numbers. Range and placeholder checks run in the domain validator.
- `accuracyM`: 0–10 000. Fixes worse than `GEOFENCE_MAX_ACCURACY_M` do not advance stops.
- `recordedAt`: send a zoned ISO timestamp with seconds. Invalid calendar dates, timestamps over 30 seconds ahead, fixes older than 10 minutes and fixes more than 60 seconds before trip start are rejected.
- `speedMps` ≤ 60 and `headingDeg` 0–360 when present.
- `source` must match the trip.
- Rate limit: 120 per minute per driver.

Outcomes:

| Outcome | Status and body |
|---|---|
| Accepted and stored; `bus_live` updated; `bus:update` emitted | `200 { "accepted": true, acceptedAt, nextStopIndex, completed, serverTime }` |
| Same `seq` already stored (idempotent retry) | `200 { "accepted": false, "reason": "DUPLICATE", … }`. Nothing changes. An exact payload retry includes the original `acceptedAt`; a sequence collision with a different payload omits it. |
| Domain rejection: `INVALID_COORDINATES`, `LOW_ACCURACY`, `INVALID_TIMESTAMP`, `FUTURE_TIMESTAMP`, `STALE_TIMESTAMP`, `OUT_OF_ORDER`, `IMPLAUSIBLE_SPEED` | `422 { "error": { "code": <reason> } }`. Nothing is stored. |
| Trip has ended | `409 TRIP_NOT_ACTIVE` |
| Trip belongs to another driver | `404 NOT_FOUND` (the trip is not visible to them) |
| Source does not match the trip | `422 SOURCE_MISMATCH` |
| Over 120 samples per minute | `429 RATE_LIMITED` |

Rejections are reasons the sample cannot be trusted. Clients should drop the sample, keep the last good state, and surface the connection and accuracy status to the driver.

## Admin (role: `admin`)

All admin routes require the admin role. Bodies are strict.

### College settings

`GET /api/campus` returns the signed-in college's `{ campus: { name, transportEmail, chatRetentionDays } }`.
Only a college administrator may `PATCH /api/admin/campus`. Send at least one of those three fields;
omitted fields remain unchanged, and an explicit `transportEmail: null` clears the public transport contact.
Names are trimmed (1–120 characters), email is normalized, and retention is an integer from 1 to 90 days.
The 200 response contains the stored settings in the same shape as GET. The update and audit event commit together.

Administrator provisioning and standalone session revocation belong to the Super Admin console, not the college
Users screen. Both account operations require a platform session, active platform grant, and recent authentication.
Disabling a college account or issuing a temporary password retains its documented session-revocation effects.

### Fleet and users

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/admin/fleet` | – | Buses with live status, active trip, last telemetry, open incidents. |
| GET | `/api/admin/users?limit&offset` | – | Accounts (no password hashes). |
| POST | `/api/admin/drivers` | `{ email, fullName, password (10–128) }` | Creates a driver account. Administrators only. The driver must change this password at first sign-in. |
| POST | `/api/admin/users/:id/temporary-password` | `{}` | Issues a 16-character temporary password for a **student or driver**. Response `200` → `{ user: {id, fullName, role}, temporaryPassword, mustChangePassword: true }`. The password is returned once and never stored in clear or logged. Every session for the account is revoked and its sockets disconnected. Audited as `user.temporary_password_issued` with the role and session count. Refuses administrator targets (`403 RESET_NOT_ALLOWED`) and self (`422 CANNOT_RESET_SELF`). Requires CSRF. |
| PATCH | `/api/admin/users/:id` | `{ "status": "active" \| "disabled" }` | Disabling revokes sessions, ends active trips, deactivates assignments and disconnects sockets. Refuses self-disable. |

### Buses

| Method | Path | Body |
|---|---|---|
| GET | `/api/admin/buses` | – |
| POST | `/api/admin/buses` | `{ code (1–30), capacity (1–200) }` |
| PATCH | `/api/admin/buses/:id` | Partial update. Disabling is refused with `BUS_TRIP_ACTIVE` while a trip runs. |

### Routes, stops and schedules

| Method | Path | Body |
|---|---|---|
| GET | `/api/admin/routes` | – |
| POST | `/api/admin/routes` | `{ code (1–30), name (1–120) }` |
| GET | `/api/admin/routes/:id` | – |
| PATCH | `/api/admin/routes/:id` | Partial update (name, status). Refused with `ROUTE_IN_SERVICE` while a trip runs on it. |
| PUT | `/api/admin/routes/:id/stops` | `{ stops: [{ position (0–199), name, lat, lng }] }` (2–200 stops). Positions must be exactly 0..n-1 in order, otherwise `INVALID_STOP_ORDER`. |
| PUT | `/api/admin/routes/:id/schedules` | `{ schedules: [{ departureTime: "HH:MM", days: [1..7] }] }` (≤50). Days use 1 = Monday to 7 = Sunday. |

### Assignments

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/admin/assignments` | – | Up to 100 rows per page, active assignments first. Each row includes the nullable driver receipt `acknowledgedAt`, distinct from a read notification. |
| POST | `/api/admin/assignments` | `{ driverId, busId, routeId, replacesAssignmentId? }` | Creates an assignment or atomically replaces the named active assignment after its trip ends. Partial unique indexes enforce one active assignment per driver and bus. A failed replacement preserves the previous assignment. |
| PATCH | `/api/admin/assignments/:id` | `{ "active": false }` | Revokes the assignment and ends its running trip, if any. Revoking an ended assignment is an idempotent success and leaves the current assignment intact. |

### Trips and incidents

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/admin/trips?status=active\|ended` | – | Newest 100. |
| GET | `/api/admin/incidents?status=open\|resolved` | – | Newest 200. |
| PATCH | `/api/admin/incidents/:id` | `{ "status": "resolved" }` | Records who resolved it. |

### Announcements

| Method | Path | Body |
|---|---|---|
| GET | `/api/admin/announcements` | – (newest 100) |
| POST | `/api/admin/announcements` | `{ title (1–120), body (1–2000), severity: "info" \| "alert", expiresAt?: ISO datetime \| null }` |
| PATCH | `/api/admin/announcements/:id` | `{ "published": boolean }` |

### Audit

| Method | Path | Notes |
|---|---|---|
| GET | `/api/admin/audit?limit&offset` | Administrative events (user changes, assignments, route edits, bootstrap). Secrets are never stored. |

## Realtime (Socket.IO)

- Path: `/socket.io`. **WebSocket transport only** on the client; long-polling is disabled.
- Connection requires a one-use ticket from `POST /api/auth/socket-ticket` bound to a valid session. The direct WebSocket does not send the browser session cookie.
- An `Origin` not in `APP_ORIGINS` is refused with `FORBIDDEN_ORIGIN`.
- On connect the socket joins `user:<id>` (used for forced disconnects when an account is disabled).

### Client → server events

| Event | Payload | Ack |
|---|---|---|
| `route:subscribe` | `{ routeId: number }` | `{ ok: true, buses: BusLive[], serverTime }` or `{ ok: false, error }`. Subscribing returns the current snapshot. Draft routes return `NOT_FOUND` to non-admins. Drivers receive only the bus on their active assignment and get `NOT_FOUND` for other routes. |
| `route:unsubscribe` | `{ routeId }` | – |
| `fleet:subscribe` | – | Admins only. Non-admins get `{ ok: false, error: { code: "FORBIDDEN" } }`. Ack returns `{ ok: true, buses: BusLive[], serverTime }` for every bus. |

### Server → client events

| Event | Payload | Notes |
|---|---|---|
| `bus:update` | `BusLive` | Emitted after each accepted telemetry commit to the route for students and admins, the admin fleet, and the assigned driver. Clients keep the highest `version` per bus and ignore anything older. |

## Versioning and stability

- Route and event names are stable within version 1.
- Adding optional response fields is non-breaking. Clients must ignore unknown fields.
- Renaming a field or changing an error code is breaking.

## College-scoped transport

Operational requests use the college associated with the authenticated account.
The client does not supply a college selector or override. Route and fleet socket
subscriptions use the same college boundary.

- `POST /api/admin/student-invitations` issues a one-time code for a verified
  student email. Send the code to that address privately. It expires after 48 hours.
- `GET /api/auth/student-colleges?q=…&after=…` exposes only opted-in active colleges (name/slug, 25 per page). Only `q` and `after` are accepted, both optional. Do not forward tracking parameters from the signup page.
- `POST /api/auth/signup` accepts either an eligible `collegeSlug` for self-declared student enrollment or an email-bound private `invitation`. Production never assigns a default college.
- `PUT /api/super-admin/colleges/:id/public-enrollment` accepts `{ "enabled": true|false }`; a recent platform session and CSRF token are required. See [enrollment and rollback](STUDENT_ENROLLMENT.md).
- `PUT /api/driver/trips/:id/occupancy` accepts `{ "passengers": 12 }` for the
  driver's own active trip. The server validates the value against bus capacity
  and broadcasts the updated live snapshot after commit.
- `GET /api/saved-routes` returns the signed-in student's saved route IDs.
  `PUT /api/saved-routes/:id` saves an active route and
  `DELETE /api/saved-routes/:id` removes it.

Platform operators can provision an institution and administrator together using
`npm run bootstrap:admin -- --college-slug example --create-college "Example College" --email admin@example.org --name "Transport Administrator"`.
The college and administrator are created in one transaction.

### Student and driver password recovery

Only Student and Driver accounts at active colleges are eligible. Admin and Super Admin continue to use their existing recovery processes.

| Endpoint | JSON input | Success |
| --- | --- | --- |
| `POST /api/auth/password-recovery/start` | `email`, `role` | `202` and `resendAfterSeconds: 60`, even if no email was sent |
| `POST /api/auth/password-recovery/verify` | `email`, `role`, six-digit `code` | `204`; a five-minute, host-only, HttpOnly, SameSite=Strict reset cookie |
| `POST /api/auth/password-recovery/reset` | `role`, `newPassword` | `204`; removes reset cookie, revokes all old sessions, and disconnects live sockets |

Use the existing Resend account-mail configuration. The server does not return codes or reset grants in JSON and does not log email addresses, codes, tokens, or provider response bodies. Database rate budgets are shared across instances, including for unknown addresses. Resend is capped at one issue attempt per 60 seconds and five per one-hour window; each code has five incorrect attempts and a 10-minute lifetime. Resending replaces the preceding challenge. A provider failure after the generic accepted response is recorded only as a fixed error, never as a claim that an email arrived.

**Release verification:** Apply migration 029 to isolated staging and use two dedicated accounts with controlled inboxes. Complete Student and Driver resets through the actual hosted site, verify actual arrival of both emails, confirm an already signed-in session is rejected, and sign back in with the new password. Check that a blocked or wrong-role account gets the same initial response and receives no mail. Do not put codes, tokens, or passwords in release evidence. Automated tests exercise the real application and PostgreSQL with Resend HTTP intercepted; they do not prove provider delivery.

### Dashboard integration

- Admin fleet search uses optional `q` (100 characters, literal case-insensitive substring of bus code, registration, assigned driver name or route code) and `status` on `GET /api/admin/buses`. Filtering precedes pagination.
- `GET /api/admin/assignment-options` returns active college-scoped `drivers` (id, fullName, assignmentId), `buses` (id, code, assignmentId) and `routes` (id, code, name). A null assignmentId indicates availability at read time. Writes recheck conflicts.
- The private driver event `assignment:updated` carries an empty object. Reload the authenticated assignment snapshot. The event grants no access. `trip:ended` also triggers reconciliation.
