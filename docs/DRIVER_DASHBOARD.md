# Driver dashboard (neubrutalist redesign)

This note records how the driver dashboard maps to the reference image, what is fully built, what is a labelled placeholder, and what was verified. It follows `docs/STUDENT_DASHBOARD.md`, which set the pattern. Read it before changing driver behaviour.

**Phase 6: assignment acceptance.** A driver can choose **My Bus → Accept assignment** to send an optional receipt to the college transport office. Reading the notification or starting a trip does not send a receipt. **Trips and assignments → Driver confirmation** shows the result without an administrator page reload. Revocation retains the original receipt; a replacement starts unconfirmed. Both old and new assignments can start trips under the existing rules without confirming. After a dropped socket the open driver dashboard reconciles against the current assignment. Migration 028 is additive; an older backend can ignore the new nullable column.

## Structure

- `client/src/components/driver/DriverLayout.tsx` is the route wrapper, mounted at `/driver`. It owns the assignment, the active trip, the single GPS watcher and sender, announcement read state, and the live route subscription. Pages read this state through `useDriver()` and `useLiveRoute()`.
- Pages live in `client/src/pages/driver/`: Dashboard, Trips, Bus, LiveLocation, Announcements, History, Settings.
- GPS sharing is in `client/src/lib/driverTelemetry.ts`. It is ported from the earlier single panel and serializes requests, reuses a sequence for retries, discards fixes older than 30 seconds, and clears watchers and requests at trip end. The driver route wrapper retains the watcher across navigation.
- Driver styles are in `client/src/components/driver/driver.css`, scoped under `.nb`. They reuse the student tokens, so the two dashboards match.
- Theme helpers moved to `client/src/lib/theme.ts`. The student layout re-exports them, so no student behaviour changed.
- Backend changes are additive: the assignment response adds `bus` (capacity and status), and `GET /api/driver/trips` returns the signed-in driver's own trips. Driver REST snapshots and socket subscriptions provide only the bus on the caller's active assignment, even when two drivers share a route.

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
| Campus or route selector on the map | Partial | Assigned route from `GET /api/driver/assignment` | Browser check | A single-route selector displays the current assignment. Switching routes is unavailable to drivers. |
| LIVE status badge | Full | Shared freshness rules (LIVE, DEGRADED, STALE, OFFLINE, SCHEDULED) | e2e | Live means a recent position, not just an open socket. |
| Current Trip panel: status, origin, destination, next stop, ETA | Full | Route stops and live snapshot | Screenshot | Origin and destination are the first and last stops of the route. |
| End Trip (Current Trip and Trip Controls) | Full | `POST /api/driver/trips/:id/end` | e2e: confirm, end, "Trip ended" | Two buttons share the name. Tests target the first. |
| Update Status | Partial | `POST /api/driver/incidents` with type `DELAY` | Browser: submitted delay and disabled options | Only "Report a delay" is supported. Arrived at stop is GPS-detected. Continuing route and Temporary interruption have no backend state, so they are shown as unavailable with reasons. |
| Start Trip | Full | `POST /api/driver/trips` | e2e; integration: concurrent starts yield one success | None. |
| Pause Trip | Placeholder | None | Screenshot | The trip has no paused state. A safe pause needs a migration to the trip lifecycle, audit records and student-facing status. Not built. |
| Resume Trip | Placeholder | None | Browser check | Visible and disabled until the trip lifecycle supports pause and resume. |
| Quick Action: Share Live Location | Full | Existing telemetry mechanism | Browser check | Opens the sharing status for the assigned bus. A separate labelled placeholder explains private link limits. |
| Quick Action: Send Update | Placeholder | None | Browser: placeholder and keyboard focus | Passenger messages need moderation, rate limits and recipient rules. Not built. The dialog says so. |
| Quick Action: Report Issue | Partial | `POST /api/driver/incidents` | Browser: submitted issue and confirmation | Uses the five existing incident types, with an optional note. No severity field, no per-report status for the driver, and no emergency-service link. The dialog states that emergency services are not contacted. |
| Recent Announcements panel | Full | `GET /api/announcements` | Screenshot | Read state is per browser, as for students. |
| My Trips | Full | Assignment, schedules, active trip | Screenshot | Schedules are planned times. Drivers cannot edit schedules or assignments. |
| My Bus | Partial | Assignment (bus code, capacity, status), live snapshot | Screenshot | Registration and vehicle type are not stored, so they show "Not available". |
| Live Location page | Full | Same GPS state as the dashboard | Screenshot | Only the assigned bus is shown. Other drivers' telemetry is not exposed. |
| Announcements page | Full | `GET /api/announcements` | Layout tests | Read state is per browser. The server does not record reads. |
| Trip History | Full | `GET /api/driver/trips` | Integration: own trips only, newest first, filters, bad filter rejected, student refused | Shows trip records only. No GPS tracks are rebuilt. |
| Settings | Partial | Session; theme stored on this device | Browser: dark theme persists through a reload | Profile is read-only. Notification preferences are a placeholder. Theme is per browser. |

### Placeholders, listed for review

1. **Pause Trip** and **Resume Trip** (Trip Controls). Both stay visible with a shared explanation.
2. **Send Update** (Quick Actions). Opens a dialog that explains the limit.
3. **Notification preferences** (Settings). Shown as not available.
4. **Other status options** (Update Status). Shown disabled, each with a reason.
5. **Private live-location link** (Live Location). Recipient authorization, expiry and revocation are required before sharing links.
6. **Vehicle registration and type** (My Bus). Shown as unavailable until those fields are stored.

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

The spec lists 50 verification scenarios. The table maps the 50 requested scenarios to automated evidence. Unavailable controls are tested as placeholders.

| # | Scenario | Evidence |
|---|---|---|
| 1 | Authorised driver login | Yes (auth e2e) |
| 2 | Driver dashboard availability | Yes (e2e journey, layout tests) |
| 3 | Correct driver identity | Browser: signed-in profile and assigned bus |
| 4 | Disabled driver access rejection | Yes (integration) |
| 5 | Unauthorised student access rejection | Yes (e2e) |
| 6 | Mandatory password-change enforcement | Yes (integration) |
| 7 | Actual assigned bus information | Browser and integration: assignment |
| 8 | Actual assigned trip information | Browser: real active trip and timetable |
| 9 | No assigned bus state | Browser: no-assignment response and disabled start |
| 10 | No active trip state | Browser: explicit no-active-trip state |
| 11 | Today's trip calculation | Browser: Asia/Kolkata weekday against returned schedules |
| 12 | Start Trip success | Yes (e2e) |
| 13 | Unauthorised trip start rejection | Integration: unassigned driver gets 409. Wrong-role access is covered by the driver API authorization tests. |
| 14 | Conflicting trip rejection | Yes (integration) |
| 15 | Duplicate start request handling | Yes (integration: concurrent starts) |
| 16 | Pause Trip behaviour or unavailable state | Browser: disabled Pause with rationale |
| 17 | Resume Trip behaviour | Browser: disabled Resume with rationale |
| 18 | End Trip confirmation | Yes (e2e) |
| 19 | Successful trip completion | Yes (e2e) |
| 20 | Invalid lifecycle transition rejection | Integration: ended trip rejects telemetry |
| 21 | GPS permission granted | Yes (e2e) |
| 22 | GPS permission denied | Yes (e2e) |
| 23 | GPS unavailable | Yes (e2e) |
| 24 | Valid coordinate submission | Yes (e2e) |
| 25 | Invalid coordinate rejection | Yes (integration) |
| 26 | Duplicate telemetry handling | Yes (integration) |
| 27 | Out-of-order telemetry rejection | Yes (integration) |
| 28 | GPS accuracy handling | Browser weak-accuracy label and integration accuracy validation |
| 29 | Stale GPS detection | Yes (e2e) |
| 30 | Network disconnection | Yes (e2e) |
| 31 | Real-time reconnection | Yes (e2e, admin socket) |
| 32 | GPS watcher cleanup | Browser: one clearWatch at confirmed trip end |
| 33 | Navigation without duplicate watchers | Browser: one watch through internal page navigation |
| 34 | Driver map marker updates | Browser: accepted GPS updates move the driver marker |
| 35 | Student map marker updates | Yes (e2e) |
| 36 | Admin map marker updates | Yes (e2e) |
| 37 | Next-stop progression | Yes (integration) |
| 38 | ETA unavailable state | Browser: ETA unavailable for a stale or missing fix |
| 39 | Share Live Location action | Browser: Quick Action opens Live Location |
| 40 | Send Update placeholder | Browser: placeholder dialog and keyboard focus |
| 41 | Report Issue | Browser: persisted delay and issue report |
| 42 | My Trips navigation and data | Browser: navigation, active assignment and published timetable |
| 43 | My Bus navigation and data | Browser: assigned bus and unavailable metadata |
| 44 | Live Location page | Browser: map, GPS status and private-link placeholder |
| 45 | Announcements page | Browser: published notice and unread state |
| 46 | Trip History | Browser completed filter and integration history isolation |
| 47 | Settings and theme persistence | Browser: settings and persisted dark theme |
| 48 | Every visible reference control and placeholder | Browser: navigation, dialogs, controls and labelled placeholders |
| 49 | Responsive layouts and accessibility | Browser: eleven viewport checks and automated WCAG checks |
| 50 | Session expiry and logout | Browser: server logout and protected driver navigation. Session expiry is covered by integration. |

## Verification and deployment

See `TEST_REPORT.md` for the release run and `docs/verification/driver-dashboard/` for desktop, phone, light and dark screenshots. Trip Controls sit above the map below 768 px. The desktop retains the map and Current Trip above the three action panels. Driver tracking and the map use the assigned bus and stored route geometry.

## Physical-device acceptance

Use an authorized test assignment on a disposable environment. Follow [the GPS device procedure](GPS_REAL_DEVICE_TEST.md) on Android Chrome and iOS Safari. Verify the first HTTPS permission prompt, denial and restoring permission in Site Settings, several minutes of movement with the screen on, switching driver tabs/pages during a trip, the first valid fix after loss of signal or mobile data, and stopping GPS at trip end. Observe the assigned bus from separate authorized student and administrator sessions. Verify real accuracy outdoors and near buildings. Check what the OS does during screen lock and app switching before promising foreground or background behavior.

Browser tests use controlled geolocation. They verify application behavior with trusted fixtures rather than actual GPS reception or operating-system power management.
