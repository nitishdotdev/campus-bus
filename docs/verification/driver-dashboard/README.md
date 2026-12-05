# Driver dashboard screenshots

Captured locally on December 5, 2026, with headless Chromium 156 and seeded driver, bus and route records. The active-trip capture uses browser-controlled coordinates and real OpenStreetMap tiles. Route names and schedules are development fixtures.

| Viewport | Light theme | Dark theme |
|---|---|---|
| 320 × 640 | [Dashboard](driver-light-320x640.jpg) | |
| 360 × 800 | [Dashboard](driver-light-360x800.jpg) | |
| 390 × 844 | [Dashboard](driver-light-390x844.jpg) | [Full page](driver-dark-390x844-full.jpg) |
| 430 × 932 | [Dashboard](driver-light-430x932.jpg) | |
| 768 × 1024 | [Dashboard](driver-light-768x1024.jpg) | |
| 1024 × 768 | [Dashboard](driver-light-1024x768.jpg) | |
| 1280 × 720 | [Dashboard](driver-light-1280x720.jpg) | |
| 1366 × 768 | [Dashboard](driver-light-1366x768.jpg) | |
| 1440 × 900 | [Dashboard](driver-light-1440x900.jpg) | |
| 1536 × 1024 | [Dashboard](driver-light-1536x1024.jpg), [active trip](driver-light-active-1536x1024.jpg) | [Dashboard](driver-dark-1536x1024.jpg) |
| 1920 × 1080 | [Dashboard](driver-light-1920x1080.jpg) | |

## Reference comparison

The desktop version retains the yellow masthead, driver profile and sidebar, blue welcome banner, four coloured stat cards, map and current-trip columns, and three action panels. CampusBus uses its own illustrations and Inter typography, and labels the map, GPS freshness and unavailable controls. The real map and taller status content can move the bottom action panels below the first screen. Phones collapse the sidebar into a menu and put Trip Controls above the map. The active-trip image shows a marker from an accepted GPS sample.

The original three PNGs record the recovered commit before the mobile and GPS follow-up. The JPGs show the updated implementation.

To recapture the JPGs from the repository root after setting up the local browser-test database:

```bash
CAMPUSBUS_DRIVER_SCREENSHOTS=/tmp/campusbus-driver-captures npm run test:e2e -- zz-driver-release.spec.ts
```
