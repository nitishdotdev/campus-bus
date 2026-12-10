# DESIGN.md — CampusBus design standards

These standards apply to every page and component in `client/`. They describe the code as it exists. When a standard
and a screen disagree, fix the screen. Change a standard here only when the change is deliberate and reviewed.

## Visual identity

- The style is neubrutalist: flat colour, 3px black borders, hard offset shadows (no blur), radii of 4–10px.
- Do not add gradients, glassmorphism, decorative blobs, or animation that carries no information.
- Shadows are hard and offset: `4px 4px 0 #000` on buttons, `6px 6px 0 #000` on cards. Do not add blur shadows.
- Dark theme keeps the same structure; borders become light and the paper colour becomes near-black.

## Tokens

Use tokens. Do not repeat raw colour values in component rules.

| Scope | Where | Examples |
|---|---|---|
| Shared (student, driver, public, auth) | `client/src/styles/app.css` | `--color-text`, `--color-surface`, `--color-raised`, `--color-accent`, `--color-danger`, `--color-focus`, `--radius-xs/sm/md`, `--motion-fast`, `--font-size-base`, `--line-base` |
| Landing / public marketing | `client/src/styles/landing.css` | `--lp-paper`, `--lp-ink`, `--lp-yellow`, `--lp-blue`, `--lp-pink`, `--lp-green` |
| Administrator | `.admin-app` in `client/src/styles/admin.css` | `--a-paper`, `--a-ink`, `--a-yellow`, `--a-border`, `--a-shadow-card`, `--a-shadow-btn`, `--a-header-h`, `--a-sidebar-w` |

Administrator tokens are scoped to `.admin-app` so the student and driver dashboards are unaffected. Do not move them
to `:root`.

## Typography

- Base body size is 14px on student and driver screens and 15px in the administrator area. Do not go below 14px for
  body or label text. Metadata may use 12px only when it is not the sole carrier of information.
- Page titles, section headings, card headings, body, labels, buttons, errors and metadata each have one class or
  token. Reuse the existing ones before adding a new size.
- Large headings use tighter letter spacing and line height. Avoid orphaned single words in headings
  (use `text-wrap: balance` where the browser supports it, without relying on it).
- Use `clamp()` for fluid display sizes. Do not set a fixed pixel size on a heading that must reflow.

## Spacing and layout

- Keep spacing on a consistent scale (4, 8, 12, 16, 24, 32, 40). Do not add one-off values for a single component.
- Prefer intrinsic layout first: `minmax()`, `auto-fit`, `flex-wrap`, `min-width: 0` on flex and grid children that
  hold text. Add a media query only when intrinsic layout cannot solve the problem.
- Use dynamic viewport units (`dvh`) for full-height drawers and sheets. Respect safe-area insets on fixed bars.
- Do not nest cards inside cards. Remove wrappers that only add a border or a shadow.

## Breakpoints

The codebase currently uses these widths. Do not add a new breakpoint for one component:

- `767px` and below: phones. The administrator header compacts and the drawer is the navigation.
- `1023px` and below: tablets in portrait. The administrator sidebar becomes a modal drawer.
- `1279px` and below: laptops where the administrator dashboard grid narrows.
- `1280px` and above: desktop.

Test every change at 320, 360, 390, 430, 768, 1024, 1280, 1440 and 1920 px, in portrait and landscape where the layout
changes. The e2e layout suite covers 320, 360, 390, 768 and 1280 px.

## Stacking and overlays

- Never set an arbitrary high `z-index` to win an argument. Establish stacking contexts on purpose.
- Leaflet maps are isolated with `isolation: isolate` on `.leaflet-container` (see `app.css`). Keep this rule. Without
  it, Leaflet's pane and control z-indexes (up to 1000) paint above page drawers and dialogs.
- The administrator header is `z-index: 40`. The mobile drawer is `z-index: 70`, its scrim `z-index: 60`, and both sit
  below the header's bottom edge (the drawer starts at `--a-header-h`). Dialog backdrops use the layer above them.
- A modal drawer must: move focus into itself on open, return focus to the control that opened it on close, trap Tab
  while open, close on Escape and on scrim click, and lock background scroll.

## Components

- Buttons, inputs, selects, search fields, cards, tables, badges, tooltips, dialogs, tabs, profile images, empty states,
  skeletons, toasts and form validation each have one shared implementation. Extend it; do not copy it.
- Touch targets are at least 44×44 CSS px for any control a user taps. Icon-only buttons need an accessible name.
- Profile images use `object-fit: cover` and a fixed box. Never let an image stretch or squash.
- Every async view has loading, empty, error and offline states. Use the existing components for each.
- Dialogs stay inside the viewport. Their body scrolls, not the page behind them.

## Maps

- Map containers have a definite height (for example `clamp(320px, 52vh, 520px)` on the fleet map).
- Call Leaflet's `invalidateSize` when the container changes size (sidebar open or close, orientation, panel expand).
- Keep marker identity, the selected bus, popup state, route geometry and map position across resizes.
- Never draw a bus at (0,0). A bus without an accepted fix has no marker position (see `CLAUDE.md` invariant 6).
- Distinguish a schematic stop-to-stop line from a road route. Do not invent distances or travel times.

## Accessibility (WCAG 2.2 AA)

- Text contrast is at least 4.5:1 for body text and 3:1 for large text and UI boundaries. Check both themes.
- Focus is always visible. Use `--color-focus` or the admin `--a-focus` token with a 2–3px outline.
- Information is never conveyed by colour alone. Pair status colour with a label or icon.
- Respect `prefers-reduced-motion`. Remove decorative motion when it is set.
- Test with keyboard only, and with a screen-reader role check through axe-core in the e2e suite.
- One skip link per page. `index.html` provides "Skip to content" targeting `#main`, and every layout's `<main>` uses `id="main"`. Do not add a layout-specific skip link: two overlapping links were a defect in the administrator layout.
- Live status for GPS and connection sits in an `aria-live="polite"` region (`.telemetry`). Keep it when the panel is restyled.

## Shell and sidebars

- Desktop sidebars (student, driver and administrator) stretch to the full height of the layout row, so their background and
  border reach the bottom of the page. The outer `aside` is not sticky. Only the inner wrapper (`.nb-sidebar-sticky`,
  `.admin-sidebar-sticky`) sticks and scrolls, and only when the navigation is taller than the viewport.
- On tablets and phones, the drawer or drop-down is the single scroll container. The inner wrapper is static there.
- Decorative sidebar foliage is hidden on desktop viewports shorter than 860 px, where it would be clipped.
- Card grids use `minmax(min(260px, 100%), 1fr)` and their items may shrink. Long stop names must wrap, not widen a track.

## Map controls

- Map controls sit in corners that do not collide: zoom at top-left, the recenter action at bottom-left, and the Leaflet
  attribution at bottom-right. A corner control that is wider than the map's narrow width is a defect at 320 px.
- Axe's `target-size` rule (WCAG 2.2 2.5.8) runs on every layout route. It also flags a target that is crowded by a neighbour.
- The schematic-route note is the map's own `.map-legend`. Do not repeat it in a caption outside the map.

## Student bus cards

- Facts are grouped as tiles: driver, trip, seats (with a `meter`) and speed. The next stop and ETA share one line.
  Registration and the last GPS fix go in a small meta line. Do not restore long label and value stacks on phones.
- Only the bus's own next stop is highlighted, with a text tag. No highlight is shown when there is no active trip.
- Save route is a toggle with `aria-pressed`. It uses the saved-routes endpoints. The card names the route, not the bus.

## Route builder, assignments and schedules

- Number stop editor panels in travel order. Keep coordinate labels visible and use a two-column input grid that fits narrow cards.
- Keep saving feedback in the editor. Confirm navigation away and route switches when the administrator has unsaved work.
- Distinguish assignment replacement from revocation. Replacement requires an idle assignment. The revocation confirmation explains when it also ends live tracking.
- Keep a schedule's time, route and service notice visible when its disclosure is collapsed. At 1024 px, check both collapsed and expanded schedule content in Firefox.
- Use the same saved-route state in all student pages. Match the highlighted next stop to its route position, including when two stops have the same name.
- Keep the chat composer in normal document flow. Keep the newest message in view when the reader is at the end of the conversation.

## Driver dashboard layout

- Order on a phone: greeting, assigned bus (bus code, route, trip badge, and an "Open My Bus" link), facts (next stop, ETA,
  today's trips, live status), trip controls, notifications, live map, stops, GPS and passengers, quick actions, announcements.
- With no assignment, the page shows one explanatory panel and no trip controls. Do not render a disabled Start button as a placeholder.
- The stop list shows word labels (passed, next, upcoming) only while a trip is running. Idle stops show no labels.
- A message after ending a trip reads "Trip ended". A telemetry send still in flight must not replace it with a "server closed" message.

## Driver safety

- The driver screens are for use with a phone while stationary. Keep the start, end and important controls large and
  reachable with one thumb. Do not add interactions that encourage use while the vehicle is moving.
- Telemetry updates must not move controls, reflow cards or change focus.

## Verification before a design change is merged

1. `npm run lint`, `npm run typecheck`, `npm run build`.
2. `npm test` with the server database available.
3. `npm run test:e2e` (chromium at minimum, all browsers in CI). Do not weaken a responsive or accessibility assertion to
   make a change pass.
4. Before-and-after screenshots for each changed screen at the affected widths, inspected by eye.
5. Record the counts and any unverified gate in `TEST_REPORT.md`.
