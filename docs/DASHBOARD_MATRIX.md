# Dashboard verification matrix

Status values: VERIFIED (automated evidence at the stated commit), PARTIAL (some evidence), BLOCKED (cannot be verified in this environment), NOT VERIFIED (no evidence yet).

"Backend" means API and WebSocket integration tests. Browser rendering has not been verified for any dashboard in this environment: the Playwright browsers cannot be downloaded here.

## Administrator

| Requirement | Backend | Browser | Evidence |
| --- | --- | --- | --- |
| Fleet markers update after an assignment changes | VERIFIED | BLOCKED | `integration.test.ts` "live state follows administrative changes"; `ba767fd` |
| Disabled buses stay visible to administrators | VERIFIED | BLOCKED | `routeSnapshot` keeps disabled buses for admins; student views filter (`hideDisabled`) |
| Route changes propagate | VERIFIED | BLOCKED | Route PATCH publishes and bumps versions (`ba767fd`) |
| Driver release and reassignment reconcile | VERIFIED | BLOCKED | `driver-revocation.test.ts`; `fdf5190` |
| Trip completion updates affected views | PARTIAL | BLOCKED | Trip lifecycle tests exist; completion publish not separately asserted |

## Driver

| Requirement | Backend | Browser | Evidence |
| --- | --- | --- | --- |
| Assignment and release events refresh state | VERIFIED | BLOCKED | `fdf5190`: `assignment:released`, `assignment:assigned` trigger a reload |
| GPS stops after revocation | PARTIAL | BLOCKED | Trip cleared when assignment reloads empty; watcher cleanup on null trip (`lib/driverTelemetry.ts`). No browser test. |
| GPS watchers cleaned up on navigation and logout | PARTIAL | BLOCKED | Cleanup effect on trip change; navigation and logout paths not separately tested |
| Route disable clears driver map | PARTIAL | BLOCKED | Route disable ends assignments and releases drivers (`fdf5190`) |
| Session revocation clears protected driver state | VERIFIED | BLOCKED | Sockets close on revocation (`102e258`); `revocation-events.test.ts` |
| Reconnection does not restore revoked assignments | VERIFIED | BLOCKED | `driver-revocation.test.ts` reconnect step |
| Error messages match the cause | VERIFIED | BLOCKED | `NO_ASSIGNMENT` gives the assignment message (`fdec66e`) |

## Student

| Requirement | Backend | Browser | Evidence |
| --- | --- | --- | --- |
| Disabled buses removed from maps and lists | VERIFIED | BLOCKED | `studentFleetRows` excludes disabled; `hideDisabled` drops live updates (`599cb1e`, `fdec66e`) |
| Re-enabled buses reappear | PARTIAL | BLOCKED | Version moves forward on enable; no explicit re-enable test |
| Stale events cannot resurrect disabled buses | VERIFIED | BLOCKED | `shared/test/liveState.test.ts` tombstone case |
| Selected bus reconciles when unavailable | NOT VERIFIED | BLOCKED | Not tested |
| Disabled routes removed | PARTIAL | BLOCKED | Routes that are not active are refused on subscribe; live removal not tested |
| ETA consistent across views | VERIFIED | BLOCKED | `etaLabel` used on dashboard, available buses and routes (`fdec66e`) |
| Degraded estimates identified | PARTIAL | BLOCKED | `DEGRADED` is accepted for ETA; the label text is not separately tested |
| Stale, offline and unknown GPS clearly distinguished | PARTIAL | BLOCKED | Status-aware ETA; badge text reviewed in source only |
| Trip chat access removed when authorization changes | VERIFIED | BLOCKED | `revocation-events.test.ts`; `chatLifecycle.test.ts` |

## Shared live-state reconciliation

| Case | Status | Evidence |
| --- | --- | --- |
| Older events ignored | VERIFIED | `shared/test/liveState.test.ts` |
| Equal-version re-delivery harmless | VERIFIED | Same test file |
| Newer events applied | VERIFIED | Same test file |
| Disabled tombstones kept, filtered on read | VERIFIED | Same test file |
| Reactivation | PARTIAL | Version advances on enable; not separately tested |
| Snapshot reconciliation | PARTIAL | Snapshot merge uses `mergeBusState`; no snapshot-vs-event integration test |
| Unbounded growth | ACCEPTED RISK | Tombstones are kept per bus, bounded by the number of buses in the college |

## Browser gates

Chromium, Firefox and WebKit suites, the three live-connection runs, accessibility and responsive checks: BLOCKED in this environment. See `docs/RELEASE_CHECKLIST.md`.
