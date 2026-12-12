# Canonical production domain cutover

Target: [mycampusbus.vercel.app](https://mycampusbus.vercel.app). The legacy Vercel alias stays attached until the new origin passes production acceptance and the owner separately approves retirement. This runbook does not authorize a deployment or a provider change.

## Before switching traffic

1. In [Vercel project domains](https://vercel.com/nitishsolves-projects/campus-bus-yjtp/settings/domains), confirm the new domain is assigned to the Production environment of `campus-bus-yjtp`. Inspect the legacy alias and the separate `campus-bus-yjtp.vercel.app` entry. If the project hostname redirects to the legacy alias, request approval to retarget or remove that redirect before detaching its destination.
2. In [Render environment settings](https://dashboard.render.com/web/srv-dc9bn5t9el5s73b8jmm0/env), verify the effective configuration, including connected environment groups, without exposing secret values. If both aliases must work during transition, use the two exact HTTPS frontend origins in the comma-separated `APP_ORIGINS` allowlist. Do not add a wildcard. With account mail enabled, set `ACCOUNT_MAIL_ORIGIN=https://mycampusbus.vercel.app` in the same approved change; it must be a member of the allowlist. Keep the existing account-mail API key and sender. The final Render Blueprint has only the new origin, so ensure any approved temporary overlap survives the chosen deployment process.
3. Keep Vercel production `CAMPUSBUS_BACKEND_ORIGIN` and `VITE_SOCKET_URL` pointing at the direct Render service, not the frontend. Leave `VITE_API_BASE_URL` unset or empty so browser API traffic stays same-origin. Preserve the matching proxy secret and preview/staging settings. Leave Render `PUBLIC_SITE_ORIGIN` unset for the split Vercel frontend topology.
4. Record effective pre-change settings privately, the current good frontend/backend revisions, and the planned rollback. Require explicit production approval, green checks on the release revision, and the normal release workflow. A PR's preview build does not satisfy production gates.

## Verify before approving retirement

- Confirm the homepage build revision exactly matches the Render `X-CampusBus-Revision` reported both directly and through `/api/ready` on the new origin. Run the existing three-role production smoke suite on that same release. With separately authorized test accounts, verify student, driver, college admin and super admin sign-in and dashboards, including applicable MFA. Existing host-only cookies cannot move between hostnames; previously signed-in users will need to sign in again on the new host.
- Verify signup, invitation or verification links where used, student and driver password recovery, and applicable email MFA. Verify an actual test inbox receives mail, any generated frontend links use the new host, and the corresponding flows finish there. Do not attach credentials or link tokens to evidence.
- Verify app requests and the CSRF-protected operations in the smoke suite, then check ticket-based direct Socket.IO connection and reconnection from the new host. With authorized test data and a physical device, verify driver GPS updates reach student and admin displays. Keep the previous host and preview origins separate from each other.
- Check HTTP/HTML canonical links, Open Graph and JSON-LD URLs, `robots.txt`, and `sitemap.xml` on production. Verify that the project-domain redirect targets the new host if retained. Update stale external links and monitoring only where authorized.

## Retirement and rollback

Keep the legacy alias and its required origin configuration until links issued for it have passed their applicable validity windows, or the owner explicitly accepts the impact and arranges reissuance. Do not assume one expiry period for every type of invitation or verification link.

After acceptance, obtain approval for the final Render allowlist change and permanent Vercel alias removal. Remove only the retired frontend origin from `APP_ORIGINS`; keep the new value in both `APP_ORIGINS` and `ACCOUNT_MAIL_ORIGIN`. Reverify readiness and the new-host smoke checks, then detach the legacy alias and confirm it no longer serves CampusBus. Retarget or remove any redirect that still points to it. Check the new host again after removal. Leave the direct Render service, preview domains, and deployment safeguards intact.

If readiness, managed redirects, auth, mail or sockets fail, stop the cutover. Keep the alias while restoring the last verified frontend/backend deployment pair and their compatible Render origin and mail configuration together, with approval. Re-run readiness and smoke tests before proceeding. Do not restore the database or change credentials for an origin-only rollback.
