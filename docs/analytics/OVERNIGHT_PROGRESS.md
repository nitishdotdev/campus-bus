# Overnight Growth Intelligence progress

Branch `feat/campusbus-growth-intelligence`, [draft PR #76](https://github.com/nitishdotdev/campus-bus/pull/76).
Baseline production and main `5a49bb9b476fc0494eeecebf5883378dff6fe394`.
Previous verified draft checkpoint `ab86aeb7949091b2d64f73b9a5dd6d387991bd19`;
check the PR for the current exact commit. Production stays unchanged pending
security, hosted CI, permissions, and recovery gates.

## Delivered before the overnight sprint

- Super Admin account, college, bus, and trip aggregates with bounded IST dates.
- Tested campaign value handling. Real isolated signup with UTM tags returned
  HTTP 201 and sent no UTM fields to the signup API. No attribution storage.
- Node 22 build/typecheck, 9 PostgreSQL analytics checks, 7 unit checks and
  12 local Chromium checks passed. Hosted candidate CI run
  [49142378340](https://github.com/nitishdotdev/campus-bus/actions/runs/49142378340).
- Thirteen live sitemap routes passed canonical and indexing-eligibility
  checks; IndexNow proof and offline tests passed. Indexing is unverified.

## Overnight milestones

1. Added first-party feedback Settings form and hardened, MFA-scoped platform
   inbox. Includes categories, optional rating, state filters, pagination,
   five submissions per account per 24 hours, user content withdrawal,
   plain-text rendering and 90-day TTL. Withdrawal clears text and ratings,
   retains a short quota receipt, and removes items from the inbox.
   Demo routes omit the form. Migration `031_feedback.sql` is additive.
2. Added narrowly scoped activity recording, default disabled. Only new
   route saves by students and production trip starts by drivers qualify.
   No browser ingestion endpoint, external transfer, coordinates, route ID
   or trip ID in evidence. Configured fixture accounts are excluded.
   One row per account, IST date, and role. Migration
   `032_meaningful_activity.sql` is additive. Missing history remains null.
3. Kept Vercel Web Analytics and Speed Insights off. Local stock SDK replay
   attached a scoped synthetic session cookie to script and collector
   requests; no production requests were sent. PostHog, Sentry and Clarity
   remain off. No financial commitments.
4. Added IndexNow demo exclusions to the local guard. No sitemap submission
   or search provider account changes. The connected Google/Bing identities
   do not show the canonical reporting property. Verified owner steps:
   [Integrations](INTEGRATIONS.md).

## Verification and remaining release gates

- Run the production build, focused PostgreSQL, migration and rollback
  tests, disposable recovery drill and hosted 3-browser matrix on the
  combined revision. A local restore does not replace a fresh verified
  production recovery point before any deployment.
- Keep `ANALYTICS_ACTIVITY_ENABLED` off until privacy and eligibility review,
  production exclusions, retention controls and exact-head release gates.
  This slice is measured usage only, not complete activation, conversion
  or retention. See [Metric definitions](METRIC_DEFINITIONS.md).
- Before a production change, owner/provider work remains for Google/Bing
  ownership where required and Vercel billing eligibility; provider transports
  need privacy fixes. No provider app key is needed for native metrics.
- Next: exact-head CI diagnostics; audit production recovery and any
  format migration; add approved coverage for College Admin activity and
  meaningful-action cohorts; only then connect a secure report reader.
  Conversion, campaign persistence through signup, advanced search
  aggregation, external performance, field GPS and full end-to-end signoff
  remain separate evidence items. Never manufacture data for those gaps.

### Local verification observations

- Combined focused suite: 67 PostgreSQL tests including platform access,
  feedback withdrawal, migration, and compatibility. Local recovery
  restored and matched contents of all 35 tables; migration replay was
  idempotent. This used disposable fixtures, not a production restore.
- Privacy cross-review: feedback router moved after the standard
  Super Admin router to preserve idle refresh, and the public privacy
  notice now describes first-party measurement and feedback retention.
  First-party measurement still has a policy and eligibility blocker;
  default remains off. Activity counts are explicitly partial.
