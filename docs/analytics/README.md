# Growth intelligence

Status: work in progress. This branch does not enable any external tracking
provider. Never present an unconfigured source as a measured zero. The release
baseline is CampusBus v1.0.0 (`5a49bb9`); no production change is implied by
this branch or its draft pull request.

## Reporting boundaries

- Account and operations metrics come from committed PostgreSQL records.
  Registrations are not activity. Simulated trips and demo visits are not
  production adoption. An existing session or page view is not activation.
- Search reporting uses separate Google and Bing datasets. Sitemap submission
  does not prove indexing; query rows can be omitted by providers. Keep each
  source's date window, property, and refresh time alongside its numbers.
- Native read access stays behind existing Super Admin authorization and MFA.
  College administrators never receive cross-tenant aggregates. No public
  reporting endpoint or shared credentials for agents.
- No third-party recording, autocapture or tracking on authenticated, GPS,
  account, demo-dashboard or admin pages. Do not activate a vendor until
  consent, minors safeguards, network payloads, deletion and spend are verified.
- First-party error monitoring is already present. Extend that before adding
  overlapping vendor scripts. Do not send coordinates, session material,
  account details, exact routes, or arbitrary URLs and text to a provider.

## Initial checkpoint

The acquisition module validates deliberately registered UTM values without
modifying URLs, collecting events, persisting data, or changing signup payloads.
It models a 30-day first-touch and last non-direct touch window. A direct visit
preserves existing attribution; expiry and consent withdrawal drop it. This
module is not wired to collection, so attribution figures are unavailable.

Example controlled launch links (not published from here):

- Instagram Story: <https://mycampusbus.vercel.app/?utm_source=instagram&utm_medium=social&utm_campaign=public-launch-2026-12&utm_content=story>
- LinkedIn: <https://mycampusbus.vercel.app/?utm_source=linkedin&utm_medium=social&utm_campaign=public-launch-2026-12&utm_content=launch-post>
- X: <https://mycampusbus.vercel.app/?utm_source=x&utm_medium=social&utm_campaign=public-launch-2026-12&utm_content=launch-post>
- WhatsApp: <https://mycampusbus.vercel.app/?utm_source=whatsapp&utm_medium=community&utm_campaign=public-launch-2026-12&utm_content=team-share>
- GitHub: <https://mycampusbus.vercel.app/?utm_source=github&utm_medium=referral&utm_campaign=public-launch-2026-12&utm_content=readme>

Next: review the authorization and data source of native dashboard metrics,
then verify consent-denial and payload canaries in the exact hosted preview
before wiring any collection. Do not use live personal records as test data.
