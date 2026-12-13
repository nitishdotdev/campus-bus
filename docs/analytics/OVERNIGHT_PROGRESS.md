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

### Founder reporting continuation

- Added a private on-demand Super Admin report for the selected analytics
  date range. It uses the existing MFA-scoped snapshot, no new endpoint, no
  persistent report files, and no external sends. Closed versus partial day,
  missing coverage, numerical zero, and unavailable fields remain distinct.
  Scheduled reporting and unsupported metrics are explicitly out of scope
  for this slice.
- Focused local evidence: 5 date/report unit tests and 4 Chromium dashboard
  checks passed, including 320 px layout, date changes, rejected clipboard
  recovery, and exclusion of college-only sessions. Uses synthetic fixtures.

### Independent seeded recovery

Exact draft `b9815f9ac6c52b6cc8590db183276aa91ace3224`, Node 22.23.5 and disposable
PostgreSQL 16.16: the backup/restore scripts matched row counts and content
fingerprints for all 35 tables, including two feedback rows (one withdrawn
and cleared) and three student/driver activity rows. Migration replay was
a no-op, and a second restore into a populated destination passed. A
same-count content change was detected. The previous app `5a49bb9` returned
readiness and successfully signed in Student, Driver and College Admin
accounts against the restored 031/032 schema. This did not use production
credentials, verify production Super Admin MFA, or establish a fresh Neon
production recovery point.

### Observed retention and recovery coverage

- Added first-observed daily cohorts with Day 1, 7 and 30 exact-day
  returns. Only cohorts whose follow-up day has closed in IST are counted
  for that horizon. The dashboard and private report distinguish insufficient
  history from a mature cohort with zero observed returns. This is retained
  action data, not signup retention or proof of uninterrupted collection.
  No raw account rows are returned and collection remains disabled by default.
- The standard disposable recovery drill now seeds synthetic feedback and
  activity rows for migrations 031/032 so fingerprint checks exercise both
  tables rather than only proving that empty tables restore.
- Local evidence: 13 PostgreSQL analytics checks, an independent populated
  recovery and three-role previous-release check, 5 Chromium founder analytics
  cases and 5 date/report unit checks passed. These are not production data
  or a substitute for exact-head hosted checks and a fresh production
  recovery point.

### Hosted browser regression repair

Hosted CI on `d25f9e0` passed 226 browser checks per engine; the same two
assertions failed in Chromium, Firefox and WebKit. The privacy test referenced
superseded copy and the section-picker test assumed only 12 destinations.
The repair keeps the public no-tracker cookie and network assertions, checks
the current disclosure, and verifies the names/values of all 14 destinations
while preserving keyboard, browser history, and 320px viewport coverage.
No application or collection code changed. Both repairs, private report and
observed retention passed four local Chromium checks on a disposable
PostgreSQL/API stack, plus scoped lint and E2E typecheck. The repaired revision
still needs the exact hosted three-browser matrix and separate release gates.
