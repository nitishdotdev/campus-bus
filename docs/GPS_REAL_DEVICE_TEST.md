# Real-device GPS test procedure

**Status: NOT EXECUTED.** This document is the procedure for a physical test. No real-device GPS test was performed for this release. The simulated-GPS browser tests (see `TEST_REPORT.md`) do not replace this test.

When the test is run, record the actual results in the "Results" section at the end, with the date, device, browser, operator and observed values. Do not fill in expected values as if they were observed.

The extended field checklist, with per-role steps and a results template, is in [FIELD_TEST.md](FIELD_TEST.md).

## Purpose

Confirm that a driver's phone on a real road, in a real bus:

1. Grants location permission and produces fixes.
2. Sends accepted samples to the server at about the configured interval.
3. Moves the bus marker on a student's and an administrator's screen at the correct place.
4. Shows accurate freshness states (LIVE, Weak signal, Last known, Offline) during a real signal loss.
5. Advances stops on a real route with the 50 m geofence and 5 s dwell.
6. Ends the trip cleanly and stops live status.

## Prerequisites

- A deployed or LAN-reachable instance served over **HTTPS** (browsers refuse geolocation on plain HTTP except `localhost`). A LAN test needs a trusted certificate on the device, or use a tunnel that provides HTTPS.
- A driver account provisioned by an administrator (not a demo account).
- At least one test bus assigned to that driver and to a route with real stop coordinates. Replace placeholder data first.
- Three devices or windows: the driver's phone, a student's browser, and an administrator's browser. A second observer on foot or in a second vehicle is useful for checking position.
- Phone settings: precise location on; battery saver off for the test; screen kept on for the trip.
- A way to log times (a paper log or a spreadsheet).

### Pre-test setup for RKGIT, Ghaziabad (protected preview)

1. **Protected preview URL (PR #92):** Vercel builds `release/campusbus-prod-readiness` at its protected branch alias (`campus-bus-yjtp-git-release-campus-20ee91-nitishsolves-projects.vercel.app`, SSO-protected).
2. **Backend blocker (verify before field day):** On 2026-12-22, `https://campus-bus-isolated-release-preview.onrender.com/api/ready` returned Render `HTTP 502` (`x-render-routing: no-deploy`), and PR #92 has no branch-scoped Vercel preview env vars yet. Before running field tests on phones, an operator must deploy the PR #92 SHA to an isolated Render preview service with its own Neon branch/database, set branch-scoped Vercel Preview variables (`CAMPUSBUS_BACKEND_ORIGIN`, `VITE_SOCKET_URL`, `API_PROXY_SECRET`, `VITE_FIELD_SURVEY=true`), add that branch alias to `client/vercel.json` CSP, and rebuild the preview. Never point a preview at production.
3. **Isolated test accounts (one per role):** provision fresh test accounts inside the isolated preview college (Student, Driver, College Admin, Super Admin). Never use real student accounts or production data.
4. **Replace placeholder UNVERIFIED stops with real surveyed coordinates:** with `VITE_FIELD_SURVEY=true` on the preview build, open **College Admin → Routes & Stops** (either **Create route** or the existing-route editor) on a phone standing outdoors at each RKGIT stop, tap **Capture stop GPS** (requires `≤ 20 m` accuracy and `≤ 10 s` age; displays exact `±X m` and age if rejected), inspect the map pin, tap **Confirm stop coordinates**, and tap **Save stops**.
5. **Known mobile runtime behaviors to observe:**
   - **Adaptive GPS cadence (`driverCadence.ts`):** sends faster while moving (down to ~5 s) and backs off up to ~15 s when stationary, on low battery, or on slow (`2g`) connections.
   - **Single-tab GPS ownership (`driverGpsOwner.ts`):** if two tabs open for the same driver session, the second tab enters standby instead of duplicating GPS streams. Keep one foreground tab active.

## Procedure

### A. Permission and first fix

1. On the driver's phone, open the app and sign in.
2. Open the driver screen. Confirm the assigned bus, route and trip controls.
3. Tap **Start trip**. Accept the browser location prompt.
4. Record: time of the prompt, the choice made, and the time the first fix appeared.
5. Record the accuracy shown. Expected: a number in metres. Record the observed value.
6. On the administrator's fleet screen, confirm the bus shows a trip and a position within the accuracy circle of the phone.

### B. Movement and marker

7. Drive the route (or walk it with the phone in the bus, if driving is not permitted). Keep the screen on.
8. On the student's route page, confirm the marker moves along the road and that the map zoom does not reset.
9. Record the time between driver samples, using the driver's telemetry panel "last update" time and the student's "last update" time. Record whether they agree within a few seconds.
10. Note any place where the marker is visibly off the road, and the accuracy reported at that time.

### C. Stop progression

11. As the bus passes each stop, record the time it enters the 50 m radius and the time the next-stop name changes.
12. Confirm the stop advances only after the bus has stayed inside the radius for the dwell time, and never moves backwards.
13. Note any stop that was skipped or advanced early, with the accuracy at the time.

### D. Connectivity and freshness

14. While parked, pause mobile data long enough to exceed the configured stale threshold (about 75 s at the 60 s default), then restore it.
15. On the student's screen, record the actual change from Live to stale or last known, then recovery to Live. Weak signal may occur when accuracy is poor; it is not a required step in a network interruption.
16. Confirm the driver's screen shows a retry state, then recovers without a manual reload.
17. Reload the driver's browser mid-trip. Confirm the trip and last sequence number resume and no duplicate samples are shown as accepted.

### E. End of trip

18. Tap **End trip** on the driver's phone.
19. Confirm the student's marker leaves the live state and that the status reads Scheduled or no longer live.
20. Confirm that further samples from the phone (if the browser keeps running) are rejected with a visible error on the driver's screen.

### F. Permission denied and unavailable

21. Repeat the start with location denied. Confirm a clear message with the recovery step.
22. Turn off location services at the OS level and repeat. Confirm the message and that no position is sent.

## Acceptance criteria

The test passes only if all of the following are observed and recorded:

- [ ] First accepted fix within 30 s of starting, in open sky
- [ ] Marker follows the road within the reported accuracy most of the time
- [ ] Student and admin views agree on position within one update interval
- [ ] Status transitions in steps 15 and 16 match the thresholds (LIVE ≤ 15 s, STALE > 60 s)
- [ ] Stops advance in order, after dwell, with no backward movement
- [ ] Trip end removes live status and rejects further samples
- [ ] Permission-denied and location-off states show clear messages

## Safety

- The driver must not operate the phone while driving. Start and end the trip while stopped, or have a second person operate the phone.
- Do not record students or other passengers. Location data is collected from the driver's device only.
- Delete any test samples that are not needed after the test, following the retention policy.

## Results

| Field | Value |
|---|---|
| Date | NOT RECORDED |
| Operator | NOT RECORDED |
| Device and OS | NOT RECORDED |
| Browser and version | NOT RECORDED |
| Server build and commit | NOT RECORDED |
| Route and stops used (real?) | NOT RECORDED |
| Result | **NOT EXECUTED** |


## What the browser tests cover, and what they do not

Automated browser tests (`client/e2e/operations.spec.ts`) replace `navigator.geolocation` with a scripted fake. They verify the application's handling of the browser's answers, not the phone's behaviour.

| Behaviour | Automated (browser, mocked GPS) | Requires a phone |
|---|---|---|
| Permission denied shows a blocked state | Yes (existing test) | Yes, with the real permission prompt |
| Position unavailable shows its own state and the trip stays active | Yes | Yes, in a real dead zone |
| Reload mid-trip resumes the same trip and keeps sending | Yes | Yes |
| Network loss shows Offline and sending resumes | Yes (network emulated) | Yes, with real mobile data drop |
| Live link on the admin page pauses and reconnects | Yes (socket closed by the test) | Not needed |
| Moving marker and stale recovery | Yes (existing test, fixed fixes) | Yes, on a moving vehicle |
| Screen lock, app switch, background tab | **No** | **Yes** |
| Real accuracy values, jitter and sky view | **No** | **Yes** |

## Browser limitations to record in the field

- **Screen lock.** On iOS Safari and most Android browsers, location updates pause when the screen locks or the page is backgrounded. The driver page warns about this. Expect gaps; the bus shows as stale, not moving.
- **Switching apps.** Opening another app can suspend the page. The trip stays active on the server, and the page resumes sending when it is visible again. Verify this on each target phone.
- **Battery saver.** Power-saving modes can throttle or stop location. Ask drivers to disable it for the browser during the trip.
- **Permission.** Each browser stores the choice per site. A driver who denied location must allow it in site settings and end and restart the trip.
- **Accuracy.** Indoor or dense-building fixes are weak (over 50 m). The server rejects fixes it considers too inaccurate for stop progress.

## Manual checklist for staging (record results in TEST_REPORT.md)

Run on the staging HTTPS origin with at least two phones: one Android, one iPhone. Record device, OS, browser, date and time.

1. Sign in as the driver. Start a trip. Confirm the Permission and GPS accuracy fields update within 30 seconds.
2. Walk 200 m. Confirm the bus marker moves on a student's phone and on an admin's laptop within 20 seconds.
3. Stand still for 2 minutes. Confirm the marker does not drift more than the reported accuracy.
4. Lock the driver's screen for 60 seconds, then unlock. Record how long "Last GPS fix" took to recover. Record whether the trip stayed active.
5. Turn off mobile data for 60 seconds, then on. Confirm "Offline" appears, then sending resumes without a reload.
6. Reload the driver page during the trip. Confirm the same trip continues.
7. Deny location in browser settings, then start a new trip. Confirm the blocked state is clear.
8. End the trip. Confirm the bus shows as not on a trip and that further samples are refused.
9. Note any step that did not behave as described and attach screenshots. Do not mark this checklist complete until every step has a result.


## Measuring real ETA error on Android and iOS

1. Use Android Chrome and iPhone Safari on approved isolated HTTPS test deployments. Record the exact candidate commit, frontend and backend revisions, OS/browser version, and configured update/freshness thresholds before starting. If the preview has no isolated API or matching release, mark this candidate test **blocked**; a production run on an older commit does not verify the candidate.
2. Use a permitted route with at least two measured stops. With separate test sessions, observe Driver, Student, College Admin, and authorized Super Admin views. Use a second test college with a separate test user for isolation, never real passenger data. Only a passenger or stationary operator may handle the phone.
3. Agree on what counts as arrival (for example, the first moment the vehicle stops at the designated marker). An observer logs that time independently, using clocks synchronized before the trip. At one pre-agreed checkpoint per stop (for example, 1–2 minutes out), record the time and displayed ETA/confidence or **unavailable**. Do not substitute zero for a missing forecast. Repeat in both OS/browser combinations and include stationary, weak-accuracy, interrupted-network, screen-lock, and permission-denied/recovery cases. Background tracking is not assumed.
4. Compute signed error as `actual arrival time − (prediction time + predicted seconds)`; positive means the vehicle arrived later than predicted. Record absolute error and show coverage separately: number of displayed usable forecasts, unavailable/stale counts, and median absolute error among usable forecasts. A small pilot does not establish an accuracy SLA or actual traffic awareness.
5. Confirm stale or low-quality fixes do not stay labelled Live, an expired forecast disappears, stop progression is ordered, a reconnect uses current trip state, the other college sees no route/GPS data, and trip end clears Live. Block release for incorrect isolation, a false Live state, unsafe stop advancement, or broken reconnect. Keep any route logs in a private fixture record; do not share precise locations, identifiers, or unredacted screenshots in chat.

`candidate SHA | OS and browser | stop label | prediction time IST | ETA seconds/confidence | observed arrival time IST | signed/absolute seconds | live/stale/recovery | pass/fail/blocked`
