# CampusBus route builder

The college administrator creates a route by naming it and adding start and end stops, with up to 198 intermediate stops. A stop can use coordinates confirmed from a place lookup or real coordinates entered by the administrator. Check the order and positions before saving. The API generates the internal route code and saves the route, ordered stops and audit entry together. Editing or reordering an existing stop retains its ID and its saved boarding preferences. Actually removing the stop clears references to that stop. Existing route codes, schedules, assignments, and enable/disable behavior are unchanged.

## Maps and optional providers

The existing Leaflet map remains the preview surface. The dashed line connects stop coordinates in order and is explicitly schematic. A road-following line is available only after a configured external router supplies geometry for the current draft. Moving or changing a stop makes that preview stale. The database stores the approved ordered stops and their coordinates, not transient provider geometry. Neither map mode verifies that a road is permitted or safe for campus buses.

Set these **server-side** variables only in an independently authorized environment:

| Variable | Expected provider |
| --- | --- |
| `GEOAPIFY_API_KEY` | Geoapify Free server key for search, reverse lookup and driving routes where custom origins are absent. |
| `ROUTE_BUILDER_PHOTON_ORIGIN` | Dedicated or licensed Photon-compatible HTTPS origin; if set, it handles place searches at `/api/` and reverse lookups at `/reverse`. |
| `ROUTE_BUILDER_GEOCODER_ORIGIN` | Dedicated or licensed Nominatim-compatible HTTPS origin, used when Photon is not configured; place search at `/search`, reverse lookup at `/reverse`. |
| `ROUTE_BUILDER_ROUTER_ORIGIN` | Dedicated or licensed OSRM-compatible HTTPS origin; provides driving geometry at `/route/v1/driving/`. |

Use bare origins without credentials, URL paths, queries, or fragments. Loopback HTTP is only for development and testing. Do not use the public Nominatim website or an OSRM demo service as production infrastructure. No provider should receive private rider information. In both new and saved routes, Find places sends the entered query when clicked. Selecting a match in a saved route only changes the draft; use Save stops to apply it. An administrator can opt into automatic searches in either editor. Leaving an unresolved stop entry sends the completed name, not individual keystrokes. When Photon is configured, enabling this option can include a known college stop as a location hint. A match still needs explicit confirmation; existing or manually entered coordinates are not automatically overwritten. Local college stop suggestions do not require a provider request. Choosing or dragging a map pin keeps its actual coordinates; when reverse lookup is configured, it sends the pin location for an address suggestion. Road previews send ordered coordinates only when explicitly requested.

Without an external geocoder, **Find places** searches the current college’s saved stop and route names across all pages. The API returns up to ten distinct labelled matches. This search cannot locate an arbitrary new street address. No query goes to an external service in this mode. Reverse lookup and road previews require their respective configured services.

Use **Choose on map** to place a stop, or **Capture stop GPS** on a secure device at the boarding point. Verify the reading before confirming. Selecting a result centers its numbered pin. Drag to adjust it, use **Undo placement** for the last adjustment, or use **Fit route** to check the order. **Save stops** applies changes to a saved route. A dashed line remains a schematic even when all stops have verified coordinates.

The three provider endpoints share a 20-request/minute per-administrator limit in each API process, with bounded provider time, concurrency and response sizes. Using a live provider and its licensing, regional coverage, access controls, and service limits must be verified in a separately approved environment. Keep the project on the free plan and verify coverage with public landmarks.

## API

Authenticated college administrator actions under the existing CSRF/session guards:

- `GET /api/admin/route-builder/capabilities`: returns configured feature flags (not an upstream health check).
- `POST /api/admin/route-builder/geocode`: `{ query, near? }` returns bounded candidate `matches` containing `label`, `lat`, and `lng`. A location hint, when supplied, may be used by Photon. Selecting a candidate is explicit.
- `POST /api/admin/route-builder/reverse`: `{ lat, lng }` returns an address suggestion when available. It never moves the selected pin.
- `POST /api/admin/route-builder/preview`: `{ stops: [{ position, name, lat, lng }] }` returns `geometry`, `distanceM`, and `durationS` on success. Wrong input, no road route, and an unavailable provider are distinguishable.
- `POST /api/admin/routes`: `{ name, stops }` creates the route atomically. Existing clients still use `{ code, name }`; saved route management and trip/assignment guards continue through the existing endpoints.

Document CI evidence on the draft PR. Deterministic tests use an isolated database and controlled upstream responses, not an actual provider or production infrastructure.

Provider references: [Nominatim public service usage policy](https://operations.osmfoundation.org/policies/nominatim/) and [OSRM route API reference](https://project-osrm.org/docs/).

## Stack and verification baseline

This increment builds on [Phase 3 draft #31](https://github.com/nitishdotdev/campus-bus/pull/31) at `5853cf1c7e9ae06965bc82c0086f1c261bfd0a7d`. Its [verified CI](https://github.com/nitishdotdev/campus-bus/actions/runs/48819408832) passed 132 tests in each of Chromium, Firefox, and WebKit, 410 PostgreSQL-backed server tests and 47 shared tests. Migration and rollback, restore drill, lint, typecheck, build, and dependency audits also passed. The baseline was not merged or deployed by this work.

[PR #19](https://github.com/nitishdotdev/campus-bus/pull/19) is already inherited. It supplies the existing tile referrer policy, Leaflet rendering and real-coordinate safeguards, but not a place search or road-routing service.
