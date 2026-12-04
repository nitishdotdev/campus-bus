# CampusBus landing page verification

[Desktop at 1440 px](desktop.webp) · [Mobile at 390 px](mobile.webp)

## Visual comparison

The supplied 1056 × 1494 reference was compared directly against Chromium at the same dimensions. The desktop page keeps the bordered navigation, asymmetric hero, stepped headline blocks, framed tracking preview, five-card feature row, three illustrated role cards, and a yellow closing banner with a bus and campus building. The screenshot at the reference dimensions captures the banner and ground line before the FAQ and footer.

The SVG artwork uses original paths and flat colors. Compared with the reference, the map and portraits use cleaner lines, the type uses the existing self-hosted Inter font, and the tracking panel has a prominent **Demo** badge and a keyboard-operable control that advances the fictional bus. The feature descriptions reflect the available product flows, including driver-to-transport-office incident reporting. Tablet and mobile stack the hero and role cards and provide a compact navigation menu.

## Browser and accessibility

Playwright checks nine viewport widths from 320 px to 1920 px, fragment navigation and focus, account redirects, mobile disclosure and keyboard interactions, reduced motion, and rendering with fonts and images blocked. The demo test verifies that it uses no fleet API, WebSocket or geolocation. Axe reported zero WCAG 2.2 AA rule violations on desktop and mobile, including the open mobile menu.

## Production-build measurements

Lighthouse 13.7.0 ran on loopback with mobile emulation and simulated throttling.

| Metric | Result |
| --- | ---: |
| Performance | 100 |
| Accessibility | 100 |
| Best practices | 96 |
| SEO | 100 |
| Largest Contentful Paint | 0.9 s |
| Cumulative Layout Shift | 0 |
| Total Blocking Time | 10 ms |

The existing anonymous session probe returns HTTP 401 and accounts for the best-practices deduction. The navigation audit did not measure INP. Field performance and physical GPS were outside this verification. The landing entry bundle is 92.57 kB gzip and the Leaflet and Socket.IO code loads with the protected dashboard routes.

The built frontend serves a valid robots file and a social preview image. Production-mode checks verified an indexable root and a `noindex` header on account and dashboard routes. The official CampusBus origin enables the canonical URL, absolute Open Graph URLs and sitemap when listed in production `APP_ORIGINS`. Alternate deployments can set `PUBLIC_SITE_ORIGIN` explicitly.
