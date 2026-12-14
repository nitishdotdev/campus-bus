# Native analytics metrics

The platform Analytics tab reads `GET /api/super-admin/analytics`. It
uses the existing platform grant and MFA-verified session; the request
contains only an optional start and end calendar day. Dates are inclusive
in Asia/Kolkata, up to 90 days, ending no later than today. The default
is seven days including today. The response contains numeric aggregates
and source/update metadata only. A brief in-process cache smooths identical
reads; HTTP clients and shared intermediaries must not cache responses.

| Label | Source and meaning |
| --- | --- |
| Accounts created | Count of eligible user rows created in range, including provisioned users; not self-service conversion |
| Registered accounts | Current eligible user rows, with active account status shown separately; not active engagement |
| Registered colleges | College inventory, with enabled status reported separately |
| Colleges with trip activity | Enabled colleges with qualifying production trip starts in range |
| Registered buses | Non-archived fleet inventory; enabled does not mean currently running |
| Active trips / running buses | Qualifying current active production trip rows / unique assigned buses |
| Trips started | Qualifying trip start timestamps in range |
| Trips completed | Qualifying trip end timestamps in range with explicit completion reason; not completion rate |
| Explicit completion share | Completed trips divided by classified production trip endings in the selected period; administrative endings remain in the denominator and old unclassified endings are shown separately. No denominator means unavailable, not 0%. |
| New colleges with completed service | Colleges created in the selected period that completed a qualifying trip after their creation and before period end; compare with colleges registered in that period. This is an operational onboarding milestone, not user signup activation or a fixed-day cohort. |
| Daily activity | Calendar buckets for accounts created, trip starts and explicit completions, including genuinely empty days |

Scope: simulated trips and configured fixture-driven trips are excluded.
Active platform grants are removed from eligible user counts. Set
`ANALYTICS_EXCLUDED_ACCOUNT_IDS` server-side to the approved synthetic and
smoke account IDs (comma-separated positive integers, up to 100). Do not
publish IDs or guess them. Missing or invalid production configuration blocks
native growth totals without blocking operations or search diagnostics.
Migration 037 adds account exclusions by stable ID and reason: test, demo,
synthetic, smoke, or internal. Super Admin changes require MFA, recent
reauthentication and CSRF protection and are logged with old and new reasons.
Environment exclusions cannot be removed from the dashboard. Excluding an
account clears its optional consent and linked observations without changing
core records. Removing a rule does not revive historical signups or trips,
consent or deleted observations. Future consented activity can be measured
only if otherwise eligible. Unattributed college and fleet inventory is
shown separately as inventory, not used as an adoption measure.

This endpoint does not claim full-population signup retention, public landing conversion, anonymous sessions or paid-provider metrics. The consented signup cohort is a separate limited measure, defined below. See [Founder reporting](FOUNDER_REPORTING.md).

## Optional first-party activity observations

Disabled by default. After review, a valid fixture exclusion list and
`ANALYTICS_ACTIVITY_ENABLED=true` are required. No raw telemetry is sent
or stored in this table. Sources are new student route saves, student requests for a live route with an active production trip, production driver trip starts, and committed College Admin assignment creation. One observation per user, role
and IST day is retained for up to 91 calendar days including today.
Collection is best-effort: it never blocks or rolls back core actions, so
observations can undercount if storage is unavailable or workload limits
are reached. They do not measure driver completion or admin activation.

Daily active, weekly active and monthly active count distinct observed
accounts through the selected end date across 1, 7 and 30 IST days,
respectively. The student-only weekly measure covers either measured student action, not all transportation activity. Data younger than a window is reported as
insufficient history. First observed in retained data is **not** lifetime
activation. An old first record does not prove uninterrupted collection.

### Observed Day 1, 7 and 30 returns

The cohort day is each eligible account’s earliest observed action **in
retained data**, not its registration date or first-ever action. Only cohort
days in the selected period count, and an earlier retained observation
excludes the account from a later cohort. For each horizon, the denominator
includes only accounts whose exact return day is no later than the selected
end date and has fully closed in IST. The numerator is those same accounts
with any measured action on that exact return date. Multiple roles or
repeated actions do not count an account twice. No matured accounts means
insufficient history; matured accounts with no observed return means 0%.

This is a best-effort observed cohort, not a measurement of all CampusBus
users. The rolling retention window can move an account’s first observed
date forward; unavailable days and missed actions can distort the ratio.
Current platform grants and configured fixture accounts are excluded. The
endpoint returns only aggregate counts and dates, with no per-account rows.
It makes no new writes and stays behind the existing disabled-by-default flag.

## Feature counts and signup-date cohorts

Each instrumented feature is counted once per opted-in account per IST day.
For the selected dates, the dashboard counts distinct eligible accounts per
feature separately. A live route request is an API response with an active
production trip, not verified map attention, unique riders, location
collection, or viewing duration. Collection is best-effort and gated;
unobserved history is not a zero.

The separate signup cohort counts only self-service students who were
eligible and opted in on their IST signup date and whose grant is still
valid. Activation means any measured action from Day 0 through Day 7.
Day 1, Day 7 and Day 30 each require an action on that exact IST day. Every
denominator excludes immature cohorts, excluded test accounts, and
withdrawn/expired grants. Never extrapolate these figures to all signups.

## Campaign sources

Counts are distinct eligible, currently opted-in signed-in accounts by
first allowlisted tagged source in the selected dates. A touch is kept for
30 IST calendar days subject to withdrawal, and repeated tags do not
replace the first. This is not a count of visitors or new signups. The
client never records an anonymous visit, loads a third-party tracker, or
adds campaign values to authentication or signup requests. An authenticated
write sends only controlled source, medium and campaign labels; arbitrary
fields, URLs and referrers are rejected. No anonymous landing-to-signup
conversion is shown because there is no verified, consented guest visitor
denominator or link to a signup. Consent after signup cannot backfill it.
