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

This is seven selected non-equivalent GPS/state faults, not a repository-wide mutation score. The before dwell experiment ran the unmodified shared suite against each altered source copy. The after run evaluated the focused spec per fault and then reran the unchanged full shared suite: **53/53 passed**. A passing isolated browser demo is not evidence of valid physical GPS or device operations.

## Priorities and limitations

- **P1 validation in progress:** transactional writes must not appear committed when PostgreSQL rolls them back. Validate with disposable PostgreSQL, not a mocked DB as the sole evidence.
- **P2 validation in progress:** the authenticated Firefox layout matrix stalled on a network-idle wait despite a usable page. Preserve every route and viewport, but verify application readiness rather than the absence of background activity.
- **P2 coverage gap:** tenant list checks should prove the expected local rows actually arrived, not only that foreign example rows were absent. This is a coverage finding, not proof of a production boundary failure.
- Scope remains defensive: review access-control invariants and existing isolation tests. No authorization bypass variants or offensive probing. No deploy, fault injection or writes to production.
