# Integration status and verification

| Source | Status | Before enabling |
| --- | --- | --- |
| PostgreSQL / API | Existing operational source; growth metrics must pass independent checks | Use synthetic data in a disposable DB, compare aggregates with SQL, and verify authorization |
| Vercel Web Analytics | Not enabled by this draft | Confirm project plan, consent, handled-route coverage, and the actual filtered network payload |
| Vercel Speed Insights | Not enabled by this draft | Confirm project plan, payload privacy, real-user sampling and exclusions |
| PostHog | Deferred until collection, consent withdrawal, deletion and under-18 controls pass review | Do not load SDK, enroll a service, or send identified events prematurely |
| Google Search Console | Canonical property not visible to the connected reporting account | Verify exact production URL-prefix property; reconnect only that property's reporting access |
| Bing Webmaster Tools | Canonical property not visible to the connected reporting account | Import verified Search Console property or use Bing-issued verification |
| IndexNow | Existing production proof and local guard tests verified; submission not attempted | Reuse the guarded script for meaningful public content changes only |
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
The production IndexNow proof matched; guarded dry-run deduplication and
5 existing IndexNow tests passed. No declaration about indexing or field CWV.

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
