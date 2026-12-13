# Ghaziabad demo geography

The public demo shows a fictional service along the GT Road corridor. It does not claim a campus, partnership, timetable, transit permit or live GPS fix. These are **roadside waypoints near landmarks**, not surveyed pickup bays or station entrances. Never use these routes for navigation or real vehicle operation.

## Data and licence

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The derived coordinates and road line extracts in `client/src/demo/geography.ts` and `demoStreets.ts` are offered under that licence, separately from application code. The Leaflet map displays attribution. Extracted 2026-12-13. Coordinates use WGS84 latitude, longitude.

- [DMRC station sequence](https://delhimetrorail.com/pages/career/present-network) and [OSM station nodes via Overpass](https://overpass.kumi.systems/api/interpreter?data=%5Bout%3Ajson%5D%5Btimeout%3A25%5D%3Bnode%5B%22railway%22%3D%22station%22%5D(28.64%2C77.31%2C28.70%2C77.44)%3Bout%3B). The Overpass response reported a 2026-07-28 data snapshot.
- Background: [BBBike New Delhi OSM GeoJSON](https://download.bbbike.org/osm/bbbike/NewDelhi/NewDelhi.osm.geojson.xz), archive dated 2026-12-13 03:08:47 UTC. Retained contiguous in-bounds parts within (28.663,77.329)–(28.687,77.422) of major roads, street connectors, longer residential/unclassified streets, rails and rivers. Rounded to 0.00001°, simplified at approximately 6 m. This is a bounded corridor map, not full street coverage. It uses no community tile downloads, account, API key, background tracking, device geolocation or per-view routing.
- Driving geometry: one non-commercial demonstration request to [FOSSGIS OSRM](https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server) for the stations below, then the reverse sequence without duplicating the last waypoint. Use [OSRM Route API](https://project-osrm.org/docs/v5.24.0/api/) `/route/v1/driving/{longitude,latitude;…}?overview=false&steps=true&geometries=geojson&continue_straight=true`. Keep ordered step coordinates per leg, remove consecutive duplicates and round to 0.000001°. The result includes 14 directed segments. Return legs are routed independently, not reversed straight lines. No runtime dependency on that demo server. For commercial refreshes, run your own OSRM instance or use a provider licensed for that use; do not use the demo server as production infrastructure.

| Station | OSM node | Station coordinate | Road snap (metres) |
|---|---:|---|---:|
| Shaheed Nagar | 6397652316 | 28.6766619, 77.3339154 | 9.1 |
| Raj Bagh | 6397652321 | 28.6770876, 77.3468279 | 9.3 |
| Rajendra Nagar | 6397652320 | 28.6776112, 77.3581426 | 9.7 |
| Shyam Park | 6397652319 | 28.6782281, 77.3706454 | 10.8 |
| Mohan Nagar | 6397652318 | 28.6785372, 77.3840026 | 8.2 |
| Arthala | 6397652315 | 28.6769990, 77.3918919 | 7.9 |
| Hindon River | 4951104873 | 28.6734288, 77.4065374 | 30.0 |
| Shaheed Sthal | 9144051094 | 28.6706449, 77.4154736 | 12.5 |

Test all fixtures after refreshing: every leg must connect exactly to both stops and the next leg including closure. Any edited coordinate outside the supported landmarks invalidates cached routing. Keep synthetic operations isolated in memory; no production fallback is permitted.
