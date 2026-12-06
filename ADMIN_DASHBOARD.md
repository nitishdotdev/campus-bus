# Administrator dashboard (neubrutalist redesign)

Branch: `feat/neubrutalist-admin-dashboard`. This redesigns the administrator area only. Student and driver dashboards, `LiveMap`, the GPS pipeline, freshness rules, Socket.IO tickets, CSRF, audit logging and session revocation are unchanged.

## Status

| Gate | Result |
|---|---|
| Lint, typecheck, production build | Passed |
| Shared unit and property tests | 29 / 29 |
| Server unit and PostgreSQL integration tests | 118 / 118 |
| Browser end-to-end suite (Chromium, includes axe) | 85 / 85 |
| `npm run audit` and `npm audit` | 0 vulnerabilities |
| The brief's 35 scenarios | **35 automated, 0 partial.** Physical-device checks are outside automation and are listed under Limitations. |

Because the 35-scenario bar is not met, this work is published as a draft pull request and is not merged or deployed. See `TEST_REPORT.md` for the run record.

## What was built

- **Shell.** Sticky header with the CampusBus wordmark, the "Admin Dashboard" tag, a notifications popover (open incidents count), and an account menu. Sidebar with the administrator portrait, nine navigation items, and a logout button. Below 1024 px the sidebar becomes a drawer, and the drawer is removed from layout and focus order when closed.
- **Welcome banner.** Shows the signed-in administrator's name and the campus illustration. The name comes from the session, not sample data.
- **Campus totals.** Five cards (buses, active trips, routes, drivers, users). Each card links to its management page. A failed request shows "Unavailable" and never zero.
- **Live fleet.** Leaflet map with one marker per bus that has an accepted fix. Markers show the bus code, a text state (LIVE, DEGRADED, STALE, OFFLINE, SCHEDULED, UNKNOWN) and a bus outline, so status is not colour-only. Selecting a marker opens a popup with trip state, next stop, ETA, GPS accuracy and speed. A table lists the same buses with a keyboard route to each one. Freshness is computed on the client, as in the student and driver views.
- **Quick actions.** Six tiles that open the matching page. They do not perform the action directly.
- **Ongoing trips.** Backed by the existing `GET /api/admin/trips` endpoint.
- **Recent activity.** Backed by `GET /api/admin/audit`. Only the first page is shown on the overview.
- **Management pages.** Buses, Routes and stops, Drivers, Trips and assignments, Announcements (publish and hide), Users (with search and a role filter), Reports, Settings, Alerts (open incidents) and Activity (full audit trail). Legacy paths `/admin/students`, `/admin/assignments` and `/admin/alerts` still resolve.
- **Server additions.** `GET /api/admin/stats`, `GET /api/admin/reports?days=N` (derived metrics only, Asia/Kolkata calendar windows, zero-filled by day, no email addresses or credentials), and an optional `q` search on `GET /api/admin/users`. No new tables, migrations or dependencies were added.

## Feature completeness matrix

| Reference element | Status | Notes |
|---|---|---|
| Header, wordmark, "Admin Dashboard" tag | Done | Font substitution, see limitations |
| Notification bell with count | Partial | Counts open incidents. The reference's Announcements badge has no backing concept, so it is not shown. |
| Account menu | Done | Links to Settings and sign out |
| Administrator portrait and "ADMIN" tag | Done | Illustration, not the reference artwork |
| Sidebar navigation (9 items) | Done | Responsive drawer below 1024 px |
| Logout | Done | Ends the session through the existing sign-out path |
| Welcome banner with campus illustration | Done | Illustration is an original SVG |
| Campus totals cards | Done | Server counts, "Unavailable" on failure |
| Live fleet map | Done | Leaflet with OpenStreetMap tiles. Tiles do not load in the sandbox, and the page says so. |
| Campus selector | Placeholder | Shows the label "RKGIT Campus", hard-coded in `Overview.tsx` to match the one campus the product supports (the landing page and Settings name it). It is not read from data, and multi-campus selection is unavailable. There is no campus entity. |
| Map zoom and fit-to-fleet controls | Done | Fit uses the current bus positions |
| Quick Actions grid | Done | Six tiles, each opening a page |
| Ongoing Trips table | Done | Server data |
| Recent Activity panel | Done | Audit API |
| Bus, route, driver, trip, announcement, user management | Done | See scenario table for test coverage |
| Reports and analytics | Done | Only metrics derivable from existing tables |
| Settings | Partial | Shows the settings that exist. Other entries are placeholders. |
| Placeholders (labelled, not working) | Done | 22 items, listed below |

Placeholder items, each rendered as a labelled, non-working control: admin-triggered trip end, cancel a running trip, change a driver's name or email, create administrator, delete a bus, delete a driver, delete announcement, edit announcement text, driver hours and pay, ETA accuracy, edit schedule per day, emergency broadcast, fuel and maintenance cost, notification preferences, on-time performance, passenger occupancy and boardings, pick a stop on the map, revoke all sessions, road-following route shape, schedule a future trip, target an audience, two-factor sign-in.

## Scenario coverage (the brief's 35)

Status key: **Automated** means an e2e or server test asserts the behavior. **Partial** means some of it is asserted, but not the whole scenario. **Not automated** means no test asserts it. Evidence refers to test names in `client/e2e` and `server/test/integration.test.ts`.

| # | Scenario | Status | Evidence or gap |
|---|---|---|---|
| 1 | Authorized administrator login | Automated | `auth.spec.ts`, admin sign-in |
| 2 | Administrator dashboard availability | Automated | `admin-dashboard.spec.ts`, `operations.spec.ts` |
| 3 | Student denied administrative access | Automated | `campusbus.spec.ts`, "students cannot reach admin or driver pages"; server authorization tests |
| 4 | Driver denied administrative access | Automated | `admin-scenarios.spec.ts`, "scenario 4": a signed-in driver is sent away from `/admin`. Server tests cover students and unauthenticated callers. |
| 5 | Disabled administrator denied access | Automated | `server/test/integration.test.ts`, "a disabled administrator is refused every API, the live socket and new sign-ins", in the isolated test database. |
| 6 | Mandatory password-change enforcement | Automated | `operations.spec.ts`, temporary password; server "forces a change before any other API call" |
| 7 | Actual statistics loading | Automated | `operations.spec.ts`, campus totals; server "dashboard statistics" |
| 8 | Empty database state | Automated | `admin-scenarios.spec.ts`, "scenario 8": empty fleet, no trips and no activity show their empty messages. |
| 9 | API failure handling | Automated | `operations.spec.ts`, statistics request fails shows "Unavailable" |
| 10 | Live map initialization | Automated | `campusbus.spec.ts` waits for the administrator's fleet marker |
| 11 | Actual bus marker rendering | Automated | `campusbus.spec.ts`, marker transform read from `.bus-marker` |
| 12 | Real-time GPS marker updates | Automated | `campusbus.spec.ts`, marker moves after driver fixes |
| 13 | Multiple simultaneous bus markers | Automated | `fleet-tracking.spec.ts`, "scenario 13": two simulated buses are on the map at once and each marker moves independently. |
| 14 | Invalid GPS coordinate rejection | Automated | Server: "rejects invalid coordinates, low accuracy and future timestamps" |
| 15 | Out-of-order GPS updates | Automated | Server: "rejects out-of-order samples" |
| 16 | Duplicate GPS updates | Automated | Server: repeated `seq` returns `DUPLICATE` with no change |
| 17 | Stale GPS status | Automated | `campusbus.spec.ts`, stale and recovery states |
| 18 | Driver disconnection | Automated | `fleet-tracking.spec.ts`, "scenario 18": a driver whose telemetry sends fail shows as STALE on the administrator map, then LIVE after the connection returns. A physical device losing signal is a separate limitation. |
| 19 | Real-time reconnection | Automated | `operations.spec.ts`, live link pauses and reconnects without reload |
| 20 | Bus marker selection | Automated | `campusbus.spec.ts` selects CB-01 on the map and checks the popup for trip, next stop, ETA, GPS accuracy and speed. |
| 21 | Correct route and stop rendering | Automated | `admin-scenarios.spec.ts`, "scenario 21" (seeded route shows stops in stored order) and "scenarios 21, 24 and 25" (new route keeps its stop order). |
| 22 | Add bus | Automated | `admin-scenarios.spec.ts`, "scenarios 22, 23 and 32". |
| 23 | Edit bus | Automated | `admin-scenarios.spec.ts`, "scenarios 22, 23 and 32": capacity change is saved and shown. |
| 24 | Create or edit route | Automated | `admin-scenarios.spec.ts`, "scenario 24": a route is renamed and the name persists after reload. The route code is fixed by design. |
| 25 | Add or reorder stops | Automated | `admin-scenarios.spec.ts`, "scenarios 21, 24 and 25": stops are ordered in the editor and the order persists after reload. Server rejects invalid ordering. |
| 26 | Create driver account | Automated | `admin-scenarios.spec.ts`, "scenario 26". |
| 27 | Assign eligible trip | Automated | `admin-scenarios.spec.ts`, "scenarios 27 and 28". Server refuses non-drivers and missing routes. |
| 28 | Conflicting assignment rejection | Automated | `admin-scenarios.spec.ts`, "scenarios 27 and 28" (UI) and the server test "prevents conflicting active assignments". |
| 29 | Trip status updates | Automated | `fleet-tracking.spec.ts`, "scenario 29": a trip shows as running (Still running in details) on the Trips page and moves to recent trips when the driver ends it. |
| 30 | Publish announcement | Automated | `admin-scenarios.spec.ts`, "scenario 30": post, publish, and still published after reload. |
| 31 | User-management permission enforcement | Automated | Server: admin-only APIs and user search refuse students and anonymous callers |
| 32 | Activity feed rendering | Automated | `admin-scenarios.spec.ts`, "scenarios 22, 23 and 32" shows "Bus added" and "Bus updated". Server test "audits administrative actions without secrets". |
| 33 | Session expiry and logout | Automated | `admin-scenarios.spec.ts`, "scenario 33": logout ends the session. `auth.spec.ts`: expired session returns to sign-in. |
| 34 | Desktop, tablet and mobile layouts | Automated | `admin-dashboard.spec.ts` (10 viewports, no overflow); `layout.spec.ts` (320 to 1280 px, admin pages) |
| 35 | Keyboard navigation and no unexpected browser errors | Automated | `admin-scenarios.spec.ts`, "scenario 35": keyboard reaches Fleet (Buses) and every admin page loads without page or local console errors. Socket-ticket 429 responses from rapid navigation are counted and reported, not hidden. |

Totals: 35 automated, 0 partial. Physical-device GPS, real mobile signal loss and background behaviour are not covered by any automated test. See Limitations.

## Live connection

All administrator pages share one Socket.IO connection, owned by a module-level connection in `client/src/lib/live.ts`. The administrator layout subscribes to the fleet; nested pages read the same state. Each socket ticket is single use and is requested only when a connection is established or genuinely re-established after a drop, with exponential backoff from 0.8 s to 20 s. A release waits 250 ms before closing, so React StrictMode's immediate remount reuses the connection rather than issuing a second ticket.

Measured with the development server (which runs StrictMode):

| Navigation | Socket-ticket requests before | After |
|---|---|---|
| Full page load, 11 administrator pages | 22 (two per load) | 11 (one per load) |
| In-app sidebar navigation, 9 destinations | 0 | 0 |

The socket-ticket limit stays at 30 per minute per user. In-app navigation does not reach it. Full reloads cost one ticket each. The lifecycle spec (`live-connection.spec.ts`) asserts one ticket per load, zero tickets and zero 429 responses across keyboard navigation, backoff and recovery after a dropped socket (driven with Playwright's WebSocket routing), and release on logout.

Session revocation: a 401 or 403 from the ticket endpoint ends the shared connection and reports to every subscriber. The server-side disconnect of a disabled administrator is covered by the integration test named in the scenario table.

A related map defect was found on the way: a Leaflet zoom transition still running when the page left the map fired after the map was removed. The fit is now unanimated and the map stops any running animation before it is removed.

## Reference comparison (1536 × 1024)

The capture is in `docs/verification/admin-dashboard/admin-overview-1536x1024.jpg`. Layout matches the reference: header, sidebar, welcome banner, five stat cards, live fleet panel with map, quick actions grid, ongoing trips and recent activity.

Differences that remain:

- The reference uses a heavy display face for titles and numerals. It is not bundled, so the dashboard uses Inter (see limitations).
- The reference map shows three buses. The capture is from the seeded test database, which has no buses with an accepted fix, so the map shows its empty state. Marker rendering is covered by the e2e test, not by this image.
- Map tiles do not load in the sandbox, so the capture shows the "Map tiles could not load" notice over a plain background.
- The reference places Ongoing Trips and Recent Activity to the right of the quick actions. In the capture, they sit in a row beneath the map.
- The reference shows sample numbers. The capture shows the test database's real counts, as the brief requires.

This is a structural match with visible differences, not a pixel-perfect one.

## Open questions resolved from the repository

1. **Realtime.** Socket.IO with single-use WebSocket tickets, issued from `/api/auth/socket-ticket`. Unchanged.
2. **Map.** Leaflet with OpenStreetMap tiles. Unchanged.
3. **Audit.** The `audit_events` table already existed and had an API. This work adds the Activity page.
4. **Campus.** There is no campus entity. The selector is a labelled placeholder.
5. **Bus status.** Stored values are `active` and `disabled`. Tracking states are computed on the client.
6. **Trip status.** Stored values are `active` and `ended`.
7. **Route shape.** Route polylines are not stored. The map draws straight segments between stops.
8. **Announcements.** Only `info` and `alert` severity exist, with no audience and no emergency flag. Audience and emergency are placeholders.
9. **GPS source.** The driver's browser `watchPosition`. The server validates every sample.
10. **Users and schedules.** "Total users" counts all accounts. Schedules are not trip rows, so the schedule item is a placeholder.
11. **Temporary passwords.** Already existed for students and drivers only, with sessions revoked on issue.
12. **Reports.** No reports endpoint existed. `GET /api/admin/reports` is new and uses only existing tables.

The administrator shell is separate from the student and driver layouts.

## Limitations

- Physical-device GPS, real mobile signal loss, and background or screen-lock behaviour are not tested. Automated tests use the browser geolocation mock and simulated telemetry failures.

- **Fonts.** Archivo Black and Space Grotesk are named in the stack but not bundled, to avoid adding a dependency. The dashboard uses Inter and system fallbacks.
- **Single campus.** Only one campus exists. The campus selector says so.
- **Bell and navigation badges.** The bell counts open incidents. The reference's Announcements badge has no backing concept, so it is not shown.
- **Scenarios.** All 35 have automated evidence. Scenario 24 edits the route name only; the route code is fixed by design, and stops and departure times are edited on the same page with their own tests.
- **Map tiles.** The sandbox cannot reach the tile host, so tiles were not visible in any capture.
- **Physical GPS.** Not tested on a device. The browser geolocation mock is used.
- **Re-rendering.** `useLiveBuses` returns a new array on every tick, so map effects run on every update. The effects are idempotent, but memoizing the array would reduce work during continuous updates from many buses.
- **Sign-in rate limit.** The sign-in limiter is working as designed. Running many sign-ins in one suite can trigger it, which is why the admin screenshot spec signs in once and resizes the viewport.
