# CampusBus operations and release checks

## First service

**Platform owner.** After MFA, open Colleges and select an active institution. Check its administrators and public enrollment setting. Only enable public signup after the institution has agreed. Public enrollment is self-declared. For a private college, send the student an invitation through the existing authorized process. Suspension closes access. After reactivation, check enrollment and assignments again.

**College administrator.** Create a bus and a driver, then open Routes. Name the route, enter the starting point, choose a match or select **Choose on map** and click the correct location. Give the pin a short public stop name. Repeat for the ending point and any intermediate stops. Check the order, drag pins to the boarding side if necessary, then save. Add the schedule and assign a driver and bus. Check the fleet setup panel for anything still missing. Use **Filter fleet** to find trips needing attention.

Place search can reuse stops already held by this college. External addresses require [provider configuration](ROUTE_PROVIDERS.md). The public Nominatim service must never receive automatic keystroke queries. A schematic line is only the stop sequence. Confirm road access and safe boarding in person before publishing a service.

**Driver.** While parked, check the assignment, confirm the route and choose the scheduled departure when available. Allow precise location access. Start the trip and check server acceptance separately from the device fix. Leave the tab visible. If sharing stops, park safely before checking permissions and signal. Confirm that completion succeeds before leaving the app.

**Student.** Search using the college name or identifier. If the college is absent, use an invitation or contact the transport office. Choose a route and set the preferred boarding stop. Track the correct bus and check the last update. Timetables are scheduled departures. Predictions depend on accepted GPS, reflect ordered stop distances and have low confidence. Check announcements for changes.

## Diagnosis

- An empty directory is valid when no active college permits public enrollment. A failed request has a retry action. Never relax the transactional signup check.
- Missing street imagery and disconnected live updates have separate causes. Retry route lines after an API failure. A map marker alone does not establish a live trip.
- [Architecture](ARCHITECTURE.md) identifies the live cursor, tenant boundaries, session checks and forecast projection. [Field checklist](GPS_REAL_DEVICE_TEST.md) covers device testing.
- Run `npm test -w server -- test/routeBuilder.integration.test.ts test/routeBuilder.test.ts` with disposable PostgreSQL. From client, run `npx playwright test route-pins route-builder student-enrollment zzzz-four-role-operations --project=chromium --trace off` against the disposable loopback test database. Never pass real accounts or production connections.

## Acceptance and rollback

The Vercel preview proxy and socket build must use only the dedicated campusbus-pr92-ghaziabad.onrender.com service. If that service changes, review both client/api/proxy.js and client/vite.config.ts together. Verify the service revision, allowed origin, preview-only proxy credential and separate database identity before submitting any data. A preview URL alone is insufficient. Verify device GPS on an actual route, provider attribution and rate budgets, and account email delivery separately.

After approval, use the existing release workflow and smoke checks. Check the canonical domain, active sessions, correct college records, socket reconnection, trip progression and stop order. Roll back the client and server together to their previously verified revisions. Revert provider environment changes separately. Check migration compatibility in [release acceptance](RELEASE_ACCEPTANCE.md). Do not roll back stored operational records.
