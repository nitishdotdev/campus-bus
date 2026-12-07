# Pre-launch edge-case coverage ledger

Use this with the exact candidate results at the top of TEST_REPORT.md. A file
or test name identifies scope, not a new pass on its own. “Partial” or “Open”
does not count toward release acceptance. No simulated GPS check stands in for
the real-device pilot. Negative security checks here are control assertions,
not instructions for exploiting a deployment.

| # | User scenario | Automated coverage / gap |
|---:|---|---|
| 1 | Duplicate registration | PostgreSQL integration asserts conflict; user-visible duplicate-form state not dedicated. Partial. |
| 2 | Missing required fields in every form | Registration API checks field details; auth browser suite covers forms. Not every dashboard form. Partial. |
| 3 | Repeated incorrect passwords | PostgreSQL integration asserts lockout; normal sign-in errors in auth E2E. |
| 4 | Multiple password recovery requests | Admin-mediated issue/reissue tests and revocation; no public/email reset endpoints. |
| 5 | Expired/consumed recovery | Candidate PostgreSQL tests enforce expiry and single use of a temporary credential; no link flow. |
| 6 | Protected pages while logged out | Browser auth and normal protected-route tests. |
| 7 | Logout and browser back | Browser logout/session coverage; native history/back semantics not exhaustively qualified. Partial. |
| 8 | Unsupported upload | N/A: no CampusBus upload workflow in reviewed release. |
| 9 | Oversize upload | N/A: no CampusBus upload workflow in reviewed release. |
| 10 | Overlong input in every applicable form | Selected strict schemas and search limits covered; complete form-by-form browser checklist open. |
| 11 | Duplicate consequential actions | PostgreSQL concurrent trip start and password rotation; not every mutation. No payment workflow. Partial. |
| 12 | Reload during mutation | Driver mid-trip resume covered, not reload during all pending writes. Partial. |
| 13 | Slow connection | Public lab figures not a simulated slow-network matrix. Open. |
| 14 | Disconnect during operation | Live fallback and reconnect tested; persistent mutations under network interruption not fully covered. Partial. |
| 15 | Small-screen on every page | Multiple viewports and key admin/student/public checks; remaining pages and physical mobile hardware open. |
| 16 | Keyboard-only | Auth and selected controls; not a complete keyboard/screen-reader journey. Partial. |
| 17 | Images disabled | Custom 404 has text and nav without assets; rest of application open. |
| 18 | Missing/malformed URLs | Config contract tests and public E2E; HTTP 404 still requires provider preview. Partial. |
| 19 | Every empty state | Admin, fleet and student coverage; report, chat and uncommon combinations incomplete. |
| 20 | Operational/registration/reset/payment email | N/A for the reviewed app's paid/email delivery flows; recovery is institutional. The external privacy-request contact path has not been exercised end to end. |
| 21 | Errors captured in monitoring | Backend structured errors and correlation; external exception recipient/alert delivery not verified. Partial. |
| 22 | Sensitive values in consoles/logs | Selected response and logger controls, build/history pattern scan. Not a production log or all browser-console review. Partial. |
| 23 | Revocation after lifecycle events | PostgreSQL/session/logout/recovery/deactivation covers selected cases; institutional deletion intake and membership lifecycle need qualification. Partial. |
| 24 | Chromium, Firefox, WebKit | Optional three-engine harness. See exact run results; real-device browsers still open. |
| 25 | College/role boundaries | Scoped integration over distinct colleges, roles and sockets; not every object/table/action or an independent penetration audit. Partial. |

## Transportation workflows

| Area | Existing executable coverage | Remaining acceptance |
|---|---|---|
| College isolation | Integration exercises same-identifying-code tenancy, invite binding, college-scoped reads/writes/sockets, driver ownership and scoped chat. | Catalog all exact overlapping-code, cross-college cache, notification, aggregate, chat and administrative scenarios. |
| Trip consistency | Simultaneous start, assigned driver, cancellation, active bus disable and trip end paths. | Targeted active reassignment, route changes and concurrent admin edits; archived chat lifecycle and cancelled-trip live UX. |
| Saved routes and stops | Saved routes and boarding preferences are exercised in student/dashboard and service code. | Removed preferred stop, disabled saved route and multiple-approaching-stop combinations still need dedicated acceptance. |
| GPS and occupancy | Shared coordinate, ordering, plausibility, freshness and stop logic; integration checks invalid position, low accuracy, repeated/out-of-order sequence, occupancy and trip ownership. Browser geolocation is simulated. | Physical permissions denied/revoked, speed missing/invalid and occupancy boundary complete UI matrix, persistence/restart with real trip and on-road signal changes. |
| Empty operations | Browser checks empty fleet, trips and student states separately from failed first fleet load. | No routes, no assigned driver, no schedules/saved routes/announcements/eligible chat as isolated scenarios across all environments. |
| Realtime resilience | Browser mocks and existing normal trip/reconnect journey; expired-session flow clears protected UI. | Missed-event recovery under real multi-college load, map provider outage, restart/database loss with state continuity and active-session deploy qualification. |

For each remaining row, use disposable test accounts and data, capture the
fixture/setup, expected result, actual result, and retest after the fix.
Do not mark unexecuted permutations or production-only behavior as passed.
