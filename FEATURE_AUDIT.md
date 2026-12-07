# CampusBus pre-launch audit

**Release decision: HOLD.** This is an isolated candidate based on main
`d196249039438f796c03b98eca0e444bb545b91d`. The deployed baseline and the
private candidate are different things. No candidate was pushed or deployed.

## Coverage and checks left open

| Area | Evidence examined | Remaining release work |
|---|---|---|
| Security | Role/college boundaries, the migration chain, session and recovery source, route protections, scoped sockets, lockfile, and history indicators. See [security findings](docs/SECURITY_AUDIT.md#pre-launch-candidate). | Obtain candidate CI evidence; confirm runtime vs. migration grants and production secret bindings by metadata, not by exporting credentials. Confirm agreed administrator recovery and MFA posture. |
| Reliability | Isolated database and recovery, student availability and session failure handling, driver trip lifecycle, live connection fallback, observable request failures. | Actual restore from an approved sanitized production-shaped backup; monitor one controlled two-device field trip and confirm reconnect, stale behavior and cancellation. No production fault injection. |
| UX | Existing CampusBus assets and the local Playwright journeys; check missing/empty/error conditions as separate states. | Full keyboard/screen-reader, disabled-image, small-phone and browser coverage across all views; record what was tested on real devices vs. emulation. |
| Performance | Build output and bundle identities; separate public probes from isolated load. [Performance evidence](PERFORMANCE_REPORT.md). | Realistic multi-college isolated load, field Web Vitals, device/location propagation latency, per-workflow budgets. |
| Public launch | [Operational evidence](docs/verification/prelaunch-operations.md). | Confirm institutional privacy responsibility, retention and deletion/SLA; review any production analytics and its allowed data before enabling it; confirm chosen custom domain. |

No confirmed release-specific need to add payments, uploads, SMS, AI endpoints,
or third-party tooling. Do not add them to pass a checklist. Institutional
password recovery is not email delivery; no external inbox was contacted.
Use existing Playwright, axe, TypeScript, ESLint, npm audit, and PostgreSQL first.
No candidate agent plugin, skill repository or unreviewed install script was
executed. The installed package tree came from the existing lockfile with
lifecycle scripts disabled. Do not interpret this as approval of optional tools.

## Approval sequence

1. Review this private candidate and run the normal GitHub CI on an approved
   branch before any merge. Complete the gates in [TEST_REPORT.md](TEST_REPORT.md).
2. Run the [physical GPS procedure](docs/GPS_REAL_DEVICE_TEST.md) with consent,
   two devices and an authorized pilot route. No unattended vehicle testing.
3. Obtain explicit sign-off for institutional data responsibility, retention,
   recovery communications and account-deletion policy; choose a real contact
   owner and approved recovery escalation route.
4. Explicitly approve the release and publish only after all applicable gates
   pass. Verify the exact Vercel and Render revisions and execute established,
   authorized production smoke checks. Use a college-aware rollback only.

## Findings and remediation

| ID | Severity | Evidence and impact | Private change / retest |
|---|---|---|---|
| SEC-P03 | High | Admin-issued temporary passwords had no expiry; password change, session revocation and replacement were separate writes. This extended recovery exposure and could leave inconsistent account state on failure. | 24-hour single claim under account lock; password rotation and tenant audit now atomic. Scoped PostgreSQL tests exercise expiry, concurrent rotation and revocation; a missed/abandoned recovery session requires reissue. |
| SEC-P04 | High | The retention job removed raw telemetry only. Operational trip/live projections could indefinitely retain last precise fix, including an idle bus. Source finding, not evidence of a leak. | Clear expired coordinate copies using the configured retention window while keeping monotonic sequence and trip history. Isolated cutoff test; no production deletion or retention policy approved. |
| REL-P01 | Medium | API success-shaped HTML and temporary network outages could appear as successful sign-out, rejected session, or an empty fleet. | Require a valid JSON result or legitimate empty response, preserve failed session verification separately, show fleet unavailable instead of fabricated zero, retry ordinary reads without duplicating writes. Chromium regressions and deterministic frontend tests. |
| REL-P02 | Medium | Full fleet updates replaced/recreated live positions unnecessarily or could retain buses no longer in an authoritative snapshot. | Stable markers and version-aware full-snapshot reconciliation with deterministic checks. Long simulated trip/browser suite must be independently green. |
| UX-P01 | Low | A separate visual review of historical desktop/mobile images noted duplicated End Trip controls and overly tight wrapping for long driver stop names. Two actions were still present in source. | Keep one End Trip control on the dashboard. Preserve the brand and explain the existing lack of a pause state. Long-label/text zoom validation remains open. Screenshots do not prove current keyboard/contrast behavior. |
| OPS-404 | Low | Missing public paths returned HTTP 200 in deployed baseline. | A noindex 404 page and explicit Vercel routing are private; 3 contract tests pass. An isolated Vercel preview must confirm actual HTTP behavior. |
