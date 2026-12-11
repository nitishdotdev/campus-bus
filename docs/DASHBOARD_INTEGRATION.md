# CampusBus dashboard integration verification
This draft is an integration-only build and test checkpoint. Do not merge or deploy it. It uses synthetic users, simulated GPS only where the verification scenario calls for it, and isolated PostgreSQL.

## Exact input releases

| Draft | Verified input head | Relationship |
| --- | --- | --- |
| [#28 Super Admin](https://github.com/nitishdotdev/campus-bus/pull/28) | `110cf5f33a06cd25b1e7435c4af80f898bd39b08` | Inherited |
| [#31 archive controls](https://github.com/nitishdotdev/campus-bus/pull/31) | `5853cf1c7e9ae06965bc82c0086f1c261bfd0a7d` | Inherited |
| [#32 route builder](https://github.com/nitishdotdev/campus-bus/pull/32) | `b4a26339d1e504637c3019e10c650e572c459c7c` | Inherited |
| [#34 student enrollment](https://github.com/nitishdotdev/campus-bus/pull/34) | `04b1e0c8c10944d53c9bece5a300737ebdd8ab9a` | Inherited |
| [#35 reconnect and acknowledgements](https://github.com/nitishdotdev/campus-bus/pull/35) | `7aba4e92887e9d7f2562cb6ab59ec496663d2c83` | Integration base |
| [#33 college administrator settings](https://github.com/nitishdotdev/campus-bus/pull/33) | `861595000c2527409aebc48c68298d0e25664693` | Applied as an independent source increment |
| [#30 student mobile navigation](https://github.com/nitishdotdev/campus-bus/pull/30) | `7b498b76e860c34d9f54869a98ac3b960ede0164` | Applied as an independent source increment |
| [#29 driver dashboard](https://github.com/nitishdotdev/campus-bus/pull/29) | `5a5789b0f84cc88070358c1cda5dda94054e9eba` | Applied as an independent source increment |

PR #19's map fixes are already inherited. Do not apply PR #17 again: Phase 6 incorporates its relevant fixes on the current stack. None of the existing PRs is merged by this test checkpoint.

The Phase 4 correction keeps a served route as the dashboard default when a newly created route does not yet have an assigned bus. Explicit route and bus choices remain authoritative. The corrected Phase 5–7 branches include that parent update.

## Verification gates

- Lint, typecheck, production build, dependency audits, and full PostgreSQL-backed test suite.
- Clean migrations and additive upgrade/rollback compatibility through 026/027/028, followed by verified, repeatable backup restoration.
- Full Chromium, Firefox and WebKit suites: scoped enrollment and role boundaries, archive and rollback, route editing with preserved boarding stops, acknowledgement and real-time synchronization, accessibility and responsive behavior.
- Existing basic navigation and authentication checks must keep passing. New supervised routes may use either verified manually provided coordinates or approved provider data; the live external map provider and physical GPS remain separate operational checks.

Record hosted exact-head results in the draft description, independently of the local run. The earlier 20/20 local Chromium rehearsal combined #29 and #30 with #32 only; it is not evidence for every phase combined.

## Investigated Phase 4 regression

The two Firefox failures were not treated as flakes. The [original artifact](https://github.com/nitishdotdev/campus-bus/actions/runs/48826147376/artifacts/16546821564) contained both Playwright traces and error contexts. In the marker test, the student selected route 5 and `/api/routes/5/live` returned 200 with no buses. The same trace shows CB-01 assigned to route 1, with an accepted position in the student fleet. In the three-role test, the assignment request returned 201; the student selected unserved route 6 and its live endpoint likewise returned 200 with no buses. The student's fleet eventually showed CB-01 on route 1. Neither trace showed a missing assignment or a failed live request; the dashboard chose the first route by generated code after setup created a route with no bus. The fix prefers an eligible served route only when the student has no explicit, remembered or preferred route. Bus selection remains explicit. The marker test was not modified. The integrated workflow retained all of its original assertions and added a route continuity assertion. The next Firefox run reached cancellation, then exposed a separate default-route transition after the student’s last bus was removed. The route is now anchored to the student’s actual tracking choice for that page session, so the warning remains visible instead of being unmounted. A route with no previously selected bus still uses the served-default rule.

## Reviews and eventual merge order

- **#17:** selective reconnect ownership and retry/fleet failure behavior is implemented in #35, including focused regression tests; do not reapply the old draft.
- **#19:** already inherited tile/referrer and map behavior; reuse it. Operational stop-only geometry stays labeled schematic. The new construction preview shows road geometry only from a configured valid router.
- **#26:** still open and independent. It changes the admin overview and its fleet-setup statistics, including overlapping admin/live source files. Its exact [CI run](https://github.com/nitishdotdev/campus-bus/actions/runs/48709566545) fails the admin contrast gate in all browsers. Not a prerequisite and not applied in this stack; preserve current fleet eligibility independently. Re-evaluate #26 on the eventual base if that optional panel is wanted.
- **#28:** actual Super Admin ancestor. Preserve independent release audit and scoped MFA, provisioning, lifecycle and account behavior. Production infrastructure and a protected same-stack live preview remain separately gated.

With owner approval and exact-head checks green, the safest eventual order is the independent dashboard drafts **#30 and #29**, then **#28 → #31 → #32 → #34 → #35**. **#33** only requires #32; integrate it after #32, or after #35 if keeping the dependency chain easy to review. After each parent lands, verify descendant ancestry, retarget or reconcile only if needed, and rerun exact checks. A squash merge changes ancestor SHAs, so do not assume the next draft is ready after a base name change. Keep #36 as a non-merge integration test record. Release and database migration need separate authorization; do not trigger main’s production workflow from this task.

## Overlapping bus positions

The Chromium and WebKit traces showed one bus marker intercepting clicks intended for another bus at the same map position. The fleet table remains available, and the map now opens a keyboard-accessible bus picker when marker hit areas overlap. Browser regressions exercise pointer and keyboard selection on the administrator and student maps. The platform picker identifies colleges when bus numbers can repeat. The implementation and tests are owned by #32 and inherited by Phases 5–7.
