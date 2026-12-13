# Release checklist

## Administrator and student workflows, PR #21

- [x] Confirm the draft branch and inspect CI at checkpoint `de2b882`.
- [x] Add route editor validation, save feedback and unsaved-change protection.
- [x] Make replacement atomic, preserve revocation history and guard repeat requests.
- [x] Add scoped fleet readiness counts and show every listed driver's current assignment.
- [x] Share saved-route state, refine schedules and chat, and preserve the student account security flow.
- [x] Reproduce Firefox schedule overflow at 1024 px, then measure the updated collapsed and expanded layout.
- [x] Capture and review authenticated administrator, student and driver screens locally.
- [ ] Finish all browser and accessibility gates for the final revision. See [TEST_REPORT.md](../TEST_REPORT.md).
- [ ] Verify authenticated access for all three roles on the matching Vercel preview.
- [ ] Keep this PR in draft until the release gates pass. Merge and production deployment require final approval.

## Earlier remediation candidate, PR #18

Status key: VERIFIED (evidence at the stated commit), FIXED (change made, verification partial), PARTIAL, BLOCKED (cannot be done here), NOT APPLICABLE.

**Candidate:** `c2b0e83` plus the chat-lifecycle test commit (see `git log 86be18b..HEAD`).
**Remote base:** `86be18b` on `remediation/multi-college-security-hardening` (checked through the GitHub connector; unchanged).
**Verdict:** NOT READY TO MERGE. See the blockers at the end.

## Local gates (this candidate)

| Gate | Result | Command |
| --- | --- | --- |
| Lint | PASS | `npm run lint` |
| Typecheck | PASS | `npm run typecheck` |
| Production build | PASS | `npm run build` |
| Shared tests | 33/33 | `npm run test -w @campusbus/shared` |
| Server tests (PostgreSQL 16, local) | 218/218 across 21 files | `TEST_DATABASE_URL=... npm run test -w @campusbus/server` (or `cd server && npx vitest run`) |
| Dependency audit, all severities including dev | 0 findings | `npm audit` |
| Dependency audit, production | 0 findings | `npm audit --omit=dev` |
| Backup and recovery drill | PASS (earlier run, unchanged code path) | `RECOVERY_BASE_URL=... npm run verify:recovery` |
| Recovery drill without config | Fails safely, exit 1 | `npm run verify:recovery` with no `RECOVERY_BASE_URL` |
| Restored database checks | PASS | Indexes, tenant views, isolation, `/api/ready`, student sign-in |

## Browser and CI gates

| Gate | Status | Reason |
| --- | --- | --- |
| Chromium, Firefox, WebKit E2E | BLOCKED | Playwright browsers cannot be downloaded in this sandbox |
| Three live-connection runs on the final revision | BLOCKED | Same |
| Firefox CI failure | BLOCKED | CI logs are not reachable from this environment |
| Accessibility and responsive checks | BLOCKED | Requires a browser |
| Preview deployment verification | BLOCKED | No access to the Vercel preview from here |

## Progress checks (the original 18)

| # | Check | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Scan git history for secrets | PARTIAL | Source scan for hardcoded secrets: none found. History scan not re-run in this stage. |
| 2 | Run project gates and record real counts | VERIFIED | Table above |
| 3 | Audit deployment, auth, authorization, tenant isolation against docs | PARTIAL | `docs/TRUST_ARCHITECTURE.md`; docs/config mismatch recorded below |
| 4 | Findings report with evidence and remediation plan | VERIFIED | `CAMPUSBUS_AUDIT_FINDINGS.md`, `docs/SECURITY_AUDIT.md` |
| 5 | Remediation branch and baseline gates | VERIFIED | Branch exists on remote at `86be18b` |
| 6 | Two-college runtime isolation tests | VERIFIED | `driver-revocation.test.ts`, `revocation-events.test.ts`, `chatLifecycle.test.ts`, `tenant-isolation.test.ts` |
| 7 | Harden socket tickets | VERIFIED | Single-use and origin checks in `integration.test.ts`; ticket path in `directAccess.test.ts` |
| 8 | Frontend security headers on live responses | PARTIAL | Backend headers verified by `securityHeaders.test.ts`. Vercel headers: configuration only. Deployed response: BLOCKED. |
| 9 | Remove hardcoded recovery DB password fallback | VERIFIED (carried forward) | `docs/SECURITY_AUDIT.md` F-2; recovery requires `RECOVERY_BASE_URL` (fails safely without it) |
| 10 | Compliance matrix, TEST_REPORT, findings update | VERIFIED | `docs/SECURITY_AUDIT.md`, `TEST_REPORT.md`, `CAMPUSBUS_AUDIT_FINDINGS.md`, `docs/DASHBOARD_MATRIX.md` |
| 11 | Commit, push, PR, CI, preview, merge, production | BLOCKED | Patches are committed locally and exported. Remote still at `86be18b`. Publication is manual. |
| 12 | Reproduce and fix admin sign-in race | PARTIAL | Fix commit `17a7174` on the remote branch. CI result not verified here. |
| 13 | Instrument live-connection sign-in for CI diagnosis | PARTIAL | Carried forward from earlier stage; CI result not verified here |
| 14 | Firefox and WebKit in CI; three live runs | BLOCKED | See browser gates |
| 15 | Run local gates and commit the fix | VERIFIED | Gates table; commits `599cb1e` to `c2b0e83` and the chat test commit |
| 16 | Audit three dashboards and synchronization | PARTIAL | `docs/DASHBOARD_MATRIX.md`: backend verified, browser blocked |
| 17 | Security audit pass, docs, findings | PARTIAL | `docs/SECURITY_AUDIT.md` (Final release candidate section). Not complete: see open risks. |
| 18 | Merge PR #18 after green CI; verify production | BLOCKED | Not merged. Requires items 11 and 14. |

## Deployment prerequisites (must be true before merge)

1. **Shared secret.** `API_PROXY_SECRET` exists on Render (`campus-bus-klef`, service `srv-dc9bn5t9el5s73b8jmm0`) and on the Vercel project `campus-bus-yjtp` (production). Names confirmed through the provider tools. Values are not readable here, so they are **not verified to match**. Verify with the post-deploy check below.
2. **Vercel backend origin.** `CAMPUSBUS_BACKEND_ORIGIN` exists on `campus-bus-yjtp` (production). Its value must be the Render origin. Not verifiable here.
3. **Vercel socket URL.** `VITE_SOCKET_URL` exists on `campus-bus-yjtp` (production). Must be the Render origin.
4. **Which Vercel project serves production.** Three projects exist: `campus-bus`, `campus-bus-yjtp`, `smart-campus-bus`. `campus-bus` has unrelated `VITE_API_V1_URL` values and no proxy variables. `campus-bus-yjtp` has the required variables. Confirm the production alias points to `campus-bus-yjtp`.
5. **APP_ORIGINS.** The production frontend origin is `https://mycampusbus.vercel.app`. It must be listed in `APP_ORIGINS`, and `ACCOUNT_MAIL_ORIGIN` must match one of its entries, or the service refuses to start. A mismatch also breaks sign-in cookies, sockets and recovery email links.
6. **Database listener.** The revocation listener uses the direct Neon endpoint, derived by removing `-pooler` from the host, or `DATABASE_DIRECT_URL` if set. Check on Render whether `DATABASE_URL` is pooled. If it is, confirm the derived host accepts connections, or set `DATABASE_DIRECT_URL`. Startup logs a warning when a pooled host is used without it.
7. **Login limits.** Defaults apply (5 failures per account, 200 per address, 15 minutes). Override with `LOGIN_*` only if the institution agrees.

## Post-deploy verification (before declaring production ready)

1. `GET https://<vercel-production-domain>/api/config` returns 200. A 503 means the proxy key or backend origin does not match.
2. `GET https://campus-bus-klef.onrender.com/api/ready` returns 200.
3. `GET https://campus-bus-klef.onrender.com/api/config` with no proxy key returns 503 (direct access refused).
4. Sign in as each role with the designated smoke accounts; confirm the session cookie is `Secure` and `HttpOnly`.
5. Open a socket with a fresh ticket; confirm connect. Revoke a test session from the admin tools and confirm the socket closes within a few seconds.
6. Headers on the Vercel production domain and on `/api/ready`: CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, framing.

## Rollback

1. **Frontend (Vercel).** Promote the previous production deployment in the Vercel dashboard or with `vercel rollback`. The frontend and the proxy are in the same deployment, so this restores the previous proxy behaviour.
2. **Backend (Render).** Redeploy the previous successful deploy of `main`. Database migrations in this candidate are additive (no drops), so the older code runs against the newer schema. Confirm with `/api/ready`.
3. **Secret rotation mismatch.** If `API_PROXY_SECRET` differs between providers, every `/api` call through Vercel returns 503. Set the Render value to match Vercel, or the reverse, and redeploy that side. Do not disable the check.
4. **Listener problem.** If revocation stops working but the API is healthy, set `DATABASE_DIRECT_URL` on Render. The 30-second sweep still closes sockets in the meantime.
5. Record the rollback in `docs/archive/CONTINUATION_HANDOFF.md`.

## Blockers (external)

- Publish patches to the remote branch (manual `git am` on `86be18b`). The connector cannot push.
- CI logs and the Firefox failure evidence (provide the failing job URL and log text).
- Browser suites and the three live-connection runs (need a runner with browsers).
- Vercel preview verification.
- Production secret value match and project/origin confirmation (items 1 to 5 above).
- Merge decision.
