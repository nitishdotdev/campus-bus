# CampusBus release acceptance

This checklist is the release decision record. It consolidates the seven dashboard
phases, the Super Admin parent, and the overnight release brief. Record an exact
candidate SHA, dated receipts and the environment for every gate. A passing older
revision is evidence, not clearance for a different revision.

**Decision: NO-GO for immediate production merge (Engineering RC Ready for Draft PR Review).**
As of 2026-12-22 (`release/campusbus-prod-readiness`, based on PR #91 `1f80998` and PR #90 `571cecc` above `main` `2e81f44`), local engineering, security hardening, migration `042_eta_least_privilege_and_perf.sql`, recovery drill (44/44 tables), 200-stop ETA/bandwidth benchmarks (all warm/advance p95 `5.73–13.19 ms`, bytes down `66.8–78.0%`), Chromium E2E, and 3× sign-in stability checks pass (see [TEST_REPORT.md](../TEST_REPORT.md)). Production merge and deployment remain **NO-GO** until:

1. Hosted CI (`verify`, `browsers (firefox)`, `browsers (webkit)`), `CodeQL`, and Vercel Preview pass on the exact pushed release-candidate SHA.
2. `PASSWORD_RECOVERY_KEY` (dedicated 32+ char secret) is set on Render production before cutover if transactional email is enabled (fail-closed `503 PASSWORD_RECOVERY_NOT_CONFIGURED` otherwise).
3. Matching Render/Vercel `API_PROXY_SECRET`, Neon TLS/pooling budget (`DATABASE_POOL_MAX`), and rollback compatibility are confirmed by an operator with Render/Neon access.
4. Physical-device mobile GPS field testing (`docs/GPS_REAL_DEVICE_TEST.md`) is completed or explicitly accepted as a post-launch pilot gate.
5. Explicit final user approval is granted to merge and deploy to production.

Do not use temporary integration PRs (#36) as merge vehicles.

## Traceability and gates

| Requirement | Implementation and evidence | Current gate |
| --- | --- | --- |
| Student registration, college eligibility, profile/navigation, buses, schedules, saved routes, chat, announcements | PRs #30 and #34; four-role workflow, signup, fleet reconciliation and role-specific suites | Dashboard baseline PASS; hosted first-time enrollment and real email delivery not verified |
| Driver assignment and acknowledgement, trip lifecycle, mobile navigation, GPS and reconnect | PRs #29 and #35; four-role and three-role workflows plus telemetry/reconnect specs | Dashboard baseline PASS with isolated simulated movement; background/locked-screen behavior on real devices BLOCKED pending pilot |
| College Admin routes/stops, assignments, buses, archives/restoration, alerts and settings | PRs #31, #32 and #33; route-builder, archival/concurrency, admin settings and active-trip guards | Dashboard baseline PASS in isolation; configured geocoding and road-routing providers not verified |
| Platform Admin MFA/recovery, lifecycle, scoped account actions and audit | PR #28; platform authentication, account and four-role workflows | Isolated baseline PASS; designated hosted account and production recovery rehearsal BLOCKED |
| Transport accuracy, multiple colleges, cross-role access and realtime | Tenant-owned schema, server-side authorization, ticketed sockets, reconnect snapshots and freshness states | Isolated acceptance PASS for tested cases; hosted WSS, secure session persistence and target origin still need acceptance |
| Dependency/security, abuse prevention, cookies and headers | Dependency audit and built source-map checks; auth/CSRF, role and socket regressions | Audit baseline PASS; complete source/history secret and targeted production configuration review remains open |
| Integrity, migration and recovery | Additive 026–028, PostgreSQL CI and restoration drill | Isolated baseline PASS; verify backup and non-destructive rollout/recovery against the intended target before promotion |
| Responsive UI, contrast, navigation, keyboard and touch | Existing viewport and accessibility specs, fleet selection cases | Automated baseline PASS for covered cases; wider manual viewport/device and WCAG review remains open |
| Public routes and public error routing | Built public pages and public navigation; Vercel routes; release smoke script | Current production FAIL: unknown public routes return HTTP 200. The pre-FAQ launch draft passed true HTTP 404 in protected Preview at `5204c4b`; repeat on final candidate |
| Privacy, terms, conduct and contact/grievance | Existing policies and help surface; check against runtime data inventory | BLOCKED until ownership/contact, retention, operational responsibilities and final policy wording are confirmed |
| Cookie preferences and analytics | Inventory essential cookies and browser storage; do not load optional providers without recorded consent | Not yet verified as a complete consent/analytics gate |
| Public discoverability and performance | Canonicals, metadata, robots and sitemap baseline; verify rendered HTML, structured data, previews and performance after functionality | Incomplete; no indexing, analytics, rich-result, or field performance claims |
| Exact ready-to-merge release candidate and live production smoke | GitHub CI, isolated protected Vercel + Render + Neon, read-only production checks and designated test accounts | BLOCKED until the same final build passes all essential gates |

### Dashboard integration baseline

- [PR #36](https://github.com/nitishdotdev/campus-bus/pull/36) at
  `6d2aea63baea7f074676e80ff107d590f343a040`: [GitHub CI](https://github.com/nitishdotdev/campus-bus/actions/runs/48846853022)
  reported 156 tests in each of Chromium, Firefox and WebKit, 442 server tests,
  47 shared tests and three separate sign-in runs of six. It includes the four-role
  flow, map overlap picker, and preserved marker-node identity assertion. These are
  application regression results, not live provider or device results.
- The historical production revision observed on Render is `803ebc0d56584ed06a59b652ecddff0a0c2b96f1`.
  The hosted frontend preview build reported ready for `6d2aea63`, but the live Render
  staging service was `0e00becf34392ce1f264a232d21ec02cd9c0eab9`.
  A ready frontend build does not verify a matching staging API or database.
- Existing no-force dependency order: #30 and #29 independently, #28 → #31 → #32 →
  #34 → #35, with #33 after #32. Recheck the protected main gate, eventual merge
  commit, deploy triggers and reviewed launch patch before any merge.

### Highest implementation and operating risks

1. **Hosted deployment binding drift.** The preview frontend can build without the
   matching isolated backend; bind and test the exact release revision and WSS origin.
2. **Mobile GPS lifecycle.** Browser backgrounding, locking and data loss can interrupt
   sampling; retain truthful stale/offline states and use the real-device field checklist.
3. **Institutional onboarding dependencies.** Valid backend token flows do not verify
   provider delivery, actual account recovery or a designated hosted platform account.
4. **Cross-version archival during rollback.** Do not roll back to an archive-unaware API
   once archival writes begin; earlier code can make archived assets operational again.
5. **Launch/legal surface gaps.** Public error semantics, operational disclosures,
   owner-approved grievance and retention details, and any optional tracking need
   separate verification, not a generic compliance claim.

Keep ordinary release testing in the dedicated staging data plane. Live checks must
not modify real college records. Do not disable protective controls to make smoke pass.
