# Route builder provider setup

## Geoapify Free

Set `GEOAPIFY_API_KEY` on the backend only and redeploy the API. Use a dedicated [Free project](https://www.geoapify.com/pricing/) without a paid plan. Its key goes only to the tenant worker. Keep it separate from the public map tile key. The editor attributes Geoapify and OpenStreetMap. No provider account is created by the application.

The API uses Geoapify search, reverse and driving routes on `https://api.geoapify.com`. Explicit custom origins take precedence per operation. The Free plan permits commercial production use with attribution, up to 5 requests per second and 3,000 credits per day. Requests are paced in the serving worker. Check the project dashboard for daily consumption across restarts. Budget one credit per search or reverse lookup and one per driving leg plus distance surcharges. Do not enable paid overages. A throttled request leaves manual placement available.

## Custom providers

Configure backend origins only, with HTTPS and no path, credentials, query or fragment. Development also accepts loopback HTTP. Use a private service or a contracted gateway that enforces your provider's license, aggregate quotas and geographic coverage. A gateway can inject a secret upstream. Do not put keys into a Vite variable. Restart the API after changing configuration.

| Optional variable | Interface | Operational constraint |
| --- | --- | --- |
| ROUTE_BUILDER_PHOTON_ORIGIN | [Photon](https://github.com/komoot/photon) GeoJSON at /api/ and /reverse | Takes precedence for autocomplete, nearby hints and reverse lookup. The public demo has no guaranteed service or fixed commercial allowance. Public demo hosts are blocked. |
| ROUTE_BUILDER_GEOCODER_ORIGIN | [Nominatim](https://nominatim.org/release-docs/latest/api/Overview/) JSONv2 search and reverse | Explicit search only. [Public policy](https://operations.osmfoundation.org/policies/nominatim/) prohibits client autocomplete and caps all app requests at one per second. Public endpoint is blocked. |
| ROUTE_BUILDER_ROUTER_ORIGIN | [OSRM](https://project-osrm.org/docs/v5.24.0/api/) route/v1/driving | Use a private instance or licensed gateway. The public demo is blocked. A successful preview is not verified geometry for ETA. |

Self-hosted software has operational costs. No paid plan is assumed. Check data licensing, attribution including [OpenStreetMap](https://www.openstreetmap.org/copyright), capacity and regional coverage before rollout.

## Verification and privacy

Use an authorized college administrator. GET /api/admin/route-builder/capabilities reports configured modes only, not uptime. Search for two public landmarks, verify the correct district, pin and reverse lookup, inspect ordered stops and test a failed lookup. Check driving lines against known roads. Test disabled providers by removing the optional variables from a disposable instance. Never use student homes in diagnostics.

The shared search, reverse and road request budget is 20 per signed-in administrator per minute per server process. A process caps concurrent upstream requests at eight. Enforce stricter limits across replicas at the gateway. The server retains up to 128 validated lookup responses in memory keyed by college and request, reusable for 60 seconds. Expired entries are purged on subsequent successful insertions. Place text, hints and coordinates can identify people. Use only approved origins and disable raw URL logging on the gateway. Routes can still use verified manual coordinates without external calls.
