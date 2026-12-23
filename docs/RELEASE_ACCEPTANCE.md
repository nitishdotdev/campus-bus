# CampusBus release acceptance

**Production remains on hold.** The accepted engineering milestone is [ec4f8c6](https://github.com/nitishdotdev/campus-bus/commit/ec4f8c6565ffd5293d112ba88e3a3bbbaa8038bf). [PR #92](https://github.com/nitishdotdev/campus-bus/pull/92) includes both #90 and #91. Its head, linked CI jobs and blocker ledger identify the candidate being evaluated. A change of head requires fresh checks. Earlier handoffs and TEST_REPORT entries are historical evidence.

## Candidate gates

| Gate | Evidence required |
| --- | --- |
| Identity | Match the PR head to the protected HTML campusbus-revision and Render /api/ready X-CampusBus-Revision. Check the same revision through the proxy. |
| Security | Inspect extended CodeQL findings for JavaScript, TypeScript and Actions. Review dependency audits, MFA, revocation, CSRF and isolation tests. Confirm runtime roles cannot change schema or grant platform access. |
| Four roles | CI runs the four-role journey on disposable data. On the protected deployment use existing accounts only. Check the operator's MFA and fleet, administrator assignments, driver trip and student map. Keep these results separate. |
| Student tracking | Check recent searches, last accepted fix, arrival estimates and passed/current/upcoming stops. Lose connectivity and confirm stale labels, retained schedule, suppressed ETA and automatic reconciliation. Session data clears on logout or reload. |
| GPS | Record the surveyed RKGIT route, physical devices, permissions, timestamped moving observations, screen-lock gaps, reconnection and trip history using the [field procedure](GPS_REAL_DEVICE_TEST.md). Simulator tests cannot certify this gate. |
| Performance | Keep peak aggregate API RSS within 400 MiB and warm and advancing historical projection p95 below 20 ms. Compare database traffic using identical workload and connection boundaries. Report cold samples and run-to-run variation separately. |
| Recovery | Require a current encrypted backup, verified isolated restore, migration and runtime grant rehearsal, and a compatible rollback pair. Obtain explicit release approval. |

## Protected field environment

Use the [branch sign-in](https://campus-bus-yjtp-git-release-campus-20ee91-nitishsolves-projects.vercel.app/signin) or [platform sign-in](https://campus-bus-yjtp-git-release-campus-20ee91-nitishsolves-projects.vercel.app/super-admin/login). The only backend for this branch is [campusbus-pr92-ghaziabad](https://campusbus-pr92-ghaziabad.onrender.com/api/ready). Use the isolated Neon project and branch `pr-92-release`. Keep simulated GPS disabled. Free instances can sleep. Check readiness before boarding and report first-load delay separately.

Use separate browser profiles or devices for concurrent roles. Authenticate through Vercel first. Verify the campus, bus, route, assignment and any existing trip before starting. Never interrupt another driver's trip. Have a passenger record evidence while the driver stays focused on the road. Keep signed URLs, credentials, coordinates and personal data out of PR comments.

## Reproduce the 200-stop test

Use Node 22 and PostgreSQL 16. Build the API and point TEST_DATABASE_URL at a disposable loopback cluster with permission to create test databases and roles. Run the same harness against each built root, one after another, with other builds idle.

```sh
npm run build:api
ETA_SAMPLES=1 node scripts/bench-eta.mjs
```

Repeat five times. Keep every sample. For each workload sort the combined times and select rank ceil(0.95 × count), starting at one. Report each run's p95 too. In a ten-read sample the p95 is the maximum. The harness measures setup traffic separately and tests reads with the tenant login. The API load uses both bounded pools. Compare against the reconstructed milestone baseline of 353,729 bytes for the eight workloads after connection setup.

## Production sequence after approval

1. Keep automatic releases paused until operator approval. Record the current frontend and backend deployments, main SHA, migration versions, service configuration references and recovery point. Confirm the MFA encryption key can decrypt existing factors. Preserve keys outside the backup.
2. Follow [backup and restore](BACKUP_AND_RESTORE.md). Rehearse against a private isolated target, compare row counts and checksums, and verify migration replay is a no-op. Stop if restore or verification fails.
3. Drain writes and active trips. Apply the reviewed migrations through 044 with the direct owner connection. Reapply server/runtime-grants.sql with distinct runtime roles. Never put owner credentials on the API. Verify required environment bindings in [deployment](DEPLOYMENT.md).
4. Deploy the approved main SHA to Render with the reviewed startup command. Check readiness and listener health before promoting the matching Vercel build. Run the protected smoke and production acceptance checks and verify all four roles, monitoring errors, memory and reconnects.
5. On failure stop promotion and drain writes. Restore the recorded application pair only if both support the current schema and any transferred memberships. Otherwise keep traffic stopped and use the isolated verified recovery point with an approved reconciliation plan. A database restore can lose later writes and requires separate authorization. Confirm revisions, sessions, history and tenant isolation before reopening.

## Closure evidence

The milestone [CI run](https://github.com/nitishdotdev/campus-bus/actions/runs/51231204553) passed all 247 tests in each browser. The offline and four-role suites use simulated fixes on isolated PostgreSQL. Sign-in redirects, the deployed proxy, revision headers and anonymous API and socket denials were checked separately. These checks do not establish device reliability.

Five subsequent local runs used the same application build, 44 migrations, distinct runtime logins, 25 websocket subscribers and 300 concurrent requests per peak phase. RSS peaked at 136.14 MiB. Combined warm p95 was 4.44–9.32 ms and advancing p95 was 9.46–14.12 ms. All individual warm and advancing p95 values were at most 18.65 ms. Cold p95 was 51.92 ms. Every run transferred 353,729 bytes plus 894 bytes of tenant connection setup. Earlier short runs sometimes exceeded 20 ms. The ten-sample maximum is sensitive to scheduler stalls, especially under competing builds. No sustained regression reproduced with other builds idle.

Extended CodeQL covered all tracked JavaScript, TypeScript and Actions sources at the milestone. Two checkout warnings concern the intentional exact-head CI check. The workflow uses pull_request with read-only contents, no persisted checkout credentials, no production environment or deployment credentials, and limits exact heads to named branches of this repository. Keep those controls. Test URL matching was narrowed to exact hosts and socket paths. The canonical domain check now reads from one file descriptor.

Review of the remaining application warnings found that password recovery sets HttpOnly and SameSite Strict, and production rejects an insecure cookie configuration. The SHA-256 inputs flagged in the session helper are random bearer tokens. Password storage uses scrypt. The MFA recovery alphabet has 32 symbols, so each uniform byte maps to each symbol exactly eight ways. No cryptographic change or alert suppression was required.

The recovery drill restored all 44 tables twice on local PostgreSQL. A fresh production recovery point and a live rollback decision remain operator gates.
