# Student dashboard (neubrutalist redesign)

This note records how the student dashboard maps to the reference design and to the PRD. It is the place to check what was built, what was left out, and why.

## Scope

- Student pages only. The driver and admin dashboards keep their existing styles. The student stylesheet is scoped under `.nb` (`client/src/components/student/student.css`), and the only shared component changed is `LiveMap`, whose new controls are opt-in.
- No backend changes. The dashboard reads the endpoints that already exist: `GET /api/routes`, `GET /api/routes/:id/live`, `GET /api/announcements`, `GET /api/config`, and the Socket.IO route subscription.

## Reference item → implementation

| Reference item | Implementation | Notes |
| --- | --- | --- |
| Yellow header with logo, wordmark, divider, rotated "Student Dashboard" label | Built | Logo is an inline SVG. |
| Notification bell with unread count | Built | Count is unread announcements (see New Updates). |
| Profile control with name and dropdown | Built | Dropdown: account settings, change password, sign out. Theme toggle sits beside it in the header. |
| Sidebar: Dashboard, Available Buses, Routes & Stops, Schedules, Announcements, Settings, Logout | Built | Each item is a working route. The active item uses the yellow fill, black border and hard shadow. |
| Bus Chat | **Not built** | Not in the PRD, and the PRD forbids unrestricted student-to-driver messaging. No dead link is shown. |
| Saved Routes tile | **Replaced** | Not in the PRD. The fourth Quick Action is "Available Buses" instead. |
| Welcome banner | Built | Uses the signed-in student's full name. |
| Four statistic cards | Built | See the definitions below. |
| Live Bus Tracking map | Built | Leaflet with OpenStreetMap tiles. Markers come from accepted telemetry. Zoom, recenter and route selection are available. |
| Campus selector | **Replaced** by a route selector | The data model has no campus concept. Routes are the only grouping students can choose. |
| Tracked Bus panel | Built | Bus selector, status, next stop, ETA, last update, and View Full Route. |
| Quick Actions | Built | Track Bus Live, View Schedules, Routes & Stops, Available Buses. |
| Latest Announcements | Built | Real titles, previews, times, unread markers, and a View All link. |
| Available Buses page | Built | Search and trip filter. Track bus opens the dashboard map focused on that bus. |
| Routes & Stops page | Built | Route cards, route detail with live map, bus list, and stops in order. Route lines are labelled as schematic. |
| Schedules page | Built | Published departure times in Asia/Kolkata, with route and day filters. |
| Announcements page | Built | Read and unread state, mark one or all as read, and alert labelling. |
| Settings page | Built | Account details, theme on this device, and a link to the password change flow. |

## Definitions for the statistic cards

- **Active Buses**: buses with `tripActive` set, across the routes the student can access. Shows "Loading" until the first fleet snapshot, and "Unavailable" if the snapshot fails. Zero is a real zero.
- **Available Routes**: active routes returned by `GET /api/routes`.
- **Today's Trips**: published departures whose ISO weekday matches today in Asia/Kolkata. This is the timetable count, not a count of trips that actually ran.
- **New Updates**: published announcements that this browser has not marked as read.

## Tracking behaviour

- The map and Tracked Bus panel use the existing `useLiveBuses` hook, so statuses follow the shared freshness rules (LIVE, DEGRADED, STALE, OFFLINE, SCHEDULED).
- The Available Buses page and the stat cards use REST snapshots polled every 10 seconds. A bus is reported as connected only while the last poll succeeded, so a failed poll cannot display a bus as live.
- Positions are never drawn at a default coordinate, and nothing moves on a timer.

## Known limitations

- **Read state is per browser.** The server does not record announcement reads, so read state is kept in `localStorage` for each signed-in user. Reading on another device shows the item as unread again.
- **Schedules show the timetable only.** Timetable rows are not linked to trip records, so the schedule page shows no per-trip status. Live state is on the map.
- **Marker text.** Bus markers show the bus code. Status is conveyed by marker style (dashed for stale, grey for offline) and by text in the Tracked Bus panel and bus lists. The marker itself has no visible status word.
- **Fonts.** The reference's Archivo Black and Space Grotesk are named in the stylesheet but are not bundled. Headings fall back to Inter, which is bundled. Adding the two fonts would add dependencies, which CLAUDE.md asks to avoid without a reason.
- **Map tiles** come from OpenStreetMap. If tiles fail to load, the map shows a notice and keeps the buses and stops.
- **Registration identifiers** are not returned to students, so Available Buses does not show them.
- **Notification and profile preferences** are not offered because the server does not store them.

## Verification

See the "Student dashboard redesign" section of `TEST_REPORT.md` for the commands run and their results.

Screenshots from the final build are in `docs/verification/student-dashboard/`. They were taken with the sandbox's map tiles unavailable, so the map shows its notice rather than street tiles.

### Pre-launch verification distinction

An unavailable fleet request is not an empty fleet, and a failed session
restore is not a confirmed logout. Verify retry and expiry behavior in the
private resilience suite. Simulated browser positions only validate software
behavior; the physical-device GPS gate in `GPS_REAL_DEVICE_TEST.md` still applies.
