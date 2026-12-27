# CampusBus • December 27 local candidate

Branch `mission/dec27` includes deployed [#100](https://github.com/nitishdotdev/campus-bus/pull/100) at 15e50dc, driver fix f8a5e19 and server fix 4253eda. Each fix can be reverted independently. No schema, dependency, hosting, data or billing changes. Relative to production these commits add 153 lines and remove 21 including tests, benchmark and GPS notes. Application sources alone add 29 and remove 21.

## P1 • Live route visibility

The authenticated HTTP route in server/src/routes/public.ts previously fetched a full route solely to distinguish a missing or hidden route from an empty visible one. Inside the existing college transaction, the shared catalog lookup now checks only existence and status, matching realtime/localRealtimeAuthority.ts. A successful student or college administrator read now takes two service queries instead of four (visibility and live projection). This excludes authentication, transaction control and optional activity logging. An absent route still needs one visibility check. Drivers retain a separate assignment query. No permission cache was added. The student availability filter still checks active assignment, bus, driver and route at projection time.

The student-availability test compares both implementations over active, disabled and absent routes with each visibility flag. The integration suite exercises cross-college 404s. These checks assume the tenant-scoped connection is correct. Concurrent changes across statements remain subject to PostgreSQL read-committed semantics.

### Local HTTP measurements

Use a fresh disposable campusbus_test database only. The integration harness resets its schemas. Set TEST_DATABASE_URL to that local URL. With Node 22.23.5 and PostgreSQL 16.16, run `BENCH_LIVE=1 npm test -w @campusbus/server -- test/integration.test.ts -t 'benchmarks visible'` with the same test added to the baseline. Loopback admin GET /api/routes/1/live, three stops, empty fleet, 10 warmups then 100 sequential requests per run. Includes body parsing. All measured responses returned 200 with 52 JSON bytes. RSS includes the Vitest worker and application.

| Run order | p50 / p95 / p99 ms | Ending RSS bytes |
|---|---|---:|
| Baseline A | 25.67 / 90.14 / 109.28 | 159268864 |
| Candidate A | 15.25 / 24.37 / 43.23 | 169353216 |
| Candidate B | 16.72 / 30.81 / 44.11 | 173531136 |
| Baseline B | 16.24 / 27.58 / 50.38 | 179437568 |

An earlier 200-request baseline timed out under concurrent builds. The paired measurements use 100 requests and unchanged test timeouts. Median ratios were 1.68× and 0.97×. Shared CPU contention and an empty route make an API or memory gain inconclusive. No production latency or database resource claim.

## P1 • Catalog assembly

The catalog was already batched. It repeatedly scanned every child row for each route. A request-local map now dispatches each row once, preserving SQL order and the three existing queries. The catalog test covers 0, 1, 2, 17 and 100 routes with reverse IDs, empty schedules and interleaved departures. It checks the response order, IDs, times and query count. The map requires one reference per route.

Run `npm run build:api` and `node scripts/bench-catalog.mjs` with identical benchmark source at both revisions. The baseline compiled service predates #100, which changed no server source. Synthetic data, 40 stops and one schedule per route, 30 warmups, 200 measured calls, no SQL or HTTP.

| Routes | Before p50 / p95 / p99 ms | After p50 / p95 / p99 ms | Median ratio |
|---:|---|---|---:|
| 1 | 0.0111 / 0.0204 / 0.399 | 0.0143 / 0.0223 / 0.347 | 0.78× |
| 50 | 0.863 / 2.946 / 4.741 | 0.421 / 1.063 / 2.782 | 2.05× |
| 250 | 8.700 / 18.178 / 38.407 | 0.387 / 1.598 / 3.132 | 22.49× |

Small lists can pay several extra microseconds. JIT warmup and shared CPU make the absolute timings noisy. This does not reduce the response size or bound the unpaged full catalog. Measure real catalog sizes before changing pagination contracts.

## Remaining verification

- P1 • [GPS ownership and regression evidence](gps-mission.md). Confirm physical movement, permission recovery, battery use, two-tab ownership and delayed network recovery with a passenger. Real administrator MFA requires the account holder.
- P1 • Verify deployment smoke checks, live role workflows and backup recovery before rollout. No production changes or live probes were made.
- P2 • Complete Firefox, WebKit, mobile layout and accessibility review against approved designs. No field LCP, INP, CLS, cache ratios, cold starts, sustained load or real-device transfer measurements. No claims of complete historical coverage, security testing or formal proof.


## Verification on the combined branch

Node 22.23.5, npm run lint, npm run build:api, and client Vite builds passed. Matched Vite 7.3.8 builds at 15e50dc and 4253eda emitted 1,232,630 and 1,232,645 bytes of JavaScript under dist/assets (+15 bytes, raw, all chunks). The combined npm run typecheck passed, including client E2E types. Run npm test with TEST_DATABASE_URL pointing only to the disposable PostgreSQL test database. The shared, server, script and client suites passed 59, 660, 42 and 57 checks respectively. The optional HTTP measurement was skipped in normal runs and passed separately.

The local npm run verify:recovery drill used PostgreSQL 16.16 tools and an isolated loopback cluster. All 45 synthetic tables matched counts and content after restore. No cloud restore was attempted. Live backup freshness remains unknown.
