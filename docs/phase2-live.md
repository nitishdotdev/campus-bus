# Phase 2 • Dashboard and live view

Two independent code commits on a0910c9. No migration or service change is needed. Revert each code commit independently if necessary.

## Dashboard totals

The overview requests /api/admin/stats every 15 seconds while visible and online. Its prior READ COMMITTED transaction fetched two independent snapshots and counted enabled buses twice. A disable between statements could therefore disagree across panels. The new handler reuses the setup count in both fields, aggregates user and driver totals together and reads in one statement through collegeDb. That wrapper still opens a transaction and applies the correct tenant identity. No authorization cache. The integration regression observed two bus reads before and one after, excluding session and transaction control. It also checks all fields. The server integration and fleet setup files passed 166 tests and skipped the optional benchmark. Server type checking and targeted ESLint reported no errors.

Use only an isolated local campusbus_test database. The integration fixture resets its schemas. Set TEST_DATABASE_URL, copy the candidate integration.test.ts to baseline and run
`BENCH_STATS=1 npm test -w @campusbus/server -- test/integration.test.ts -t 'benchmarks visible'`.
Node 22.23.5 and PostgreSQL 16.16. Authenticated GET including HTTP and body decoding with 200 buses and 2,000 added students. Ten warmups and 100 sequential requests. No browser rendering in this measurement.

## GPS reconnect

History e2f56e1 and 324a8f2 introduced and refined snapshot reconciliation. A stale removal in flight advanced the checkpoint for a newer visible bus, incorrectly protecting it from pruning by a fresh empty snapshot. A regression failed on the baseline. The new test covers 42 ordered pairs and event kinds, explicit removal or an update outside the current route. Real removals retain their tombstone. A removal before the first visible update still advances the checkpoint so the offline fallback cannot restore cached fleet data. Other tests exercise duplicate rows, higher versions, immutable prior states and genuine in-flight updates. These checks assume server versions increase on every change. They are bounded tests.

Run `npm test -w @campusbus/shared` (62 passed), `npm run build -w @campusbus/shared` and `node scripts/bench-live-view.mjs` at both revisions using the candidate script. CPU microseconds per unchanged snapshot, 20 warmups then 100 batches of 50. The client now skips copying its fleet and comparing all object references when nothing changed.

| Buses | Baseline p50 / p95 / p99 | Candidate p50 / p95 / p99 | Median ratio |
|---:|---|---|---:|
|30|11.38 / 95.52 / 204.70|1.58 / 3.46 / 4.96|7.20×|
|250|65.28 / 82.50 / 95.26|14.38 / 21.64 / 26.04|4.54×|
|1000|265.76 / 414.08 / 977.60|61.30 / 71.66 / 72.86|4.34×|

## Browser coverage

Dashboard query candidate with Phase 1 shared build. Chromium and WebKit each passed five tests for fleet filtering, administrator overview across 11 widths (320–1920), route map sizing, fleet route colours and narrow student navigation. Firefox failed before any page loaded in all five. A standalone newPage reproduced the crash with read-only uid_map diagnostics and signal 11. No Firefox compatibility claim. The local WebKit libraries were extracted from Debian packages, and the global dependency check was bypassed because it could not see the workspace GLES library. Assertions and browser security settings were unchanged. Repeat on the exact release build with Playwright dependencies installed.

From client with disposable E2E_DATABASE_URL, run
`npx playwright test --trace off admin-dashboard.spec.ts student-mobile-nav.spec.ts map-rendering.spec.ts -g 'overview fits|fleet search|phone navigation has no horizontal|administrator fleet map draws|student route map has'`.

## Local dashboard results

| Order | p50 / p95 / p99 ms | Worker RSS bytes |
|---|---|---:|
| Baseline A |30.97 / 88.85 / 97.22|173146112|
| Candidate A |34.44 / 117.04 / 149.95|173395968|
| Candidate B |19.60 / 37.20 / 65.44|167583744|
| Baseline B |14.95 / 25.42 / 35.45|174690304|

Each response was 277 bytes. Despite the round trip removed, both candidate medians were slower on this shared machine (+11% and +31%). Keep the change isolated for consistency review and investigate the query plan under controlled load before rollout. No production latency, network bill or memory improvement is inferred.

## Final verification on f00c0f1

After rebuilding shared code and using a browser environment where Firefox could create a page, all 36 targeted browser checks passed. Each engine ran 12 checks from admin-dashboard.spec.ts, map-rendering.spec.ts and student-mobile-nav.spec.ts. This supersedes the earlier launch failures for these three files. Scope includes 320–1920 pixel widths, menu names and theme controls, literal stop labels, overlapping buses, map sizing and fleet filtering. This does not establish full browser-suite coverage, physical GPS quality or a production visual comparison.

The isolated admin endpoint repeat used the same two code revisions and fixture as above. The machine ran no competing benchmark in these blocks. All four blocks returned 277 bytes.

| Order | Median / p95 / p99 ms |
|---|---|
| Prior A | 18.46 / 32.43 / 62.45 |
| Candidate A | 16.30 / 34.19 / 45.25 |
| Candidate B | 14.75 / 23.18 / 48.59 |
| Prior B | 15.43 / 32.84 / 84.03 |

Median direction changed compared to the earlier concurrent runs. Keep 7adb9ba independently reviewable for single-snapshot consistency. No stable speedup is demonstrated. Check plans and startup costs at the real tenant distribution before rollout.

### Memory and ETA

Ran scripts/bench-eta.mjs with a freshly initialized, marker-verified PostgreSQL 17.12 cluster and Node 22.23.5 inside a network-disabled container. The synthetic database, API and its load generator shared container loopback. The environment contained only compiled files, migration and grant inputs, packages and benchmark code. The initial workspace attempt rejected demo configuration. A separate non-root attempt hit the required worker identity check. The container used the real production supervisor, worker privilege drops and distinct database logins. No production checks were disabled.

| Revision | Startup ms | Peak aggregate RSS MiB | Sum of process high-water marks MiB | 400 MiB limit |
|---|---:|---:|---:|---|
| a0910c9 | 2404 | 353.85 | 375.41 | Pass |
| f00c0f1 | 2668 | 351.18 | 374.48 | Pass |

The normal stage used 12 connected sockets and 100 requests, the peak stage 25 and 300. The candidate cold 200-stop projection was 78.04 ms for one sample. Ten pure warm reads measured 3.17 ms median and 5.10 ms p95. Forty all-fix iterations measured 4.10 ms median, 8.15 ms p95 and 2,248.775 mean PostgreSQL protocol bytes including both directions. The API process budget excludes PostgreSQL and browser memory. These short runs do not establish sustained capacity or a cold-start improvement.
