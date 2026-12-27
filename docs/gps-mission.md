# Driver GPS handover

P1 • Local fix against 90bebd3. Earlier work in 324a8f2 and 4999e39 coordinated ownership and sequence refresh. The lock callback still waited for that read after the lease ended. Web Locks releases a granted lock only when its callback finishes. An abort signal alone does not guarantee the read will settle promptly.

The callback in `client/src/lib/driverGpsOwner.ts` now races the sequence read against lease cancellation, then holds the lock until that same cancellation if ownership succeeds. The next visible waiter reads its own current sequence. A late result from the previous tab cannot grant ownership. A rejected read inside the lock also releases it without promoting the failed tab. The driver still needs a server receipt before reporting delivery.

## Reproduction

Run `node_modules/.bin/vitest run client/src/lib/driverGpsOwner.test.ts` on Node 22. The original six tests passed. With the expanded suite against the original implementation, seven passed and three failed. After 550 ms of simulated waiting, an unresolved read in the first tab kept the second tab on standby after hide, pagehide and stop. After the fix all ten passed. In each case the second tab became owner with sequence 81 after flushing tasks with zero additional simulated time, before the previous read returned sequence 7. This measures ordering in a synthetic queue, not browser wall time or production latency.

Run `node_modules/.bin/vitest run client/src/lib/driver*.test.ts` to include cadence coverage. All 14 passed. Targeted ESLint also passed. No dependencies, database changes, new polling or new requests were introduced.

## Limits and field check

The test assumes same-origin cooperative Web Locks and a functioning event loop. A frozen browser that never delivers a lifecycle event can still delay handover. Browsers without Web Locks rely on server-side trip checks, ordering and duplicate handling. The test does not establish cross-device exclusivity.

Before release, use a test driver account and an authorized test route on a physical phone. While parked, open a second tab, switch during a slow assignment refresh, restore the first tab and verify only the visible owner shares GPS. Check delivery against the student's confirmed fix after reconnection. Have a passenger verify route progress in motion. No real trip, battery, mobile browser or production measurement was made in this test.
