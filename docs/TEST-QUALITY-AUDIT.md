# CampusBus test quality audit

Baseline: `cb0c30ce8fa3fac7278e25ecd106f1bde4735d2f`. See [test inventory](TEST-INVENTORY.md) for the exact Linux CI counts and coverage map. This branch is a draft; nothing has been applied to production.

## First measured improvement: GPS freshness and stop dwell

Run `node scripts/test-reliability-mutations.mjs` after `npm ci`. It copies only the shared package into a disposable directory, tests a fixed list of pure-state mutations one at a time and discards the directory on exit. No application server, credentials, database or remote target is involved. Unexpected source changes, invalid/failed baseline runs and test timeouts fail the gate separately; they are not counted as detected faults.

| Behavior defect | Before | With regression coverage |
|---|---|---|
| Prefer receipt time over old capture time | Detected | Detected |
| Ignore configured stale age | Survived | Detected |
| Ignore configured accuracy cutoff | Survived | Detected |
| Reverse out-of-order map state comparison | Detected | Detected |
| Keep the arrival dwell across an inaccurate fix | Survived | Detected |
| Exclude valid GPS at the exact accuracy cutoff | Survived | Detected |
| Mark arrival one millisecond too early | Survived | Detected |

This is seven selected non-equivalent GPS/state faults, not a repository-wide mutation score. The before dwell experiment ran the unmodified shared suite against each altered source copy. The after run evaluated the focused spec per fault and then reran the unchanged full shared suite: **53/53 passed**. A kill requires a named expected assertion failure and the same test inventory as the baseline; timing out, crashing or failing a different assertion does not count. A passing isolated browser demo is not evidence of valid physical GPS or device operations.

`npm test` now discovers script and client source tests by pattern rather than requiring each filename to be added manually. The Render readiness script tests need Git, Bash, a writable temporary directory and loopback binding.

## Separate server ETA experiment

In a disposable copy of main, all nine prior forecast tests passed independently when the travel-speed cap was removed, exact capture expiry was delayed by 1 ms, or dynamic uncertainty was replaced with a constant. The new `server/test/eta-projection.test.ts` detects each and passes on the unchanged production projection. Its expected ~1,112 m and 56 s follow independently from 0.02° of longitude at 60° latitude and a 20 m/s ceiling. It invokes `toBusLive` and the actual predictor over a typed synthetic database row, not a mocked forecast. These three additional experiments are separate from the seven-fault recurring gate. Run `npm run build -w @campusbus/shared` and `npm exec -- vitest run --root server test/arrivals.test.ts test/eta-projection.test.ts` to exercise the restored forecast contracts; this does not validate SQL, physical GPS or map providers.

## Priorities and limitations

- **P1 code fixed, hosted confirmation pending:** a caught SQL error can leave PostgreSQL in an aborted transaction. PostgreSQL completes the subsequent COMMIT with a ROLLBACK command tag, which the wrapper previously ignored. The wrapper now rejects rather than reporting a successful write. A failed rollback also discards the connection without hiding the original error. Disposable PostgreSQL 16.16 confirmed the rolled-back row was absent; the transaction wrapper's real driver-backed regression still needs hosted PostgreSQL. The connection-discard mock tests the driver's release request, not PostgreSQL itself.
- **P2 harness fixed, hosted confirmation pending:** the Firefox [failure trace](https://github.com/nitishdotdev/campus-bus/actions/runs/49091085419/artifacts/16667102366) shows an authenticated Admin routes page waiting 111.58 seconds on network-idle before teardown. Switching to seeded visible data and real layout readiness keeps every route, viewport, assertion and the original time budget.
- **P2 coverage strengthened:** for both fixture colleges, validate seeded own-college fleet, trip, incident and announcement results. The expected records must be present and the matching records from the other fixture absent. This is positive contract coverage, not proof of a production boundary failure.
- **P2 coverage strengthened:** the saved-route journey asserts the actual seeded route and verifies persistence through a fresh read after deletion and a reload, not just an optimistic UI state.
- Scope remains defensive: review access-control invariants and existing isolation tests. No authorization bypass variants or offensive probing. No deploy, fault injection or writes to production.

## Follow-up after synchronizing with demo-release main

The branch also verifies unique issued and stored MFA recovery codes as counts only, confirms an activity request returns the exact stored idle and absolute deadlines without extending the absolute deadline, and checks that an Admin announcement remains published/archived in fresh Student and Driver reads after UI synchronization. These database and browser assertions still need exact-head hosted execution.

The geocoder's old 20 tests passed when the cumulative decoded-response limit was removed. A new fixture checks a chunked response exactly at the limit and one byte larger, including retry/cache behavior. It caught the isolated size-limit mutation; all **21/21** passed after restoration. No real provider was contacted. The separate [release coordination PR](https://github.com/nitishdotdev/campus-bus/pull/67) owns the production readiness script. The old test set accepted removal of the HTTP-status guard; the strengthened local HTTP/Git fixture rejects that fault and also exposed false approvals for not-ready JSON, HTML fallback and main moving during a probe.

The ordinary end-trip regression now submits two valid end requests concurrently and retries once. All must return the same trip, and PostgreSQL must show a single version increment, stable completion time and correct end reason. The previous suite passed **155/155** when the idempotency guard was removed from a disposable copy; the stronger suite detected the fault. With the original implementation restored, **155/155** integration tests passed on disposable PostgreSQL 16.16, plus **2/2** transaction tests. This is a test-coverage improvement, not a confirmed live application failure.

### Recovery evidence now checks contents

The prior drill could pass after a same-count data change. The updated drill creates two uniquely named databases on an explicit loopback-only PostgreSQL, compares counts and duplicate-preserving row fingerprints across both restores, and requires detection of an intentionally altered synthetic bus row before rolling it back. It logs neither row data nor digests and cleans up only databases it created. This improves disposable restore evidence, not the status of any live backup or recovery objective. Run with `RECOVERY_BASE_URL` for a disposable local PostgreSQL and the supported `pg_dump`/`pg_restore` binaries.
