# Regression inventory: baseline before audit changes

Audited main `cb0c30ce8fa3fac7278e25ecd106f1bde4735d2f`. [Hosted verify log](https://github.com/nitishdotdev/campus-bus/actions/runs/49091085419/job/151014812918) on Linux: 94 tracked test/spec files; 577 non-browser passes and 194 Chromium passes. The three further 7-case Chromium loops exercise connection and auth races again; **do not** count them as new cases. Recovery matched 33 tables. These results do not cover any later PR or production, and do not establish mutation resistance.

## Discovery and feature map

Names below are file stems. Counts are executed cases, not assertion counts. One test can span multiple features.

- **Shared rules**, `shared/test/**/*.test.ts`, Vitest, 50: `liveState` (4), `liveView` (14), `stops` (11), `telemetry` (8), `time` (3), `tracking` (10).
- **API, database, service and configuration**, `server/test/**/*.test.ts`, Vitest, 480: `archival` (16), `arrivals` (9), `assignment-notifications` (11), `bootstrapAdminTerminal` (5), `canonical-domain` (2), `chatLifecycle` (5), `clientEvents` (5), `clientEventsAccess` (3), `clientMonitor` (5), `clientReadTimeout` (11), `config` (16), `directAccess` (8), `driver-revocation` (4), `entry` (4), `fleetSetup` (5), `integration` (155), `listenerConnection` (5), `live-assignment-sync` (10), `loginLimitConfig` (8), `loginLoad` (8), `migrations` (4), `passwordRecovery` (6), `platformUsers` (37), `previewIsolation` (2), `productionConfig` (6), `proxyAddress` (1), `proxyColdStart` (4), `proxyForwarding` (11), `rateLimitSharedNetwork` (5), `readiness` (3), `recovery-config` (4), `revocation-events` (4), `rollback-compatibility` (10), `routeBuilder` (20), `routeBuilder.integration` (5), `securityHeaders` (1), `seed` (4), `seo` (3), `sessionIssueLimit` (2), `student-availability` (10), `tenant-isolation` (32), `totp` (11). A mixed suite: not 480 database integrations. The Linux terminal cases in `bootstrapAdminTerminal.test.ts` skip mask, interrupt and EOF on other operating systems.
- **Release scripts**, Node test, 29 combined: `scripts/{wait-for-render,source-map-policy,indexnow}.test.mjs`. **Simulated workspace**, Vitest, 18: `client/src/demo/demo.test.ts`. At baseline both invocations name files explicitly in the root script; adding a sibling file alone does not exercise it in CI.
- **Browsers**, `client/e2e/*.spec.ts`, 194 Chromium cases: `accessibility-control` (2), `admin-archival` (5), `admin-dashboard` (2), `admin-mobile-drawer` (2), `admin-overview-density` (1), `admin-scenarios` (13), `admin-settings` (3), `auth` (18), `auth-session-race` (1), `branding` (2), `campusbus` (9), `demo` (3), `driver-dashboard-refinement` (4), `driver-telemetry-lost-ack` (1), `fleet-tracking` (3), `landing` (19), `landing-hero-badges` (1), `layout` (10), `live-connection` (6), `live-map-press` (2), `map-rendering` (6), `marker-focus-scroll` (1), `marker-identity` (1), `operations` (9), `password-recovery` (3), `public-pages` (13), `responsive-matrix` (3), `route-builder` (7), `route-pins` (1), `student-enrollment` (8), `student-fleet-reconciliation` (1), `student-mobile-nav` (4), `student-responsive` (2), `student-workflows` (2), `super-admin-college-onboarding` (1), `super-admin-dialogs` (12), `super-admin-fleet-accounts` (4), `zz-driver-notifications` (1), `zz-driver-release` (5), `zz-integrated-workflow` (1), `zzzz-four-role-operations` (1), `zzzz-unified-admin` (1). The role scenarios include real app journeys; the demo suite is isolated simulation, not proof of server synchronization. Read Firefox and WebKit jobs separately; do not infer passes from Chromium. The first Firefox attempt failed the Admin responsive matrix; preserve trace and attempt number even if a rerun passes.
- **Outside the case totals:** CI checks the SEO build and `client/scripts/seo-smoke.mjs`, dependencies and `verify:recovery`. `scripts/smoke.mjs` and `client/e2e/prod-acceptance.mjs` are separate operational evidence, not ordinary Playwright specs. No physical GPS, production email or field latency claim follows from this run.

## Reproduce and challenge discovery

From the exact checkout with locked dependencies, shared build and disposable local test databases only:

```sh
git rev-parse HEAD
git ls-files | grep -E '\.(test|spec)\.[cm]?[jt]sx?$' | sort
npm test
(cd client && npx --no-install playwright test --list --project=chromium)
npm run test:e2e -w @campusbus/client
npm run verify:recovery
```

Compare distinct files printed by Vitest and Playwright with the tracked list. Check Node's actual input list against tracked script tests. Inspect skip and todo totals and guard conditions, not just the exit code. Listing is not execution. Browser jobs use separate disposable databases; never share the E2E database between concurrent runs. Compare the checked-out SHA, project, attempts, failures and artifacts in CI before reusing evidence.

One measurement gap: `landing-hero-badges.spec.ts` checks initial layout shift only if the observer has already written a value. A missing reading makes the test pass without measuring that threshold. Geometry assertions still run. For a performance gate, require a supported browser, initialize the measurement, flush pending observations after layout settles and report unsupported engines separately. The 19 viewport checks are not 19 independent layout-shift measurements.
