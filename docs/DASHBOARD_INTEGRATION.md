# CampusBus dashboard integration verification
This draft is an integration-only build and test checkpoint. Do not merge or deploy it. It uses synthetic users, simulated GPS only where the verification scenario calls for it, and isolated PostgreSQL.

## Exact input releases

| Draft | Verified input head | Relationship |
| --- | --- | --- |
| [#28 Super Admin](https://github.com/nitishdotdev/campus-bus/pull/28) | `110cf5f33a06cd25b1e7435c4af80f898bd39b08` | Inherited |
| [#31 archive controls](https://github.com/nitishdotdev/campus-bus/pull/31) | `5853cf1c7e9ae06965bc82c0086f1c261bfd0a7d` | Inherited |
| [#32 route builder](https://github.com/nitishdotdev/campus-bus/pull/32) | `62a37851cc68fdf00d065ad044c5f11ba95e3978` | Inherited |
| [#34 student enrollment](https://github.com/nitishdotdev/campus-bus/pull/34) | `12d713dce50e22b77c030ccb889320c214f8916d` | Inherited |
| [#35 reconnect and acknowledgements](https://github.com/nitishdotdev/campus-bus/pull/35) | `5e775496068e22c3013a757bab4132f258ec2e98` | Integration base |
| [#33 college administrator settings](https://github.com/nitishdotdev/campus-bus/pull/33) | `c220f860ef5f7b96125e8ad4ef7070942e3e05c5` | Applied as an independent source increment |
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
