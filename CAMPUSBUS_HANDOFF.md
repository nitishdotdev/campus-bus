# CampusBus handoff

Branch: `feat/campusbus-map-workflow` (draft PR #19, not merged, not deployed).
Published checkpoint: the commit that adds the driver notification UI (see `git log -1`); previous checkpoint `517ab51`.

## Completed
- Map fixes (commit a11cfc8): OSM tile Referer under production policy, ResizeObserver,
  first-valid-point start (no hard-coded campus coordinates), route colours and legend,
  empty states. Regression spec `client/e2e/map-rendering.spec.ts`.
- Persistent driver assignment notifications (commit 0967179): migration
  `016_driver_notifications.sql`, service `server/src/services/driverNotifications.ts`,
  driver routes `/api/driver/notifications` (list, read, read-all), admin assignment locking,
  revocation recording. Tests: `server/test/assignment-notifications.test.ts`.
- Student explicit bus selection (commit e6e27d6): no automatic first-bus choice; prompt
  "Select a bus to start tracking"; remembered choice validated against the live list;
  "Choose another bus"; unavailable-location notice without fabricated position or ETA.

- Driver assignment notification UI: list with unread count, Mark as read, Mark all as read,
  View current assignment (only while the assignment is active), loading/error/empty states,
  refresh on assignment events and when back online. Spec: `client/e2e/zz-driver-notifications.spec.ts`
  (revokes and restores driver1's assignment; restores in `finally`).

## Test results (last run)
- Chromium: zz-driver-release and zz-driver-notifications 5/5 pass.
- Lint and typecheck: pass after e6e27d6.
- Chromium focused e2e (campusbus, map-rendering, student-responsive): 13/13 pass.
- Server 238/238 and shared 33/33 at 0967179 (notification milestone).
- Full three-browser CI and recovery drill: not yet run on the final head.

## Remaining tasks
1. Driver and admin notification UI (list, unread state, view-current-assignment link,
   refresh on assignment:assigned and assignment:released).
2. Dedicated driver and admin error states (section 5) and verification of existing states.
3. New Playwright specs for section 8: no auto-selection, explicit selection, remembered
   valid and invalid selection, switching, admin assignment, driver notification offline and
   real-time, duplicate prevention, cross-college rejection, cross-dashboard consistency,
   stop progression, trip completion sync.
4. Security verification for changed functionality (section 7), including the
   proxy-enforcement evidence discrepancy.
5. Update TEST_REPORT.md with final counts.
6. Full CI on the final head (Chromium, Firefox, WebKit, shared, server, lint, typecheck,
   build, recovery drill, audits). Update PR #19 with exact head SHA and evidence.
7. Production release only after all gates pass and merge uses a head-SHA guard.

## Blockers and external limits
- Sandbox egress returns 403 for tile.openstreetmap.org: real tile responses cannot be verified here.
- Physical-device GPS cannot be tested here.
- Render and Vercel production dashboards and authenticated production checks are not verified here.
- Firefox and WebKit results come from CI only.
- Owner steps: open the preview on a phone with GPS, confirm tiles load, confirm Render and
  Vercel deploy logs after merge.

## Checkpoint: integrated three-role workflow (on top of the synchronization checkpoint above)
- New spec `client/e2e/zz-integrated-workflow.spec.ts` with helpers in `client/e2e/support/trip.ts`:
  admin ends and reassigns driver1's bus, driver receives the notification without a reload, student
  explicitly selects the bus, driver starts a trip and walks GPS, markers move on all three maps,
  stops advance, trip ends, cancellation clears the driver and student views. Restores the seeded assignment.
- Defects fixed here:
  1. Driver socket closed while the driver had no bus, so `assignment:assigned` never arrived.
     Fix: `useAssignmentEvents()` (client/src/lib/live.ts) keeps the shared connection open for a driver.
  2. Student's selected bus was dropped on cancellation, but the "no longer on this route" notice was lost:
     the live panel was keyed on the remembered choice, so clearing that choice remounted the panel.
     Fix: the panel key now depends only on the route and the URL's bus.
- Not yet covered: `bus:removed` for bus disable and route disable is handled by the synchronization
  checkpoint's server changes; no browser test exercises those paths.

## Test results (integrated checkpoint)
- Chromium: campusbus, map-rendering, zz-driver-notifications, zz-driver-release, zz-integrated-workflow: 18/18 pass.
- Lint and typecheck pass.

## Next actionable task
Phase 2 error-state review (admin, driver and student), then the Phase 3 security checks. Browser tests for
bus disable and route disable removal.

## Checkpoint: student and fleet synchronization after assignment changes (local commit on this branch)
- Semantics: `bus_live.route_id` is the route of the bus's live assignment. It is set by admin assignment and copied by trip start, so ending an assignment now clears it (`server/src/services/liveAssignment.ts`).
- Revocation (`PATCH /api/admin/assignments/:id`) no longer refuses an active trip. It ends the trip (record kept), clears the live route and stops GPS acceptance (trip not active). Telemetry then returns `TRIP_NOT_ACTIVE`.
- Driver disable, bus disable (already refused with an active trip) and route disable clear the live route of the buses they release.
- Ordinary trip completion keeps the assignment and the live route. The bus can start a new trip.
- Old-route sync: a route change publishes `bus:removed` (scoped, no new-route data) to the previous route's room, and `bus:update` to the new one.
- Students join `college:<id>:students` and receive `fleet:invalidated` (no data) after admin fleet changes, and refetch. 10 s polling stays as recovery.
- Client: `LiveBusView` in `shared/src/liveView.ts` holds the ordering rules (tombstones, per-bus event checkpoints). `useLiveBuses` uses it. `useAccessibleFleet` refetches on invalidation.
- Tests: `server/test/live-assignment-sync.test.ts` (10 tests; 9 fail against the previous server code). `shared/test/liveView.test.ts` (14 tests).
- Results: shared 47/47, server 248/248, lint, typecheck and client build pass. Playwright browsers cannot be downloaded in this sandbox; browser specs still need CI.
- Not done yet: Playwright spec for the student sync path; integrated three-role E2E; Phase 2 error states; Phase 3 security checks; full CI on the final head.

## Checkpoint: marker DOM stability (commit 671905359f16a1975e13844e8b4d0458d6d39936)
- Cause: Leaflet `setIcon` reuses the outer `.leaflet-marker-icon` but rebuilds its children, so every status or
  selection change replaced the `.bus-marker` element under the pointer. Also the outer `title` never updated after creation.
- Fix: `client/src/components/admin/FleetMap.tsx` (`restyleMarker`) and `client/src/components/LiveMap.tsx`
  (`restyleBusMarker`) update class names, label text, `title` and `options.title` in place. `setIcon` is only a
  fallback when the marker structure is missing.
- Removed the temporary WebKit diagnostics from `client/e2e/zz-integrated-workflow.spec.ts`; the spec is identical to 8532701.
- Checks run in the sandbox: `npm run typecheck` (server, client, e2e) pass; eslint on changed files passes.
- Not run here: Playwright. The sandbox cannot download browsers (CDN unreachable). A DOM-stability regression test
  is still required, and the Chromium, Firefox and WebKit CI results on this SHA are the evidence for the WebKit popup issue.
- Publication: the sandbox has no GitHub push credentials. Bundle and patch exported instead; remote head was 3b553af at export.
