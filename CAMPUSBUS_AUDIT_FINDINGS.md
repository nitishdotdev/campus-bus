# CampusBus audit findings (final remediation candidate)

Each finding is marked as a **confirmed defect** (reproduced by a test that fails on the previous commit), **preventive hardening** (no reproduced exploit, the code is safer), or **open risk** (not closed; needs a decision or external verification).

The full evidence for the earlier findings (F-1 to F-7) is in `docs/SECURITY_AUDIT.md`. This file lists the findings from the remediation stage that followed.

| ID | Type | Finding | Fix (commit) | Regression test |
| --- | --- | --- | --- | --- |
| R-1 | Confirmed defect | Admin assignment, bus and route changes did not reach open dashboards without a refresh | `599cb1e`, `ba767fd` | `integration.test.ts` live-state block |
| R-2 | Confirmed defect | A snapshot taken before a change could overwrite newer state (versions not bumped on release) | `ba767fd`, `shared/liveState` | `integration.test.ts`; `liveState.test.ts` |
| R-3 | Confirmed defect | Driver disable did not release buses without an active trip | `ba767fd` | `integration.test.ts` driver-disable test |
| R-4 | Confirmed defect | Students saw buses an administrator had disabled | `599cb1e`, `fdec66e` | `integration.test.ts` "students stop seeing a disabled bus" |
| R-5 | Confirmed defect | Released drivers got no explicit release notice and kept a room subscription | `fdf5190` | `driver-revocation.test.ts` (release-notice assertion fails on `fe26a30`) |
| R-6 | Confirmed defect | ETA shown from stale positions | `fdec66e` | Source review and `etaLabel` use; no browser test |
| R-7 | Confirmed defect | Session revoked outside the server stayed connected up to 30 seconds | `102e258` | `revocation-events.test.ts` (fails on `687aef8`) |
| R-8 | Confirmed defect | One busy student could exhaust a campus address budget for everyone | `78955a6` | `rateLimitSharedNetwork.test.ts` (fails on `102e258`) |
| R-9 | Confirmed defect | Sign-in address limit of 60 failures per 15 minutes was too low for a campus address | `c2b0e83` | `loginLimitConfig.test.ts` (all 8 fail on `acd5804`); `loginLoad.test.ts` covers behaviour at the configured limit |
| R-10 | Confirmed defect | Direct API requests without the proxy key were accepted in production | `c2b0e83` | `directAccess.test.ts` (fails on `acd5804`) |
| R-11 | Confirmed defect | A listener connection opened during shutdown was never released | `04b83f8` | Shutdown test in `securityHeaders.test.ts` |
| R-12 | Confirmed defect | Revocation LISTEN could not survive a transaction-mode pooler | `c2b0e83` | `listenerConnection.test.ts` (URL rules and dedicated connection) |
| R-13 | Preventive hardening | Production started without the proxy secret, which would put all students in one rate-limit bucket | `04b83f8` | `productionConfig.test.ts` |
| R-14 | Preventive hardening | Backend lacked HSTS while the socket connects to it directly | `04b83f8` | `securityHeaders.test.ts` |
| R-15 | Preventive hardening | Forged client-address headers are ignored without the proxy key | Earlier stage, re-verified | `proxyForwarding.test.ts`, `integration.test.ts` |
| R-16 | Preventive hardening | Login failure limits are per account and per address, and successes never count | `c2b0e83` | `loginLoad.test.ts` |
| R-17 | Verified, no defect | Chat posting is refused after a trip ends; history stays readable for members until retention | None needed | `chatLifecycle.test.ts` |
| R-18 | Verified, no defect | Tenant views block cross-college reads, including with forged trip IDs | None needed | `chatLifecycle.test.ts`, `tenant-isolation.test.ts` |

## Open risks

| ID | Risk | Owner decision needed |
| --- | --- | --- |
| O-1 | A single address can attempt 200 wrong passwords per 15 minutes across accounts. Each account is still capped at 5. | Accept, or add a distinct-account limit per address. |
| O-2 | Progressive throttling is not implemented. Lockouts are fixed windows with `Retry-After`. | Accept fixed windows for this release. |
| O-3 | Chat history stays readable for members after a trip ends, until the college retention window passes. | Confirm this is the intended policy. |
| O-4 | `APP_ORIGINS` in the deployment document may have a typo (`ccampusbus`). | Confirm the production origin. |
| O-5 | Three Vercel projects exist with similar names. Production must be the project that has the proxy variables. | Confirm the production project. |
| O-6 | Secret values (`API_PROXY_SECRET`, `CAMPUSBUS_BACKEND_ORIGIN`, `VITE_SOCKET_URL`) cannot be compared from here. | Post-deploy check (see release checklist). |
| O-7 | Neon listener: the derived direct host is not verified against a real Neon endpoint from here. | Check on Render or set `DATABASE_DIRECT_URL`. |
| O-8 | Deployed headers on Vercel and Render are not verified from here. | Post-deploy check. |
| O-9 | Browser behaviour of dashboards is not verified (no browsers here). | Run the browser gates on CI. |
| O-10 | Trip chat membership is never removed, so there is no way to revoke a single student's chat access short of disabling the account or ending the session. | Product decision if per-trip removal is needed. |
