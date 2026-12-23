> Historical evidence only. For current instructions use [release acceptance](RELEASE_ACCEPTANCE.md).

# Auth release handoff: student sign-up and password recovery

Status as of 2026-12-12 (IST). Written for the next engineer or coding agent.

## Repository and branches

- Repository: `nitishdotdev/campus-bus`
- Working branch for remaining work: `feat/student-driver-password-recovery` (PR #46)
- Production: https://mycampusbus.vercel.app (Vercel frontend, Render API `campus-bus`)
- Latest PR #46 commit before this handoff: `a5d5d24` (documentation of self-service recovery). This handoff commit is the one after it. Run `git log -2` to see both.

## PRs and status

| PR | Title | Status | Head / merge commit |
|---|---|---|---|
| #44 | Remove duplicate landing FAQ links | Merged | `d6bafc4` |
| #47 | Replace CampusBus branding with the new bus logo | Merged | `427d677` |
| #45 | Simplify student sign-up form | Merged (squash) | `4d4d25c` (head `10e3472`) |
| #46 | Student and driver password recovery | Open, **draft** | head `a5d5d24` |

- PR #45 was merged at 4d4d25c with the Codex P2 thread resolved. Its CI on head `10e3472` was green for verify, Firefox and WebKit. CI on the `main` merge commit `4d4d25c` was still running when this was written.
- PR #47 and PR #44 were merged by the repository owner before this session's merges. Their merge-commit checks were cancelled, and the content was tested on the later `main` head `d6bafc4`.

## Completed implementations

- **Student sign-up (PR #45, merged):** single-page form with invitation-code or manual college selection, inline errors, Super Admin college creation and enrollment controls, and server-side role assignment.
- **Branding (PR #47, merged):** new logo, favicon and PWA assets, and service worker cache bumped to `campusbus-offline-v2` with older caches deleted on activate.
- **Password recovery (PR #46, draft):**
  - `server/migrations/029_password_recovery.sql` adds the `password_recovery` table (additive).
  - `server/src/services/passwordRecovery.ts` and `server/src/routes/passwordRecovery.ts` implement the flow: six-digit CSPRNG code, keyed hash, 10-minute expiry, five incorrect attempts, 60-second resend cooldown with a persisted hourly budget, single-use reset authorization (HttpOnly cookie, 5-minute TTL), and sessions revoked on reset.
  - Recovery is limited to active students and drivers in active colleges. Platform administrators and cross-role or cross-college attempts are refused.
  - A confirmation email is sent after reset.
  - Governance text in `CLAUDE.md` invariant 14 and `AGENTS.md` rule 11 now describes this.

## Verified test results

Local runs, on the stated heads:

- Lint and typecheck: pass (PR #46 synced head, before the doc-only commit).
- Server suite: 463 of 463 pass, 0 skipped (PR #46 synced head).
- Targeted recovery suite `server/test/passwordRecovery.test.ts`: 6 of 6 pass, after the doc commit.
- Shared suite: 47 of 47 (PR #45 head).
- Full Chromium E2E: 170 of 170 pass, exit 0 (PR #45 head `ef1662c`, before the later `main` sync).
- Audits: `npm audit --audit-level=high` reports 0 vulnerabilities (PR #45 head).
- CI on PR #45 head `10e3472`: verify, Firefox and WebKit all succeeded.
- CI on PR #46 head `aaf1eb4`: verify, Firefox and WebKit were still running when this was written. CI on `a5d5d24` has not yet started.

The old-password rejection and new-password login are asserted in the existing `it.each` in `server/test/passwordRecovery.test.ts`, which also covers session revocation and the confirmation email. No separate test was added because that would duplicate the existing assertion.

Not run:

- The full Chromium E2E on the PR #46 head.
- Backup and recovery drill (`npm run verify:recovery`) on the PR #46 head.
- Firefox and WebKit E2E locally (these run in CI only).
- Vercel preview verification (the sandbox blocks the preview host).
- Real email delivery.

## Remaining tasks

1. Confirm CI on PR #46 head `a5d5d24` (or its descendant): verify, Firefox and WebKit.
2. Configure Resend in staging (see below).
3. Run the Student and Driver recovery email tests (see below).
4. Only after step 3 passes, mark PR #46 ready for review, squash-merge it, and confirm the production deploy.
5. Production GPS: remove `ALLOW_SIMULATED_GPS` from the production Render service. Setting it to `false` through the API was attempted and failed with Service Unavailable twice. It was not retried. See blockers.
6. Post-deploy production checks (see the deployment section).

## Required Resend staging configuration

Reuse the existing Resend account and the production sender. Do not create another account or email provider.

Render services:

| Role | Service name | Service ID |
|---|---|---|
| Production API | `campus-bus` | `srv-dc9bn5t9el5s73b8jmm0` |
| Staging | `campus-bus-pr21-staging` | `srv-dcdb97rm8hqs739t3nbg` |
| Isolated release preview | `campus-bus-isolated-release-preview` | `srv-dcebrluq1p3s73e1977g` |

The staging service currently has no `ACCOUNT_MAIL_API_KEY` and no `ACCOUNT_MAIL_FROM`. The isolated preview service has neither either.

Manual steps for the owner:

1. In the Render dashboard, open the production service `campus-bus`, then Environment. Copy the value of `ACCOUNT_MAIL_API_KEY`. Do not paste it into chat.
2. Open `campus-bus-pr21-staging`, then Environment. Add `ACCOUNT_MAIL_API_KEY` with that value. Reason: staging must call the same provider to send real mail.
3. Add `ACCOUNT_MAIL_FROM` with the same value as production, and `ACCOUNT_MAIL_ORIGIN` set to the staging origin (it must start with `https://`). Reason: the sender must match a verified domain.
4. In the Resend dashboard, Domains, confirm the domain in `ACCOUNT_MAIL_FROM` shows as verified. Report only the domain name. Reason: unverified senders are rejected.
5. Save. Render redeploys staging. Confirm the deploy succeeds.
6. Repeat for `campus-bus-isolated-release-preview` only if it will be used for recovery testing.

Production must keep `NODE_ENV=production`, `ALLOW_SIMULATED_GPS` absent or `false`, and all existing values unchanged.

## Student and Driver recovery email test procedure

Prepare two controlled inboxes, one for a Student and one for a Driver. Create or use test accounts on staging only, in an authorized college. Never use real student data.

For each role, run in its own browser tab (session storage is per tab):

1. Open `/signin?role=<student|driver>&recovery=1`.
2. Enter the registered test email and submit. The page should show the generic "check your email" response, whether or not the account exists.
3. Confirm a six-digit code arrives in that inbox from the verified sender. Record the arrival time.
4. Try a wrong code five times. The sixth attempt must be refused even with the right code.
5. Request a resend. Confirm the countdown blocks a resend for 60 seconds, and a new code invalidates the previous one.
6. Let a code expire (10 minutes). Confirm it is rejected.
7. Verify a fresh valid code. Enter a new password and confirmation. Confirm the reset succeeds.
8. Confirm a "password was changed" email arrives.
9. Confirm the old password fails to sign in and the new password succeeds.
10. Confirm a session signed in before the reset is revoked (`/api/auth/me` returns 401).
11. Confirm the other role cannot recover the same email (cross-role refusal).
12. Confirm a suspended or deactivated test account cannot recover.

Record the email message IDs or timestamps in `TEST_REPORT.md`. Do not claim delivery was verified if it was intercepted or mocked.

## Production deployment instructions

1. Merge PR #46 only after the verification above passes and the owner approves.
2. Squash-merge into `main`. Merges to `main` deploy automatically to Render and Vercel.
3. Watch the `main` CI and the release job on the merge commit.
4. Check production:
   - Frontend and backend revisions match the merge commit.
   - `/healthz` returns OK.
   - Student registration (invitation and manual college), student login, driver login, and logout work.
   - Student and driver recovery work with real email for one test account each.
   - All four dashboards load.
   - Branding is the new logo.
   - Simulated GPS telemetry is rejected in production.
5. Use only authorized test accounts. Do not modify real users' data.

## Known blockers and unresolved issues

- **Real Resend delivery is not verified.** Staging has no mail configuration, and no controlled inboxes have been provided. PR #46 must stay a draft until this is done.
- **Render writes are failing.** Setting `ALLOW_SIMULATED_GPS=false` on production (`srv-dc9bn5t9el5s73b8jmm0`) failed twice with Service Unavailable. Do not retry from automation. Either retry from the dashboard, or delete `ALLOW_SIMULATED_GPS` manually. Deleting is the cleaner option. The code already forces simulated GPS off in production, and startup refuses it if set, so removal does not change tracking. Automation cannot delete a single key through the available Render tool, which only merges or replaces the full set.
- **Vercel preview and production are unreachable from the sandbox.** The proxy blocks `mycampusbus.vercel.app` and the preview host. Verify them from a machine with access.
- **Production GPS value is not readable from here.** The code forces it off in production, but the actual value should be checked in the dashboard.
- **Old-password rejection is asserted inside a combined test,** not as a separately named test. Consider splitting it for clarity. Not a blocker.
- **Backup and recovery drill, and full Firefox and WebKit E2E on PR #46,** have not been run on the PR #46 head.
- **CI on PR #46 head `a5d5d24` has not been checked.**
- **Codex review** has not re-reviewed PR #45 or PR #46. The PR #45 thread was resolved with the regression test confirmed.

## Continuation prompt for another coding agent

```
You are continuing the CampusBus auth release in the repository nitishdotdev/campus-bus.

Read docs/AUTH_RELEASE_HANDOFF.md first. Then read CLAUDE.md and AGENTS.md, invariant 14 and rule 11, which now describe self-service student and driver recovery.

Current state: PR #45 is merged (4d4d25c). PR #47 and PR #44 are merged. PR #46 (feat/student-driver-password-recovery) is a draft at the head named in the handoff. Do not mark PR #46 ready, merge it, or deploy it until real Resend email delivery and the Student and Driver recovery tests in the handoff have passed and been recorded in TEST_REPORT.md.

Constraints:
- Do not claim delivery was verified if it was intercepted or mocked.
- Do not retry failed Render configuration writes; report them.
- Do not expose or commit secrets. Do not request API keys in chat.
- Do not add new email providers or create new Resend accounts.
- Use Nitish Kumar Singh <nitishkumarsingh.cs@gmail.com> as the git identity and do not add attribution trailers.
- Keep PR #46 as a draft until all gates in the handoff pass.

Start by checking CI on the PR #46 head, then work the remaining tasks in the order listed in the handoff.
```

## Stop point

Execution stopped after this document was committed and pushed. The owner will complete the external configuration and resume the remaining work.
