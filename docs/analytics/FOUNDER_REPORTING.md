# Founder reporting

Use Asia/Kolkata for operational calendar boundaries, stored in UTC. Take
complete periods for comparisons and use stable days in each search provider's
reporting timezone. Include generation time, filters, complete-through date,
and each source's last successful sync. A failed source must not erase
previously verified readings or turn unavailable data into zeros.

## Report shapes

| Cadence | Read first |
| --- | --- |
| Daily | Registrations and daily active users (separate); active trips; outage and error summary; new feedback; single highest-impact action |
| Weekly | North Star; activation by role; matched-window acquisition and signup funnel; weekly active colleges; trip completion; Google and Bing separately; up to three actions |
| Monthly | D1/D7/D30 cohorts with sufficient follow-up; genuine returning use; sustained campus operations; usage against provider budgets; next experiment |

Mark experimental source data as such and avoid ranking or strong growth claims
from tiny samples. Show raw counts as context for percentages; a zero
denominator is unavailable, not 0%. Show coverage and missing sources.

### Definitions that must not be mixed

- **North Star:** distinct genuine students with an eligible meaningful
  transportation action during the seven-day report window. Page views,
  auth refreshes, synthetic users and demo events do not qualify.
- **Activation:** first committed eligible action after registration, scoped
  to the role; role definitions and reliable sources must exist before
  this metric is reported.
- **D1/D7/D30:** among activated subjects with adequate follow-up, the
  fraction performing an eligible action on the specified local calendar
  day offset. Unmatured cohorts are not a zero.
- **Active college:** a college with a verified genuine transport operation
  in the chosen window. Provisioned and active are different states.
- **Signup conversion:** matched successful visitor journeys divided by
  eligible distinct measured visitors. Preserve direct signup as a valid
  alternative path; a demo step is optional. Do not divide global signup
  counts by consent-limited web visitors.
- **Google/Bing:** keep provider totals and query/page tables distinct.
  CTR is aggregate clicks divided by aggregate impressions. Use a
  provider aggregate for position, or weight disjoint rows by impressions.
  Query-level reporting can omit rows, so it is not the total.

Do not configure a scheduled founder report until there is a verified
authorized read surface. Prefer existing provider connectors for external
sources and an approved first-party authenticated mechanism for native metrics.
Do not export individual trips, GPS, private messages or account data to an
agent, or create public access or authentication shortcuts for convenience.

## On-demand private report

In **Super Admin → Analytics → Founder report**, select Today, Last 7 days,
Last 30 days, or a custom range and open **View report**. Use a past custom
end date for a closed period. The text uses the currently visible aggregate
snapshot, with a timestamp, IST range, and explicit coverage limits. Copying
is a deliberate browser action; manual text selection works if the clipboard
is unavailable. There is no new API, persisted report, automatic delivery,
or external data transfer. If enabled and observed cohort data is available,
the report includes exact-day observed returns, not signup retention.
Acquisition, funnels, search, reliability and feedback are not included. Scheduled
delivery still requires a separately authorized aggregate-only reader.

## Optional scheduled cutoff

`FOUNDER_REPORT_SCHEDULE_ENABLED=true` and a valid, nonempty list of
test-account exclusions enable a daily seven-closed-day IST cutoff at
06:00 or the next running API tick. The existing Render process uses an
idempotent hourly tick and catches up when it wakes. No snapshot, identity,
delivery address, message or vendor payload is stored. Super Admin opens
the latest cutoff manually and data is recalculated under current consent
and exclusions. Inventory is current as of the read, not a historical
snapshot. The flag defaults to off and is not external delivery approval.
