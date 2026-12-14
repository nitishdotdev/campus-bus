# Integration status and verification

| Source | Status | Before enabling |
| --- | --- | --- |
| PostgreSQL / API | Existing operational source; growth metrics must pass independent checks | Use synthetic data in a disposable DB, compare aggregates with SQL, and verify authorization |
| Vercel Web Analytics | Not enabled by this draft | Confirm project plan, consent, handled-route coverage, and the actual filtered network payload |
| Vercel Speed Insights | Not enabled by this draft | Confirm project plan, payload privacy, real-user sampling and exclusions |
| PostHog | Deferred until collection, consent withdrawal, deletion and under-18 controls pass review | Do not load SDK, enroll a service, or send identified events prematurely |
| Google Search Console | Canonical property not visible to the connected reporting account | Verify exact production URL-prefix property; reconnect only that property's reporting access |
| Bing Webmaster Tools | Canonical property not visible to the connected reporting account | Import verified Search Console property or use Bing-issued verification |
| IndexNow | Production proof and five guards passed; HTTP 202 key validation pending | Reuse the guarded script for meaningful public content changes only |
| Sentry / Clarity | Deferred | Prefer existing first-party diagnostics; no new session recording |

## Search ownership

1. Open [Google Search Console](https://search.google.com/search-console)
   and choose or add URL prefix `https://mycampusbus.vercel.app/`. Do not
   ask for DNS control of `vercel.app`. If required, use a Google-issued
   ownership proof; for a meta tag, retain the exact tag on the production
   homepage for rechecks. Do not invent a verification token.
2. Confirm the property. In Sitemaps, submit `sitemap.xml` once if it is
   not already submitted. Check the homepage and `/features` with URL
   Inspection independently. Sitemap acceptance does not prove indexing.
3. Open [Bing Webmaster Tools](https://www.bing.com/webmasters/). Import
   this exact property from verified Search Console or use Bing-issued
   ownership proof. Verify the sitemap before submitting it again. Inspect
   public URLs in Bing; never request indexing of demo, auth or dashboard URLs.
4. Confirm that the reporting identity sees the canonical property in both
   tools. Select that exact property in the connected reporting tools;
   never substitute portfolio or StudyKarle. Until then, show *not connected*
   and *indexing unknown*.

Release baseline `5a49bb9`: all 13 sitemap routes returned HTTP 200,
self-canonical and without rendered noindex. Dashboard, auth and demo routes
checked were noindex. The tagged homepage canonical omitted UTM parameters.
The production IndexNow proof matched and all five guard tests passed. On
2026-12-14, the guarded IndexNow submission for `/`, `/features`, and
`/live-bus-tracking` on this exact production revision returned HTTP 202
(key validation pending). This is neither key acceptance nor confirmation of
indexing. Google and Bing sitemap submission and processing could not be
confirmed: the exact URL-prefix property was absent from both reporting
accounts, and the Bing browser was signed out. Do not resubmit with retries.

The final section of `docs/SEO_AEO_GEO_HANDOFF.md` supersedes its earlier
IndexNow implementation status. Reuse `npm run seo:indexnow -- /changed-page`
to dry run. A network submission separately requires the correct deployed
revision and a meaningful public change. A 200 response is receipt, not
indexing; 202 means validation is pending, and 429 requires backing off.

Official docs: [Google ownership](https://support.google.com/webmasters/answer/9008080),
[Search Analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query),
[Bing verification](https://www2.bing.com/webmasters/help/add-and-verify-site-12184f8b),
[Bing Webmaster API](https://learn.microsoft.com/en-us/bingwebmaster/),
[IndexNow protocol FAQ](https://www.indexnow.org/faq).

## Cost guardrails

[Vercel Hobby](https://vercel.com/docs/plans/hobby) lists 50,000 Web
Analytics events and 10,000 Speed Insights data points monthly.
[PostHog](https://posthog.com/pricing) advertises 1 million free analytics
events monthly. These are published limits, not a confirmation of project
eligibility, current billing configuration or automatic caps. No new
vendor cost arises from this draft because it sends no vendor events.
Recheck provider terms, inspect existing shared usage and confirm hard
limits or deliberate disabling before switching anything on.

## Overnight provider and monitoring checks

- An isolated Chromium replay with a synthetic HttpOnly, Secure, SameSite
  cookie at Path=/ showed that both stock Vercel scripts' same-origin
  loader and collector requests carried the cookie. Removing URL queries
  and setting `Referrer-Policy: no-referrer` does not change cookie
  credentials behavior. Speed Insights additionally serializes browser
  attribution outside its documented hook. No live collector received
  data. Hold both SDK mounts until a supported transport can be verified
  against these cases. Do not relax CSP or use the deprecated direct
  `v1/vitals` intake to force activation.
- [Vercel Analytics pricing](https://vercel.com/docs/analytics/limits-and-pricing)
  and [Speed Insights pricing](https://vercel.com/docs/speed-insights/limits-and-pricing)
  depend on team plan and limits; the basic Speed Insights cap documented
  is 10,000 events per rolling 30 days shared across the team. Confirm
  actual eligibility, usage and billing in the existing Vercel account.
  Observability Plus is off; this is not proof of the two analytics toggles.
- Render production still has Auto-Deploy off and the readiness route
  configured. Current metric access showed CPU and memory samples, but
  no HTTP count or latency series in the checked window. Do not treat
  missing series as zero. Neon is on PostgreSQL 16 with a six-hour
  configured history; that is not a tested production recovery point.
- Continue using server and browser first-party diagnostics. Log-based
  availability and the existing System health page are not proof of
  end-to-end transport availability. No Sentry or Clarity enabled.
