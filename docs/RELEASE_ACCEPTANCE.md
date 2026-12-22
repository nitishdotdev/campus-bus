# CampusBus release acceptance

This checklist is the release decision record. It consolidates the seven dashboard
phases, the Super Admin parent, and the overnight release brief. Record an exact
candidate SHA, dated receipts and the environment for every gate. A passing older
revision is evidence, not clearance for a different revision.

**Decision: NO-GO for production release (Engineering milestone on PR #92; external/architectural blockers remain).**
As of 2026-12-22 (`release/campusbus-prod-readiness`, PR #92; incorporates PR #90 `571cecc` and PR #91 `1f80998` above `main` `2e81f44`). See [TEST_REPORT.md](../TEST_REPORT.md) and [BACKEND_MEMORY_AND_ARCHITECTURE.md](BACKEND_MEMORY_AND_ARCHITECTURE.md) for raw evidence.

### PR 92 follow-up

Migration 043 and the transfer action now retire a verified membership and create a new one while retaining history. Migration 044 and the runtime grants separate the database logins. See the latest local evidence in TEST_REPORT.md and the PR ledger for hosted checks. Require a verified isolated deployment, account provisioning, real-device journey, production backup and operator approval before release.

### Historical eight-axis release readiness verdict at 52fb9b2

| Axis | Target | Measured result | Evidence | Status |
| --- | --- | --- | --- | --- |
| **Functional** | All 4 dashboards work end-to-end; no fake/broken controls | All routes match nav 1:1; 3 P1 & 3 P2 audit issues fixed; `hub.ts` stale subscribe/unsubscribe room-eviction race (caught by CI `51006503970` trace) fixed with `hub-subscribe-race.test.ts` (2/2) + re-running full CI on final SHA | `TEST_REPORT.md`, `hub-subscribe-race.test.ts` | **PASS (pending final CI SHA)** |
| **Architecture** | Single-process consolidation; Go-native feasibility assessed | 1 Node 22 process (`651 ms` startup); Go 1.24 probe (`23 ms`, `6.29 MiB`); rewrite deferred (no blocker; preserves `@campusbus/shared` TS invariants) | `docs/BACKEND_MEMORY_AND_ARCHITECTURE.md` | **PASS** |
| **Performance** | Peak RAM ≤ 400 MiB; 200-stop ETA p95 < 20 ms; bytes ≤ baseline | Peak **167.34 MiB RSS / 147.62 MiB PSS** (2.39× below cap); all warm/advance ETA p95 **5.43–11.66 ms**; wire bytes **−66.8% to −78.0%**; `studentFleetRows` **18.2×** faster p50 | `TEST_REPORT.md`, `bench-memory.mjs`, `bench-eta.ts` | **PASS** |
| **Security** | 0 critical/high vulns; CodeQL; MFA lockout; `PASSWORD_RECOVERY_KEY`; WS limits | 0 critical/high audit findings; `npm audit` 0 vulns; CodeQL default setup active & **passed on `027efcd`** (run `51006492732`; re-running on final SHA; alerts API `403` for token) | `docs/SECURITY_AUDIT.md`, `release-hardening.test.ts`, GitHub API | **PARTIAL (CodeQL alerts API 403)** |
| **Database** | Migration `042` lock/rollback/abuse safe; 3-tier DB roles; identity transfers | Mig `042`: **430 ms** on 50k arrivals + 10k audits (`11 ms` SELECT, `8 ms` INSERT); 11/11 `SECURITY DEFINER` + zero-`public.*`-grant checks PASS; recovery **44/44 tables**. **Gaps:** separate Neon runtime/platform credentials & global identity/campus-membership transfer schema **not implemented** | `release-hardening.test.ts`, `verify:recovery`, `BACKEND_MEMORY_AND_ARCHITECTURE.md` | **BLOCKED (3-tier Neon creds & membership transfers pending)** |
| **Infrastructure** | Matching FE/BE SHA, TLS, `API_PROXY_SECRET`, `PASSWORD_RECOVERY_KEY`, 404, preview backend | Prod FE `mycampusbus.vercel.app` `/` 200 + unknown route **404** + headers OK. Prod BE `campus-bus-klef.onrender.com` awake on `2e81f44` (`API_PROXY_SECRET` parity confirmed via proxied `/api/config` 200; direct 503), sleeps on free tier. Preview BE `campus-bus-isolated-release-preview.onrender.com` returns `502 no-deploy`. No Render/Neon creds in VM. | Live `curl` probes, Vercel MCP | **BLOCKED (Render/Neon access, `PASSWORD_RECOVERY_KEY`, preview BE down)** |
| **Physical GPS** | Real Android/iOS field test around RKGIT, Ghaziabad with surveyed stops | `StopSurvey` enabled in both route builders (`VITE_FIELD_SURVEY=true`), diagnostic errors + 5 s skew added; physical phones + preview backend not yet run | `docs/GPS_REAL_DEVICE_TEST.md` | **BLOCKED (physical test NOT EXECUTED)** |
| **Production release** | All axes PASS + explicit approval | External Render/Neon, CodeQL alerts review, 3-tier DB/identity gaps, physical GPS, and user approval pending | This document | **NO-GO** |

### Shortest manual actions required from operator

1. **Render & Neon:** confirm `DATABASE_POOL_MAX=10`, verified TLS, pre-migration backup, and set dedicated **`PASSWORD_RECOVERY_KEY`** (32+ chars) on Render production before cutover. Confirm whether to provision separate `migration_owner` / `tenant_runtime` / `platform_runtime` Neon roles now or defer.
2. **Protected preview for RKGIT physical testing:** deploy PR #92 SHA to an isolated Render preview service with its own Neon DB, add branch-scoped Vercel Preview env vars (`CAMPUSBUS_BACKEND_ORIGIN`, `VITE_SOCKET_URL`, `API_PROXY_SECRET`, `VITE_FIELD_SURVEY=true`), update `client/vercel.json` CSP with the branch alias, rebuild preview, and execute [`GPS_REAL_DEVICE_TEST.md`](GPS_REAL_DEVICE_TEST.md).
3. **CodeQL alerts:** inspect GitHub Security → Code scanning (token returned HTTP `403` for alerts API) and confirm zero open high/critical alerts on PR #92's final SHA.
4. **Release decision:** confirm whether global identity / campus-membership transfer is deferred to a post-launch epic, confirm PR #92 supersedes PR #90/#91 (do not merge #90/#91 separately), and explicitly approve any production merge/deploy.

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
| Public routes and public error routing | Built public pages and public navigation; Vercel routes; live read-only probe | PASS (live probe 2026-12-22): unknown public route on `mycampusbus.vercel.app` returned HTTP 404 (`404.html`, `X-Robots-Tag: noindex`) |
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
