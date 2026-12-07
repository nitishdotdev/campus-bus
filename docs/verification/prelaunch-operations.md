# Release operations evidence — 7 Dec 2026
**Baseline only:** main `d196249039438f796c03b98eca0e444bb545b91d`. The private audit working tree is a different candidate; no push, deploy, production mutation, credentials, or production test accounts were used in this review.

| Check | Observed on deployed baseline | Limits / gate for candidate |
|---|---|---|
| CI | [Workflow 47686287948](https://github.com/nitishdotdev/campus-bus/actions/runs/47686287948) and its verify job succeeded. Step receipts included lint/typecheck, build, unit/property/integration, restore, Chromium/axe, both dependency audits. | Exact SHA queried via public GitHub REST; an empty result from the GitHub connector alone was inconclusive. No candidate CI run exists. |
| Release | [Workflow 47687110472](https://github.com/nitishdotdev/campus-bus/actions/runs/47687110472) succeeded, including the three-role production smoke step. Vercel READY (deployment `dpl_Ac2PHdYrtWbp92W7uc9oTFxQ5ugD`), Render live (`dep-dcaqm7jtqb8s738d5n2g`), both at the baseline SHA. | No claims about field GPS, recovery point of the live DB, traffic performance, or exhaustive tenant isolation based on these receipts. |
| Public HTTP | Home, about, how-it-works, privacy, terms, contact all 200, matching HTML revision and per-page canonicals. Home/privacy have distinct titles, descriptions and social image. Six public URLs only in XML sitemap; robots.txt returned 200. Home responds with HSTS, frame denial and nosniff; geolocation restricted to self. | No custom-domain purchase or DNS changes. No structured-data tag observed on sampled home/privacy; optional unless separately required for a specific rich result. No claim of indexing. |
| Readiness | Direct Render and same-origin Vercel `/api/ready` returned JSON `{"status":"ready"}`/200. Direct Render response carried the matching revision. | Single pair took 25.9 s direct / 26.3 s proxy from this environment; this is end-to-end observation, NOT a load test, cold-start diagnosis or field p95. Investigate first-request delay before promising a student arrival SLA. |
| Data practices | Published privacy describes driver GPS, map-provider requests, college-scoped chat cleanup, sessions, latest location outside raw-sample cleanup, and deletion inquiry via contact email. This broadly matches `server/src/services/retention.ts` and `client/src/pages/PublicPages.tsx`. | A mail link is not a verified institutional deletion process. Owner must designate a handler, identity verification, retention/anonymization decision and timely revocation. No email sent; no claim of legal compliance, policy approval, or guaranteed deliverability. |
| Monitoring / analytics | Structured application logging and health/readiness exist; workflow monitors release gates. No external product-analytics or frontend exception recipient verified. | Configure a redacted error destination / alert owner only if approved; use aggregate counters before considering a third-party identifier. No live alerts or product analytics enabled in this audit. |
| External delivery | Current recovery is admin-mediated; registration/reset/payment transactional mail is not a live feature in the reviewed baseline. | No synthetic email, DNS, SMS or payment attempts. Do not mark hypothetical mail/payment flows as passed. No provider permissions changed. |

## OPS-404 · LOW · public router
**Observed:** ordinary GET to a nonexistent public path returned 200 with `X-Robots-Tag: noindex` on the baseline, so uptime/crawler/client consumers could not distinguish a missing page. The React UI has a not-found heading but that does not supply an HTTP status.

**Correction (private only):** `client/vercel.json` preserves public files, same-origin API and known client entry routes; unknown URLs now route to purpose-built, no-JavaScript `client/public/404.html` with status 404 and noindex. The same return-home link works without fonts, imagery or application scripts.

**Retest:** `node --test docs/verification/vercel-routing.test.mjs`: 3/3 contract tests, including all app-declared private routes, trailing slashes, API precedence, existing public URLs, unrelated/missing paths and fallback HTML. This checks declarative configuration, not deployed edge semantics. Before production, verify an isolated preview returns 404 with the custom page, existing authenticated deep links remain reachable without indexing, and public pages and API keep current statuses. Vercel routing reference: https://vercel.com/docs/build-output-api/configuration#routes

**Release call:** this evidence establishes a working baseline, not candidate qualification. Hold public multi-college rollout until the full candidate gates, physical driver/passenger GPS trial, data handling ownership, private preview and later approved release are confirmed.

The privacy observation in the table above describes the live baseline.
The private retention fix clears expired location projections as well as raw
samples, and candidate Privacy copy now describes that distinction. No live
data was modified or deleted in this audit.
