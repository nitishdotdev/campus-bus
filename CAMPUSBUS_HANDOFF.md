# CampusBus handoff

Branch: `feat/campusbus-map-workflow` (draft PR #19, not merged, not deployed).
Published checkpoint: `e6e27d6` (pushed to origin).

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

## Test results (last run)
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

## Next actionable task
Driver notification UI (remaining task 1).
