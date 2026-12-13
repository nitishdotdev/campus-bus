# CampusBus field test (physical GPS)

**Status: NOT TESTED.** Nothing in this document has been performed on real devices. Automated tests cannot stand in for
it: they do not move a phone, lose a real network, or test a real operating system's background policy. Record results
in the template at the end. Do not mark anything PASS without a dated, signed-off record.

Production blocks simulated GPS (`ALLOW_SIMULATED_GPS` is refused in production), so every field test uses a real
device, a real vehicle or walk, and the real GPS hardware. Do not create simulated or fake trips in production to
"practise".

## 1. Required accounts, devices and permissions

| Item | Requirement |
|---|---|
| Accounts | One **student**, one **driver** and one **administrator**, all created for this test by an administrator. Do not use the smoke accounts or any real student's account. |
| Driver device | A phone with GPS, a current browser (Chrome or Safari, latest two versions), and a stable data plan. Keep it charged. |
| Observer devices | At least one student phone and one laptop signed in as the administrator, on a different network from the driver. |
| Location permission | Granted to the browser on the driver phone, set to "Allow while using the app" (iOS) or "Allow" (Android). Record the setting. |
| Battery | Battery saver **off** for the first run. A second run with battery saver **on** is part of section 9. |
| Vehicle or route | A real vehicle, or on foot along a real route that the test bus follows. A walk is acceptable for stop and stale tests; a vehicle is needed for speed and accuracy tests. |
| Network | A phone able to switch Wi-Fi and mobile data, or to enable airplane mode for 60 s. |

## 2. Authorized configuration

Set up this test configuration with the administrator account before going to the route. Use a **test** bus and a **test**
route that no students depend on. If that is not possible, the test must be scheduled for a time with no student trips.

1. Create a test route with at least **3 stops** spaced at least 150 m apart. Record each stop's name only, not its
   coordinates in this document.
2. Create a test bus with capacity and status `active`.
3. Assign a driver account to that bus and route. Confirm in the administrator view that the assignment shows as active
   and that the driver is enabled.
4. Confirm the student account is in the same college as the route and bus. A student from another college must not see it.
5. Confirm the configured thresholds on the server: `/api/config` should return `liveMaxAgeS` 15, `staleAfterS` 60,
   `poorAccuracyM` 50, `geofenceRadiusM` 50, and `telemetryIntervalMs` 5000. If any value differs, record the actual
   values and do not proceed until the difference is explained.

## 3. Real GPS movement

**Procedure**
1. On the driver phone, sign in and open the Live Location page.
2. Accept the location prompt. Confirm it is granted (not "Ask every time").
3. Stand still for 60 s, then walk or drive the route at a normal pace.
4. Record the time each stop is passed.

**Expected results**
- Within 30 s of accepting permission, the driver page shows a tracking status of Live, or Weak signal if the sky
  view is poor.
- The student and administrator views move the bus marker along the route within one telemetry interval (about 5 s)
  plus network delay. Note the measured delay.
- The displayed accuracy is consistent with the phone's own reading. Readings worse than 50 m are shown as Weak signal,
  not Live.

**Failure criteria**
- No location after 60 s of clear sky: FAIL.
- The marker jumps to a position more than 200 m from the true position while the vehicle is moving steadily: FAIL.
- The marker stays put while the vehicle moves for more than 30 s, with the driver page still reporting Live: FAIL.
- The bus is shown at (0,0), in the sea, or at any position with no accepted fix: FAIL (invariant 6).

## 4. Synchronisation across roles

**Procedure**
1. With the bus moving, keep the driver, student and administrator views open at the same time.
2. Every 2 minutes, compare the bus position and status across the three views. Note the time of each comparison.
3. Refresh the student view once during the trip and confirm it shows the current position, not an old one.

**Expected results**
- The three views agree within one telemetry interval plus network delay.
- After a refresh, the student and administrator views show the current bus state at once, with no stale marker first.

**Failure criteria**
- Two views disagree for more than 30 s while both are connected and online: FAIL.
- A refreshed view shows a position older than the latest the driver page showed: FAIL.

## 5. Stop progression and arrival detection

**Procedure**
1. Drive or walk past each stop. Note the time you enter the 50 m circle around the stop and the time you leave it.
2. Stay inside the 50 m circle for at least 10 s at one stop, to confirm the 5 s dwell rule.
3. Briefly pass within 50 m of a stop without stopping (under 5 s). Note whether it counts.

**Expected results**
- The next-stop indicator advances to the following stop only after the dwell time (5 s) inside the circle with an
  accuracy of 50 m or better.
- A brief pass (under 5 s) does not advance the stop.
- The next-stop index never moves backwards during the trip.

**Failure criteria**
- The stop advances before the phone enters the circle, or without any fix near the stop: FAIL.
- The stop does not advance after 30 s of dwelling inside the circle with good accuracy: FAIL.
- The stop index goes backwards at any point: FAIL.

## 6. Network interruptions and reconnection

**Procedure**
1. During the trip, switch the driver phone to airplane mode for 60 s, then turn it back on.
2. Repeat with Wi-Fi off and mobile data on, then the reverse.
3. Turn off the student phone's data for 60 s, then restore it.

**Expected results**
- While the driver's connection is down, the driver page shows that tracking is offline or waiting. It does not claim
  Live.
- When the connection returns, positions resume and the views catch up without a page reload. Any fixes captured
  offline are either sent in order or dropped with a visible message; none is silently lost.
- The student view shows Offline while its own connection is down and recovers when it returns.

**Failure criteria**
- The driver page shows Live during a connection outage: FAIL.
- Positions do not resume after the network returns, without a manual refresh: FAIL.
- A duplicate or out-of-order position appears on the map: FAIL (invariant 3).

## 7. Stale location behaviour

**Procedure**
1. Stop the driver's location (close the browser tab, or deny permission for the page) and leave the student view open.
2. Note the time since the last fix. Watch the status change.

**Expected results**
- After about 15 s without a fix, the status changes from Live to Weak signal or Last known.
- After about 60 s, the status is Last known (STALE). The marker does not keep moving as if it were live.
- The student view never shows a bus as Live after its last fix is older than 15 s.

**Failure criteria**
- Status stays Live for more than 20 s after the last fix: FAIL.
- A stale position is presented as the current position without a status label: FAIL.

## 8. Mobile background limitations

Mobile operating systems can pause or throttle a browser tab when the screen turns off or the app goes to the
background. CampusBus cannot prevent this. The test measures how much and whether the person is told.

**Procedure**
1. Start a trip with the driver page in the foreground.
2. Lock the screen for 3 minutes. Unlock and record what the driver page shows.
3. Switch to another app for 3 minutes. Return and record what the page shows.

**Expected results**
- The app either keeps reporting, or the driver page clearly shows that tracking was paused and asks the driver to
  keep the app open. It must not show Live while nothing is being sent.
- After returning to the page, tracking resumes or the driver is asked to restart it.

**Known limitation:** background tracking is not guaranteed on iOS or Android when the screen is locked. Record the
exact device and OS version. Do not describe background tracking as working unless this test shows it.

## 9. Battery saver

Repeat sections 3 and 5 with battery saver on. Record whether location updates slow down or stop, and whether the app
says so. Expected: the app reports degraded tracking rather than silently showing Live.

## 10. Saved routes, schedules and bus chat

**Procedure**
1. Student: save the test route, close the app, reopen it. Confirm it is still saved.
2. Student: view the schedule for the test route. Confirm the departure times match the administrator's configuration.
3. Two test students from the same college: open the active trip's Bus Chat and send one message each.
   Confirm both students receive the messages in the same order.
4. Student from a different college: confirm the test bus, route and chat are not visible.

**Expected results**
- Saved routes persist across sessions. Schedules match configuration. Chat messages arrive on both sides, in order,
  and the other college sees nothing.

**Failure criteria**
- A saved route disappears after reopening, or a student from another college sees the test bus, route or chat: FAIL.

## 11. Trip completion and post-trip consistency

**Procedure**
1. At the last stop, end the trip from the driver page.
2. Immediately check the student and administrator views.
3. Wait 2 minutes, reload each view, and check again.
4. Open the assigned driver's trip history and confirm the completed trip is listed with the right route and bus.
   Select **Read archived trip chat**; confirm both student messages appear and there is no message composer.

**Expected results**
- After ending the trip, every view shows the trip as completed and the bus as no longer tracking. No view keeps moving
  the marker.
- After a reload, the state is the same.
- The trip appears once in history, with the start and end times in Asia/Kolkata.

**Failure criteria**
- A view shows the trip as active after it was ended and a reload confirms the server state: FAIL.
- The completed trip is missing from history, or appears twice: FAIL.
- Any position is recorded after the trip was ended: FAIL.

## 12. Results recording template

Copy this table for each run. Do not paste precise coordinates, names or email addresses. Use stop names, device models
and times.

```
Run ID:             FT-YYYY-MM-DD-nn
Tester:             (name and role)
Date and time (IST):
Release revision:   (from /api/ready, the 'revision' field)
Device / OS / browser (driver):
Device / OS / browser (student):
Device / OS / browser (admin):
Route and bus used: (names only)
Battery saver:      on / off
Network:            (carrier or Wi-Fi name, not the password)

Section  Criterion                       Result (PASS/FAIL/BLOCKED/NOT TESTED)  Evidence / notes
3        GPS permission and movement
3        Marker follows vehicle
4        Views agree within 1 interval
5        Stop advances after 5 s dwell
5        Brief pass does not advance
6        Driver offline shows not Live
6        Recovery after reconnect
7        Stale status after 15 s / 60 s
8        Background behaviour disclosed
9        Battery saver behaviour
10       Saved routes persist
10       Other college cannot see test data
11       Trip completion consistent
11       Trip appears once in history

Measured values (only where asked):
  Telemetry-to-view delay (seconds):
  Time to first Live status (seconds):
  Stop advance delay after entering circle (seconds):

Failures and follow-up (link any issue):

Tester sign-off:
```

## 13. Cleanup after testing

1. End any open trip on the test bus from the driver page, or from the administrator's trip view.
2. Unassign the test driver from the test bus. Confirm the assignment shows as ended.
3. Disable the test bus and the test route, or leave them disabled if they were created only for this test.
4. Ask an administrator to disable the test accounts when testing is finished. Do not delete accounts that have
   trip history.
5. Check that no student-visible list still shows the test bus or route.
6. Record cleanup in the template above. Do not delete production records by hand.

## 14. Go / no-go for this section

The field test is complete only when every criterion in sections 3 to 11 has a recorded result, with evidence, from
a real device. A single FAIL in sections 3, 5, 6 or 11 blocks release of live tracking until it is fixed and retested.
