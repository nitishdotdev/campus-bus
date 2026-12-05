# Driver dashboard (neubrutalist redesign)

This note records how the driver dashboard maps to the reference image, what is fully built, what is a labelled placeholder, and what was verified. It follows `docs/STUDENT_DASHBOARD.md`, which set the pattern. Read it before changing driver behaviour.

## Structure

- `client/src/components/driver/DriverLayout.tsx` is the route wrapper, mounted at `/driver`. It owns the assignment, the active trip, the single GPS watcher and sender, announcement read state, and the live route subscription. Pages read this state through `useDriver()` and `useLiveRoute()`.
- Pages live in `client/src/pages/driver/`: Dashboard, Trips, Bus, LiveLocation, Announcements, History, Settings.
- GPS sharing is in `client/src/lib/driverTelemetry.ts`. It is ported from the earlier single panel and keeps the same sequence, retry, 409 and 422 behaviour. It runs once per session, so visiting another page never starts a second watcher.
- Driver styles are in `client/src/components/driver/driver.css`, scoped under `.nb`. They reuse the student tokens, so the two dashboards match.
- Theme helpers moved to `client/src/lib/theme.ts`. The student layout re-exports them, so no student behaviour changed.
- Backend changes are additive: the assignment response adds `bus` (capacity and status), and `GET /api/driver/trips` returns the signed-in driver's own trips.

## Feature-completeness matrix

Status values: **Full** means built and working on real data. **Partial** means built with a stated limit. **Placeholder** means the control is visible, labelled as not available, and never simulates success.

| Reference feature | Status | Backend integration | Verification | Remaining limitation |
|---|---|---|---|---|
| Yellow header, logo, wordmark, divider, rotated "Driver Dashboard" label | Full | Static | Screenshot | Fonts: Archivo Black is not bundled; headings fall back to Inter, as on the student dashboard. |
| Notification bell with unread count | Full | `GET /api/announcements` with per-browser read state | Screenshot; layout tests | The count is unread announcements. The reference shows a different count, which is not a CampusBus concept. |
| Driver profile control and dropdown | Full | Session user | Screenshot | Shows the signed-in name. Not hard-coded. |
| Sidebar: Dashboard, My Trips, My Bus, Live Location, Announcements, Trip History, Settings | Full | Pages below | Screenshot; axe on driver page | None. |
| Sidebar: Logout (coral) | Full | Session sign-out | e2e auth tests | None. |
| Sidebar driver illustration and foliage | Partial | Static SVG | Screenshot | An original approximation of the reference artwork, not the same drawing. |
| Welcome banner, personalised | Full | Session user | Screenshot | None. |
| Stat card: My Bus | Full | `GET /api/driver/assignment` | Screenshot | Shows "None" when no bus is assigned. |
| Stat card: Today's Trips | Partial | Published schedules, weekday in Asia/Kolkata | Screenshot | Counts planned departures, not trips that ran. Labelled as scheduled. |
| Stat card: Next Stop | Full | Live snapshot, then route stops | Screenshot | Shows "None" when no trip is active. |
| Stat card: ETA | Full | Live snapshot (`etaToNextStopS`) | Screenshot | Shows "Unavailable" when the server has no estimate. |
| Live Trip & Location map | Full | Leaflet, live snapshot and WebSocket | e2e: marker moves, stale, recovery | Tiles need internet access. The app shows a notice when they fail. |
| Campus or route selector on the map | Partial | None | Screenshot | A driver has one assigned route, so no selector is shown. The student dashboard made the same change. |
| LIVE status badge | Full | Shared freshness rules (LIVE, DEGRADED, STALE, OFFLINE, SCHEDULED) | e2e | Live means a recent position, not just an open socket. |
| Current Trip panel: status, origin, destination, next stop, ETA | Full | Route stops and live snapshot | Screenshot | Origin and destination are the first and last stops of the route. |
| End Trip (Current Trip and Trip Controls) | Full | `POST /api/driver/trips/:id/end` | e2e: confirm, end, "Trip ended" | Two buttons share the name. Tests target the first. |
| Update Status | Partial | `POST /api/driver/incidents` with type `DELAY` | Manual | Only "Report a delay" is real. Arrived at stop is GPS-detected. Continuing route and Temporary interruption have no backend state, so they are shown as unavailable with reasons. |
| Start Trip | Full | `POST /api/driver/trips` | e2e; integration: concurrent starts yield one success | None. |
| Pause Trip | Placeholder | None | Screenshot | The trip has no paused state. A safe pause needs a migration to the trip lifecycle, audit records and student-facing status. Not built. |
| Resume Trip | Placeholder | None | Not applicable | Depends on Pause Trip. |
| Quick Action: Share Live Location | Full | Existing telemetry mechanism | Screenshot | Opens the Live Location page, which shows sharing status and troubleshooting. No public tracking link is created, by design. |
| Quick Action: Send Update | Placeholder | None | Manual | Passenger messages need moderation, rate limits and recipient rules. Not built. The dialog says so. |
| Quick Action: Report Issue | Partial | `POST /api/driver/incidents` | Manual | Uses the five existing incident types, with an optional note. No severity field, no per-report status for the driver, and no emergency-service link. The dialog states that emergency services are not contacted. |
| Recent Announcements panel | Full | `GET /api/announcements` | Screenshot | Read state is per browser, as for students. |
| My Trips | Full | Assignment, schedules, active trip | Screenshot | Schedules are planned times. Drivers cannot edit schedules or assignments. |
| My Bus | Partial | Assignment (bus code, capacity, status), live snapshot | Screenshot | Registration and vehicle type are not stored, so they show "Not available". |
| Live Location page | Full | Same GPS state as the dashboard | Screenshot | Only the assigned bus is shown. Other drivers' telemetry is not exposed. |
| Announcements page | Full | `GET /api/announcements` | Layout tests | Read state is per browser. The server does not record reads. |
| Trip History | Full | `GET /api/driver/trips` | Integration: own trips only, newest first, filters, bad filter rejected, student refused | Shows trip records only. No GPS tracks are rebuilt. |
| Settings | Partial | Session; theme stored on this device | Manual | Profile is read-only. Notification preferences are a placeholder. Theme is per browser. |

### Placeholders, listed for review

1. **Pause Trip** (Trip Controls). Disabled, with the reason shown.
2. **Send Update** (Quick Actions). Opens a dialog that explains the limit.
3. **Notification preferences** (Settings). Shown as not available.
4. **Other status options** (Update Status). Shown disabled, each with a reason.

No placeholder simulates a successful action or shows fabricated data.

## GPS states

The Current Trip panel, Live Location page and Settings page show these states, using the same wording in each place:

- Permission: checking, not yet allowed, allowed, blocked in browser settings, not supported by this browser, unavailable on an insecure page.
- Accuracy: the reported metres, with "weak" above 50 m. "Waiting for the first GPS fix" before the first fix.
- Fix age: seconds since the device reported a fix, with "may be stale" after 30 s.
- Connection: connected, retrying, offline. The offline text says location resumes when the connection returns.
- Sharing stopped: after a trip ends, the message "Trip ended. Location sharing has stopped." is shown.

Browser-based tracking has limits. Browsers pause GPS when the screen locks or the page goes to the background. The dashboard and Live Location pages say so. No background tracking is claimed.

## Scenario coverage

The spec lists 50 verification scenarios. Automated evidence exists for the ones marked **Yes** below. Scenarios marked **Partly** have some evidence. Scenarios marked **No** have none yet and are not claimed.

| # | Scenario | Evidence |
|---|---|---|
| 1 | Authorised driver login | Yes (auth e2e) |
| 2 | Driver dashboard availability | Yes (e2e journey, layout tests) |
| 3 | Correct driver identity | No |
| 4 | Disabled driver access rejection | Yes (integration) |
| 5 | Unauthorised student access rejection | Yes (e2e) |
| 6 | Mandatory password-change enforcement | Yes (integration) |
| 7 | Actual assigned bus information | No (screenshot only) |
| 8 | Actual assigned trip information | Partly (e2e journey) |
| 9 | No assigned bus state | No |
| 10 | No active trip state | Partly (screenshot) |
| 11 | Today's trip calculation | No |
| 12 | Start Trip success | Yes (e2e) |
| 13 | Unauthorised trip start rejection | Partly (integration: second driver on same bus) |
| 14 | Conflicting trip rejection | Yes (integration) |
| 15 | Duplicate start request handling | Yes (integration: concurrent starts) |
| 16 | Pause Trip behaviour or unavailable state | No |
| 17 | Resume Trip behaviour | Not applicable (no resume) |
| 18 | End Trip confirmation | Yes (e2e) |
| 19 | Successful trip completion | Yes (e2e) |
| 20 | Invalid lifecycle transition rejection | Partly (integration: telemetry after end) |
| 21 | GPS permission granted | Yes (e2e) |
| 22 | GPS permission denied | Yes (e2e) |
| 23 | GPS unavailable | Yes (e2e) |
| 24 | Valid coordinate submission | Yes (e2e) |
| 25 | Invalid coordinate rejection | Yes (integration) |
| 26 | Duplicate telemetry handling | Yes (integration) |
| 27 | Out-of-order telemetry rejection | Yes (integration) |
| 28 | GPS accuracy handling | Partly (server rejects low accuracy; weak-label UI not tested) |
| 29 | Stale GPS detection | Yes (e2e) |
| 30 | Network disconnection | Yes (e2e) |
| 31 | Real-time reconnection | Yes (e2e, admin socket) |
| 32 | GPS watcher cleanup | No |
| 33 | Navigation without duplicate watchers | No (by design, not tested) |
| 34 | Driver map marker updates | Partly (e2e checks the route marker; driver-side not asserted) |
| 35 | Student map marker updates | Yes (e2e) |
| 36 | Admin map marker updates | Yes (e2e) |
| 37 | Next-stop progression | Yes (integration) |
| 38 | ETA unavailable state | No |
| 39 | Share Live Location action | No |
| 40 | Send Update placeholder | No |
| 41 | Report Issue | No |
| 42 | My Trips navigation and data | No |
| 43 | My Bus navigation and data | No |
| 44 | Live Location page | No |
| 45 | Announcements page | No (student page is tested, driver page is not) |
| 46 | Trip History | Partly (API tested; page not) |
| 47 | Settings and theme persistence | No |
| 48 | Every visible reference control and placeholder | No (manual screenshots only) |
| 49 | Responsive layouts and accessibility | Yes (layout tests at 320–1280 px; axe on driver page) |
| 50 | Session expiry and logout | Partly (existing auth tests; not driver-specific) |

Result: 24 scenarios have automated evidence, 8 have partial evidence, 17 have none, and 1 is not applicable. Most of the 17 need a test of a driver page (My Trips, My Bus, Live Location, Announcements, Settings) or of an unavailable state. Those are the first items to add.

## Verification run

See `TEST_REPORT.md`, section "Driver dashboard redesign". Screenshots are in `docs/verification/driver-dashboard/`.

## Not verified

- Physical-device GPS. Browser-mocked geolocation only.
- Real map tiles. The sandbox could not reach a tile server.
- Production, Render and Vercel deployment.
- Eleven required viewports. Three were captured, and the layout tests cover 320, 360, 390, 768 and 1280 px.
- Light and dark theme screenshots.
- The Playwright axe check on the new pages beyond the driver dashboard.

## Known limitations

- On a phone, Trip Controls sit below the map and the Current Trip panel. The spec asks for them to be easy to reach without much scrolling. A layout change to bring them up is not done.
- Dashboard panel and button text uses the fallback font.
- Settings cannot change a profile or notification preference, because the server does not store them.
