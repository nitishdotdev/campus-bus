# Growth intelligence continuation

Branch: `feat/campusbus-growth-intelligence` · [draft PR #76](https://github.com/nitishdotdev/campus-bus/pull/76).
Baseline main and production: `5a49bb9b476fc0494eeecebf5883378dff6fe394`.
Use the actual PR head for verification; neither committing to this branch
nor opening the draft authorizes deploying the changes.

## Implemented in this draft

- Controlled campaign parser, pure 30-day first/last-touch reducer, and
  UTM-tagged signup regression. No vendor events, attribution storage or identities.
- Super Admin aggregate endpoint and Analytics tab, reusing the existing
  platform session and grant. Local range selection, charts/tables, coverage,
  loading, empty and error states. No dependency or migration.
- Verification and copy-ready [property setup](INTEGRATIONS.md),
  [metric definitions](METRIC_DEFINITIONS.md), [privacy gate](PRIVACY.md), and
  [founder reporting](FOUNDER_REPORTING.md).

## Resume in order

1. Read the draft's exact-head CI and review the complete diff. Existing
   Chromium, Firefox, WebKit, verification and recovery gates stay unchanged.
   Targeted tests do not replace the hosted matrix.
2. In an isolated preview or through a synthetic, disposable PostgreSQL
   fixture, verify metric math and authorized/unauthorized flows.
   Never exercise test mutations on production. Confirm server-only fixture
   exclusions before interpreting real production reports.
3. Add product event/consent collection only after independent privacy
   review and the age-eligibility, network-payload and deletion gates.
   Vercel's account connector did not establish its plan or analytics toggles;
   validate supported vendor transport before turning it on. Do not use the
   deprecated manual Speed Insights intake for a new implementation.
4. Verify Search Console and Bing access for the canonical property before
   implementing recurring search ingestion. Leave unsupported providers
   explicitly unavailable. Do not submit URLs just to generate evidence.
5. Remaining: true adoption/retention/conversion, first-party event
   ingestion, secure scheduled reports, feedback inbox, any new monitoring
   signals, owner permission review, and exact-revision release acceptance.
