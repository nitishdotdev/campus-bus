# Google and Bing search reporting

Production property: `https://mycampusbus.vercel.app/`. Do not grant access to
another site or substitute another site if this one is missing.

## Owner setup (do not paste credentials into chat)

1. Open [Google Search Console](https://search.google.com/search-console/).
   Add the exact URL-prefix property if it is missing, choose HTML tag, and
   publish Google's exact public verification tag on the canonical homepage.
   Verify ownership. In Sitemaps, submit `sitemap.xml` once if absent. Check
   the provider's status and last read date separately from URL Inspection.
2. Open [Bing Webmaster Tools](https://www.bing.com/webmasters/), sign in to
   the existing account, import the verified Google property or complete
   Bing's own verification, and verify or submit that same sitemap. Inspect
   homepage and public feature URLs in each provider; noindex demo or
   sign-in URLs and IndexNow receipts are not indexing evidence.
3. The existing reporting connector is not the application's OAuth client and
   cannot delegate its token to CampusBus. For direct application reporting,
   register or reuse an owner-controlled credential using
   [Google's Search Console authorization guide](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing)
   with `https://www.googleapis.com/auth/webmasters.readonly`; for Bing use
   Settings → API Access → OAuth Client and the read-only consent in
   [Bing's OAuth guide](https://learn.microsoft.com/en-us/bingwebmaster/oauth2).
   Verify grant scope and the property before activation. Do not use
   manage/write scopes for routine reporting or enroll in a paid product.
4. Use the production Render service's private environment settings for the
   `SEARCH_GOOGLE_*` and `SEARCH_BING_*` variables in `.env.example`. Never
   put credentials in Vercel, build variables, the browser, tracked files or
   logs. Toggle `SEARCH_SYNC_ENABLED` only after authorized setup and an
   approved release. Leave it disabled in previews and CI.

## What the dashboard measures

Only MFA-verified platform sessions can request reports. The property and
provider hosts are fixed; clients may request bounded dates, not another
site, URL or tenant. The API is read-only and does not submit sitemaps.
Google is final web-search data only. Provider clocks, surfaces and reporting
lag differ; engines are not directly comparable and totals are not combined.
Unknown data is not zero. CTR is clicks divided by impressions when the
denominator is available and nonzero. Google may omit anonymized queries;
the feature further restricts query labels to reviewed public product terms
with at least 10 impressions. Page links and labels are allowlisted.

The existing production API process refreshes the default snapshot hourly
while running and after a restart. Other valid date ranges fill a bounded
in-memory cache on demand. The cache, bounded provider requests, retry
cooldowns and request limits require no new infrastructure. A free hosting
instance can sleep; do not add a paid cron or keepalive. Historical cache is
not persisted across restarts. If a provider refuses access its snapshots are
discarded; short-lived saved snapshots for transient errors are dated and
clearly marked stale. Fixture browser data is not production data.
