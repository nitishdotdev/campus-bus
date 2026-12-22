# Security audit

Scope: the repository as delivered in round 3 (`shared`, `server`, `client`, scripts, deployment files). Method: code review of every route, middleware and realtime handler; automated tests for each control named below; dependency audits; a review of the deployment configuration. **This is an engineering review, not an independent penetration test.** No external party has tested the deployed system. Read the open risks before going live.

## Summary

- Production audit: **0 findings** (`npm audit --omit=dev`).
- Full audit including test tooling: **0 findings** (`npm audit`).
- Round 3 changed three security-relevant behaviours: production now fails closed; demo data is refused in production and in real databases; password recovery is administrator-managed and revokes sessions.
- Two defects were found and fixed in round 3 (see "Findings"). Neither was exploitable from the internet; both could make a deployment silently unsafe or silently non-functional.
- Open risks are listed at the end. Accepting them is a decision for the institution.

## Controls verified by automated tests

| Control | Evidence |
|---|---|
| Passwords hashed with scrypt, per-password salt, never returned | Integration: temporary password is never in audit or database; `scrypt$` hash format checked |
| Session tokens random (32 bytes), stored as SHA-256 only | Code (`lib/sessions.ts`); integration "treats an expired or revoked session as signed out" |
| Session cookie `HttpOnly`, `SameSite=Strict`, `Secure` in production | Integration sign-up cookie test; production config test |
| CSRF: synchroniser token on every state-changing request with a session | Integration "CSRF token required"; recovery test "requires the CSRF token" |
| Origin allowlist on state-changing requests and sockets | Integration "cross-origin requests blocked"; socket "FORBIDDEN_ORIGIN" |
| Role checks on every route; students cannot reach admin or driver APIs | Integration authorization tests; E2E students cannot reach admin or driver pages |
| Students cannot choose their role at sign-up | Integration "cannot escalate role through public sign-up" |
| Strict request schemas (unknown keys rejected) | Integration: role mass-assignment, change-password `extra` field |
| Account lockout after repeated wrong passwords, even for the correct one | Integration "locks an account after repeated wrong passwords" |
| Account disable revokes sessions, ends trips and disconnects sockets | Integration "disabling revokes sessions"; socket disconnect test for reset |
| Administrator reset: students and drivers only, never self, never admins | Integration "refuses to reset administrators, to reset yourself, and to students" |
| Administrator reset and password change revoke all sessions | Integration "revokes every existing session"; "change clears the flag, revokes other sessions" |
| Forced change: all API calls refused until the password is changed | Integration "issues a temporary password and forces a change" |
| Sockets refuse a must-change account | Code (`realtime/hub.ts`); covered by the same flow in review, not by a separate test |
| Fleet visible only to administrators on sockets | Integration "unauthenticated sockets rejected and fleet restricted to admins" |
| Concurrent trip start yields one success | Integration |
| Telemetry: role, ownership, ordering, plausibility, source checks | Integration and property tests |
| Per-address limits: sign-in, sign-up, telemetry and all API | Integration "limits every API route per address" and existing limit tests |
| Production refuses insecure settings, reporting every problem | Config unit tests (`config.test.ts`) |
| Demo seed refuses production, no password, and real databases | Seed unit tests |
| Migrations apply once under concurrency and roll back on failure | Migration tests |
| Backups refuse overwrite, restore needs `--yes`, junk archives rejected | Recovery drill |
| Security headers: CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` limited to geolocation on same origin | Round-1 production smoke; code (`app.ts`) |
| Logs redact cookies, authorization and password fields | Code (`lib/logger.ts`) |

## Findings

### F-1 (fixed): CLI and server did nothing silently on paths with spaces or Windows drive letters
- **Impact:** `npm start`, migrations, the seed and `bootstrap:admin` exited with status 0 without starting or changing anything. A deploy pipeline would report success while the old schema or no server was running.
- **Fix:** `isEntrypoint` compares canonical file URLs (ADR-027). Unit tests cover spaces and encoded characters.
- **Residual:** none known. Windows path behaviour was reasoned from the code and tested on Linux with spaces in the path; a Windows run is listed in the manual checklist.

### F-2 (fixed): A demo password default lived in source
- **Impact:** a deployment that accidentally ran the seed would create accounts with a publicly known password.
- **Fix:** no default; the seed requires `DEMO_PASSWORD`; production refuses the variable and the seed; the seed refuses databases that hold non-demo accounts (ADR-024).

### F-3 (fixed): Simulated GPS was silently forced off in production
- **Impact:** an operator who set `ALLOW_SIMULATED_GPS=true` in production believed simulation was on, or was off, without a signal. Simulated positions are not real tracking.
- **Fix:** production refuses to start with `ALLOW_SIMULATED_GPS=true` (ADR-023).

### F-4 (fixed): Missing forgotten-password path
- **Impact:** users had no supported way back into the system short of an administrator rebuilding the account. That pushed people toward informal workarounds.
- **Fix:** administrator-managed temporary passwords with forced change and session revocation (ADR-022). Reviewed to confirm that no path raises privilege: targets are limited to students and drivers, self is refused, the endpoint is administrator-only and CSRF-protected, and the password is not stored or audited in clear.

### F-5 (fixed): Only per-account and per-sign-in limits existed for general API traffic
- **Impact:** an unauthenticated client could make the server do unbounded work through any route.
- **Fix:** a per-address limit of 600 requests per minute on all API routes, health and readiness exempt (ADR-026).

### F-6 (fixed in code, untested in production): Trusted-proxy misconfiguration makes rate limits shared
- **Impact:** with `TRUST_PROXY=0` behind a proxy, every user shares one address for limits. An attacker could lock out sign-in for everyone, or limits could be trivially bypassed by a spoofed header if `TRUST_PROXY` is set higher than the real hop count.
- **Fix:** startup warning in production when `TRUST_PROXY=0`; Render uses one trusted hop for direct traffic. The Vercel proxy sends its platform-provided client address with a shared credential. Render verifies that credential before using the address for rate limits. Production forwarding still requires live verification.

### F-7 (fixed): Driver UI retried the trip-ended callback on every render
- **Impact:** not a security defect; it could restart the telemetry timer on unrelated renders. Fixed with a ref.

## Open risks (accepted only with the institution's agreement)

1. **Single instance and in-memory limits.** Two instances would each allow the full limit. Mitigation: run one instance. Residual: a brute-force run spread over time still meets per-account lockout, which is shared only within one process.
2. **Administrator-managed reset is trusted.** An administrator can issue a temporary password to any student or driver. That is the intended design, and every issue is audited, but the audit log is visible only inside the admin area and is not reviewed automatically.
3. **Temporary password exposure.** The administrator reads the password aloud, passes it on paper, or sends it on a chat. Interception before first use is possible. Mitigation: the password is single-use in practice (forced change), and sessions end on issue. Residual: a user who never signs in leaves the temporary password valid until it is changed or the account is disabled.
4. **No multi-factor authentication.** Administrator and driver accounts rely on a password alone. Recommended before wide use.
5. **Shell access equals administrator recovery.** Anyone with the Render dashboard and shell can create an administrator with `bootstrap:admin`. Restrict dashboard access to named people and turn on the platform's MFA.
6. **Backups contain secrets and personal data.** Dumps include password hashes, names, emails and telemetry. They are excluded from git (`.gitignore`); storage and access control are the institution's responsibility.
7. **Content Security Policy allows inline styles.** `style-src 'self' 'unsafe-inline'` is used by the UI. Scripts are restricted to same origin, so script injection is limited, but tightening styles would need a refactor.
8. **Telemetry is personal data.** Driver location is retained for seven days by default and included in backups. Students see live bus positions, not driver identities beyond the displayed driver name. The institution must confirm this matches its policy.
9. **No independent penetration test.** The controls above are tested in code. An external test against the deployed origin is recommended before go-live.
10. **Dependency currency.** The audits report zero findings today; they must be rerun on every release. `vitest` and `socket.io` are the components most likely to need attention.

## Secrets handling

- Secrets are environment variables only: `DATABASE_URL`, `APP_ORIGINS` (not secret, but environment-specific), any future SMTP credential. None is in the repository, the client bundle or the logs.
- `.env` is excluded from git and from the ZIP. `.env.example` contains placeholders only; `DEMO_PASSWORD` in the example is empty.
- Backup files are excluded from git (`backups/`, `*.dump`).
- Temporary passwords are generated with `crypto.randomBytes`, are never logged, and are not stored in clear.

## Re-running this review

1. `npm audit --omit=dev` and `npm audit` must report zero findings.
2. `npm test` and `npm run test:e2e` must pass; the recovery and admin tests cover the controls above.
3. Review any new route against the role and CSRF rules in `docs/ARCHITECTURE.md` and `AGENTS.md`.
4. Re-check the production configuration on the live service: `COOKIE_SECURE`, `DATABASE_SSL`, `APP_ORIGINS`, `TRUST_PROXY`, `ALLOW_SIMULATED_GPS`, `DEMO_PASSWORD` unset.


## Split deployment controls

The frontend retains a host-only Secure, HttpOnly and SameSite=Strict cookie. The proxy preserves Origin and the CSRF token and forwards only selected headers. Render rejects foreign origins. Direct sockets require an allowlisted Origin and an origin-bound, single-use, hashed ticket issued against an active session. Tickets stay in memory on the frontend, are excluded from URLs and logs, and expire in at most 60 seconds. The database consumes a ticket atomically and the socket expires at the session deadline. Local verification covers unauthorized access, reuse, revocation and reconnection. See [deployment verification](DEPLOYMENT.md) for the remaining provider checks.

## Final release candidate: controls and findings

Evidence is by commit and test file. Browser behaviour is not covered here.

### Findings from this stage

- R-7 (fixed, `102e258`): a session revoked outside the server kept its socket for up to 30 seconds. Revocations now reach the server by `LISTEN`/`NOTIFY`.
- R-8 (fixed, `78955a6`): one busy student exhausted the campus address budget. Signed-in requests now draw on a per-session budget. A per-user budget was later found to let one account's concurrent sessions starve each other (see the 429 investigation in `TEST_REPORT.md`); keying by session keeps the campus protection and removes that coupling.
- R-9 (fixed, `c2b0e83`): the per-address sign-in limit of 60 failures per 15 minutes was too low for a campus. Now 200, configurable, successes never count.
- R-10 (fixed, `c2b0e83`): in production, direct `/api` requests without the proxy key were accepted. They are now refused, except the two probes.
- R-11 (fixed, `04b83f8`): a listener opened during shutdown was never released.
- R-12 (fixed, `c2b0e83`): the revocation listener could not run through a transaction-mode pooler. It now uses a direct endpoint.
- R-13 (hardening, `04b83f8`): production requires `API_PROXY_SECRET`.
- R-14 (hardening, `04b83f8`): backend sends HSTS.

### Compliance matrix

| Area | Control | Status | Evidence |
| --- | --- | --- | --- |
| Trusted proxy | Client address from platform header only | VERIFIED | `proxyForwarding.test.ts` (5) |
| Trusted proxy | Forged address without key ignored | VERIFIED | `integration.test.ts`; `directAccess.test.ts` |
| Trusted proxy | Direct API access refused in production | VERIFIED | `directAccess.test.ts` (8) |
| Trusted proxy | Health and readiness open to platform probes | VERIFIED | `directAccess.test.ts` |
| Trusted proxy | Proxy secret never in browser, logs or error bodies | VERIFIED | Source (`client/api/proxy.js`, `app.ts` log line); `directAccess.test.ts` error-body test |
| Trusted proxy | Secret value matches on Vercel and Render | BLOCKED | Names present; values not readable here |
| Rate limits | Per-account failures, per-address failures, successes excluded | VERIFIED | `loginLoad.test.ts`, `loginLimitConfig.test.ts` |
| Rate limits | Per-session and per-account API budgets, per-address for anonymous and backstop | VERIFIED | `rateLimitSharedNetwork.test.ts` (5) |
| Rate limits | Per-account sign-in attempt cap (session issuance) | VERIFIED | `sessionIssueLimit.test.ts` (2) |
| Rate limits | Account rotation and multi-address attacks on one account | VERIFIED | `loginLoad.test.ts` (account cap across addresses) |
| Rate limits | Recovery after window | VERIFIED | `loginLoad.test.ts` (1.2 s window) |
| Rate limits | Enumeration: same body for unknown account and wrong password | VERIFIED | `loginLoad.test.ts` |
| Rate limits | Progressive throttling | NOT IMPLEMENTED | Accepted fixed windows (see `CAMPUSBUS_AUDIT_FINDINGS.md` O-2) |
| Rate limits | Distributed attacks across many addresses | PARTIAL | Per-account cap bounds them; per-address spray across accounts remains (O-1) |
| Sessions | Revocation closes sockets immediately, any process | VERIFIED | `revocation-events.test.ts` |
| Sessions | Periodic sweep as fallback | VERIFIED | Existing integration tests; code path unchanged |
| Sessions | Listener reconnects and covers missed messages | PARTIAL | Sweep covers gaps; reconnect not separately tested under failure |
| Sessions | Pooler compatibility of the listener | PARTIAL | URL rules tested; live Neon endpoint not tested |
| Chat | Posting refused after trip end | VERIFIED | `chatLifecycle.test.ts` |
| Chat | Non-member gets same response as missing trip | VERIFIED | `chatLifecycle.test.ts` |
| Chat | Retention removes old messages | VERIFIED | `chatLifecycle.test.ts` |
| Tenancy | Cross-college reads and subscriptions refused | VERIFIED | `tenant-isolation.test.ts`, `revocation-events.test.ts`, `driver-revocation.test.ts` |
| Tenancy | No raw `public.` references in application code | VERIFIED | Source scan (only the readiness check) |
| Tenancy | Global retention job scopes chat per college | VERIFIED | `services/retention.ts` |
| Configuration | Production refuses unsafe settings | VERIFIED | `productionConfig.test.ts` (6) |
| Configuration | Login settings validated | VERIFIED | `loginLimitConfig.test.ts` (8) |
| Headers | Backend CSP, nosniff, referrer, framing, permissions, HSTS | VERIFIED (local) | `securityHeaders.test.ts` |
| Headers | Vercel and Render production responses | BLOCKED | Post-deploy check |
| Dependencies | Full audit, all severities | VERIFIED | 0 findings (known advisories only) |
| Dependencies | Production audit | VERIFIED | 0 findings |
| Backup | Backup, restore, constraints, tenant isolation, connectivity | VERIFIED | Manual restore check and `verify:recovery` |
| Backup | Recovery fails safely without config | VERIFIED | Exit 1 with message |
| Injection | SQL built from interpolated values | VERIFIED (scan) | Source scan: none |
| Secrets | Hardcoded secrets in source | VERIFIED (scan) | Source scan: none; history scan not re-run |
| CSRF, CORS, cookies | Existing controls | NOT RE-VERIFIED this stage | Carried forward from earlier stages |

### Open risks

See `CAMPUSBUS_AUDIT_FINDINGS.md` (O-1 to O-10).

## Post-release backend acceptance (4af9e75)

- Backend security headers were read directly from the production backend: HSTS `max-age=63072000; includeSubDomains`, CSP present, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` present. Recorded by the operator from a laptop.
- `GET /api/config` returned 503 `BACKEND_UNAVAILABLE`. That response is produced when an `x-campusbus-proxy-key` header is present and invalid. A header-less request is not refused by this check. The stronger test, a no-session request to a protected route expecting 401, is still to be run and recorded with its headers.
- Per-address rate limiting is shared by everyone behind one NAT address. This is an accepted limitation until measured on the campus network.
- Layered API budgets for signed-in traffic (see `TEST_REPORT.md`):
  1. Per browser session: 600 requests per minute. Keeps one browser or tab-set from crowding others.
  2. Per account, summed over all sessions: 1,800 requests per minute. This caps amplification: an account cannot multiply its budget by signing in more browsers.
  3. Per address, anonymous and backstop: 600 and 3,000 per minute. Bounds a single network, including forged cookies, before the session lookup.
  4. Per account sign-in attempts: 120 per 15 minutes, successes and failures both counted. Bounds how fast session rows are created for one account.
- Residual risks: a distributed attacker using many addresses and many accounts is bounded per account and per address, not globally (O-1). A campus NAT shares the per-address budget by design; the per-session and per-account layers keep one busy device from starving others. Re-measure with the campus deployment before tightening any layer.
- Tenant-scoped sessions, single-use college-bound socket tickets and the explicit recovery configuration are unchanged by this acceptance.

## Production-readiness hardening pass (December 2026, based on PR #91 `1f80998`)

Read-only review plus implemented hardening on `release/campusbus-prod-readiness`. **0 critical, 0 high** findings in the reviewed tree; **3 medium** and **3 low** findings addressed:

| Finding | Fix |
| --- | --- |
| M1 — No persisted per-account MFA lockout or prior verify-challenge invalidation | [`platformMfa.ts`](../server/src/lib/platformMfa.ts) invalidates prior unconsumed `verify` challenges in `beginChallenge` and enforces a persisted 10-failure / 15-minute lockout across restarts using indexed `platform.mfa_failed` audit events (migration `042`). |
| M2 — No per-socket rate limiting on DB-backed `*:subscribe` events | [`hub.ts`](../server/src/realtime/hub.ts) applies a per-socket token bucket (`burst 20`, `refill 5/s`) on every `*:subscribe` event and leaves rooms if a join is cancelled mid-flight. |
| M3 — Password-recovery OTP HMAC reused `API_PROXY_SECRET` or `ACCOUNT_MAIL_API_KEY` | [`passwordRecovery.ts`](../server/src/routes/passwordRecovery.ts) requires dedicated `PASSWORD_RECOVERY_KEY` (32+ chars) in production (fails closed with `503 PASSWORD_RECOVERY_NOT_CONFIGURED`) and uses an isolated ephemeral CSPRNG key in non-production. |
| L1 — Least-privilege DB role breakage in `041`/`038` triggers and missing `TRUNCATE` invalidation | Migration [`042_eta_least_privilege_and_perf.sql`](../server/migrations/042_eta_least_privilege_and_perf.sql) makes ETA invalidation/epoch trigger functions `SECURITY DEFINER` (`SET search_path = pg_catalog`), adds `AFTER TRUNCATE` triggers, revokes `PUBLIC` grants on `trip_stop_arrivals` and `invalidate_moved_stop_segments()`, and hardens `valid_until` scoping. |
| L2 — CI checkout credential persistence | `.github/workflows/ci.yml` sets `persist-credentials: false` on `verify` and `browsers` checkouts. |
| L3 — Readiness counts, modulo bias, pagination bounds, LIKE escaping, moderation audit, super-admin attempt cap | `/api/ready` omits `applied`/`expected` counts; `passwords.ts` lowers rejection threshold `248 → 224`; `http.ts` bounds `pagination()` `limit`/`offset` to safe ints (`offset <= 1_000_000`); `platformOperations.ts` escapes `\%_`; `chat.ts` and `feedback.ts` audit moderation actions; `/api/super-admin/login` adds [`platformLoginSessionLimit`](../server/src/middleware/passwordLogin.ts) (cap 20) while keeping `loginLimits` shared across both login portals. |

**External / unverified checks remaining:** live Render/Neon configuration verification (including setting `PASSWORD_RECOVERY_KEY` before cutover), matching `API_PROXY_SECRET` values, production response headers on the release candidate, physical-device GPS verification, and independent external penetration testing.

