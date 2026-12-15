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

### Dedicated Google property identity (alternative to Google user OAuth)

Use only if the CampusBus owner can grant the dedicated service account appropriate
read access to the verified exact URL prefix. Never grant it ownership or
domain-wide delegation and do not reuse a StudyKarle service account. Use the
least privileged provider role that supports the required reports; leave any
unavailable probe unavailable rather than silently expanding permissions.
Follow Google's [server-to-server OAuth guide](https://developers.google.com/identity/protocols/oauth2/service-account)
and [Search Console read scope](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing).
Keep key material only in the private Render service environment after activation
approval. Do not submit key material to chat, CI, Vercel, or source control.

Choose exactly one mode: all three existing Google user OAuth settings, OR
`SEARCH_GOOGLE_SERVICE_ACCOUNT_EMAIL` and `SEARCH_GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`
with optional `SEARCH_GOOGLE_SERVICE_ACCOUNT_KEY_ID`. The latter is a dedicated
Google-issued RSA PKCS#8 key; the server signs a five-minute assertion for
Google's fixed token endpoint and uses the read-only Search Console scope.
Google key creation is subject to the owner's organization policies; if blocked,
do not weaken those settings. This is a supported authorization flow, not proof
that account access or API calls have succeeded. Keep sync off until both the
exact property grant and approved protected runtime have been validated.
To disconnect, disable sync, remove property access, delete/revoke the dedicated
key through Google Cloud, and remove the runtime secret.

Microsoft's [Bing Webmaster API access guide](https://learn.microsoft.com/en-us/bingwebmaster/getting-access)
documents user-delegated OAuth or an account-wide API key, not an app-only
managed identity. Use Bing's own read-only OAuth flow with owner consent and
direct protected secret entry; do not copy credentials from StudyKarle or a
reporting connector. Do not substitute the account-wide API key.

### Temporary owner-only authorization

The optional bootstrap is disabled by default. To use it for a supervised run,
set `SEARCH_OAUTH_BOOTSTRAP_UNTIL` to a UTC timestamp less than one hour in
the future on the existing private Render service. Leave `SEARCH_SYNC_ENABLED`
unchanged/off until the intended read-only provider checks succeed. Never
enable the bootstrap in CI or on a preview that uses real secrets.

For Bing, reuse its registered client and keep the exact HTTPS redirect
`https://mycampusbus.vercel.app/super-admin/search-authorization`. Do not
substitute a public token catcher. Authenticate through Super Admin with MFA,
then open that exact page and request only `webmaster.read`. The provider's
initial callback necessarily uses the standard query string with a short-lived
code and OAuth state; the standalone page immediately removes the query,
loads no analytics, and does not send a referrer. It does not change the main
session cookie's SameSite setting. The protected exchange requires a second
password + authenticator confirmation in the same Super Admin session; the
server consumes single-use state before calling Bing.

A successful isolated property/refresh/report check allows the owner to copy
the refresh token once, directly into the corresponding secret field on Render
and nowhere else. Do not read back, log, screenshot or share the clipboard.
A report with zero rows can confirm API access but is not evidence of traffic.
The same temporary page can check an already-stored Google grant without
revealing its values. Successful Google reads do not prove OAuth publishing
mode or future token lifetime; check the consent state separately.

Remove the temporary deadline after use. A restart without the flag disables
all bootstrap APIs. It is also safe to remove the bridge in a follow-up release:
steady-state reporting needs only the saved refresh credentials and does not
use the callback.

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

