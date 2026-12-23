import { expect, test, type Page } from './support/test';
import { clientContextOptions } from './support/client';

// Map behaviour that the deterministic tile fixture cannot prove on its own: the Referer sent with each tile
// request under production's document policy, usable map dimensions, route geometry and per-route colours.
const PASSWORD = 'demo-password-change-me';
const APP_ORIGIN = 'http://127.0.0.1:5173';
const TILE_URL = 'https://tile.openstreetmap.org/**';
// A valid 1 x 1 transparent PNG, as used by the suite's tile fixture.
const TILE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

interface TileRequest {
  url: string;
  referer: string | undefined;
}

/**
 * Production serves app documents with Referrer-Policy: no-referrer (client/vercel.json). The dev server does not,
 * so this adds the production header to navigations. Without it these tests would miss the bug they guard against.
 */
async function withProductionDocumentPolicy(page: Page): Promise<void> {
  await page.route(`${APP_ORIGIN}/**`, async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'referrer-policy': 'no-referrer' } });
  });
}

/** Answers every tile request with the local PNG and records the headers the browser actually sent. */
function recordTileRequests(page: Page): TileRequest[] {
  const seen: TileRequest[] = [];
  void page.route(TILE_URL, (route) => {
    seen.push({ url: route.request().url(), referer: route.request().headers()['referer'] });
    return route.fulfill({ contentType: 'image/png', body: TILE_PNG });
  });
  return seen;
}

async function signIn(page: Page, role: 'student' | 'admin', email: string): Promise<void> {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

/** Opens the detail page of the first seeded route, which is where a student's live map is drawn. */
async function openFirstRouteDetail(page: Page): Promise<void> {
  const res = await page.request.get('/api/routes');
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { routes: { id: number }[] };
  const id = body.routes[0]?.id;
  expect(id, 'a seeded route exists').toBeDefined();
  await page.goto(`/student/routes/${id}`);
}

test.describe('map rendering', () => {
  test('tile requests send an origin Referer even under the production no-referrer document policy', async ({ browser }) => {
    const context = await browser.newContext(clientContextOptions());
    const page = await context.newPage();
    await withProductionDocumentPolicy(page);
    const tiles = recordTileRequests(page);
    await signIn(page, 'student', 'student@campusbus.test');
    await openFirstRouteDetail(page);

    await expect.poll(() => tiles.length, { timeout: 20_000 }).toBeGreaterThan(0);
    for (const tile of tiles) {
      expect(tile.referer, tile.url).toBe(`${APP_ORIGIN}/`);
    }
    await expect(page.locator('.leaflet-tile').first()).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    await context.close();
  });

  test('a student route map has usable dimensions and draws its schematic route with a note', async ({ browser }) => {
    const context = await browser.newContext(clientContextOptions());
    const page = await context.newPage();
    recordTileRequests(page);
    await signIn(page, 'student', 'student@campusbus.test');
    await openFirstRouteDetail(page);

    const map = page.locator('.live-map').first();
    await expect(map).toBeVisible({ timeout: 20_000 });
    const box = await map.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(200);
    expect(box?.height ?? 0).toBeGreaterThan(200);
    // Leaflet initialises on the .live-map element itself, which then carries the leaflet-container class.
    await expect(map).toHaveClass(/leaflet-container/);
    await expect(page.locator('.map-route-schematic').first()).toBeAttached();
    await expect(page.getByText('Route lines join stops in order').first()).toBeVisible();
    await context.close();
  });

  test('the administrator fleet map draws each route in its own colour and lists the colours', async ({ browser }) => {
    const context = await browser.newContext(clientContextOptions());
    const page = await context.newPage();
    recordTileRequests(page);
    await signIn(page, 'admin', 'admin@campusbus.test');
    await page.goto('/admin');

    const fleet = page.locator('.fleet-map');
    await expect(fleet).toBeVisible({ timeout: 20_000 });
    const box = await fleet.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThan(200);

    // Other tests in the run may add routes, so the count is read from the page rather than assumed.
    const routePaths = page.locator('.fleet-route');
    await expect(routePaths.first()).toBeAttached({ timeout: 20_000 });
    const strokes = await routePaths.evaluateAll((els) => els.map((el) => el.getAttribute('stroke')));
    const legend = page.getByRole('list', { name: 'Route colours' }).getByRole('listitem');
    // One drawn line and one legend entry per route, and no two routes share a colour.
    expect(strokes.length, 'at least two routes are drawn').toBeGreaterThanOrEqual(2);
    await expect(legend).toHaveCount(strokes.length);
    expect(new Set(strokes).size, 'each route has its own colour').toBe(strokes.length);
    await expect(page.getByText('Route lines join stops in order').first()).toBeVisible();
    await context.close();
  });

  test('fleet stop tooltips render route and stop labels as literal text', async ({ browser }) => {
    const context = await browser.newContext(clientContextOptions());
    try {
      const page = await context.newPage();
      recordTileRequests(page);
      await page.route('**/api/routes', (route) => route.fulfill({ json: {
        routes: [{ id: 1, code: '<R1>', stops: [
          { name: 'Gate <A>', lat: 28.67, lng: 77.45 },
          { name: 'Library', lat: 28.68, lng: 77.46 }
        ] }]
      } }));
      await signIn(page, 'admin', 'admin@campusbus.test');
      await page.goto('/admin');
      const map = page.locator('.fleet-map');
      const marker = map.locator('path.leaflet-interactive:not(.fleet-route)').first();
      await expect(marker).toBeVisible();
      await marker.dispatchEvent('mouseover');
      await expect(map.locator('.leaflet-tooltip')).toHaveText('<R1> 1. Gate <A>');
    } finally {
      await context.close();
    }
  });

  test('overlapping fleet markers let users open either bus directly from the map', async ({ page }) => {
    const timestamp = new Date().toISOString();
    await page.routeWebSocket(url => url.pathname === '/socket.io/', () => {});
    await page.route('**/api/admin/fleet', async (route) => {
      const response = await route.fetch();
      const { buses } = await response.json();
      expect(buses.length).toBeGreaterThanOrEqual(2);
      await route.fulfill({ response, json: {
        buses: buses.slice(0, 2).map((bus: object, i: number) => ({
          ...bus,
          busCode: `OVERLAP-${i + 1}`,
          busStatus: 'active',
          position: { lat: 28.67, lng: 77.45, accuracyM: 5, headingDeg: null, speedMps: 0,
            recordedAt: timestamp, receivedAt: timestamp }
        }))
      } });
    });
    await signIn(page, 'admin', 'admin@campusbus.test');
    await page.goto('/admin');

    const map = page.getByRole('region', { name: 'Live fleet map of campus buses and routes' });
    const markers = map.locator('.fleet-marker-wrap');
    await expect(markers).toHaveCount(2);
    await markers.first().scrollIntoViewIfNeeded();
    const box = await markers.first().boundingBox();
    expect(box).toBeTruthy();
    if (!box) throw new Error('Fleet marker is outside the rendered map.');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

    const picker = map.getByRole('heading', { name: 'Choose a bus' });
    await expect(picker).toBeVisible();
    const firstBus = map.getByRole('button', { name: 'OVERLAP-1', exact: true });
    await expect(firstBus).toBeFocused();
    await firstBus.click();
    const firstDetails = map.locator('.fleet-popup').filter({ has: page.getByRole('heading', { name: 'Bus OVERLAP-1' }) });
    await expect(firstDetails).toBeVisible();
    await firstDetails.getByRole('button', { name: 'Close popup' }).click();

    await markers.last().press('Enter');
    await expect(picker).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(markers.last()).toBeFocused();
    await page.keyboard.press('Space');
    await expect(picker).toBeVisible();
    await expect(firstBus).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(map.getByRole('button', { name: 'OVERLAP-2', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(map.getByRole('heading', { name: 'Bus OVERLAP-2' })).toBeVisible();
  });

  test('a student can track either of two buses with the same map position', async ({ page }) => {
    const timestamp = new Date().toISOString();
    // REST supplies the last positions, but live status requires a socket subscription ACK.
    await page.routeWebSocket(url => url.pathname === '/socket.io/', () => {});
    await signIn(page, 'student', 'student@campusbus.test');
    const response = await page.request.get('/api/routes');
    expect(response.ok()).toBe(true);
    const { routes } = await response.json() as {
      routes: { id: number; code: string; name: string; stops: { name: string; lat: number; lng: number }[] }[];
    };
    const route = routes.find(({ stops }) => stops.some(({ lat, lng }) =>
      Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)));
    const stop = route?.stops.find(({ lat, lng }) =>
      Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0));
    if (!route || !stop) throw new Error('The test college needs a route with a mapped stop.');
    await page.route(`**/api/routes/${route.id}/live`, (request) => request.fulfill({ json: {
      serverTime: timestamp,
      buses: [1, 2].map((id) => ({
        busId: id, busCode: `OVERLAP-${id}`, busStatus: 'active', routeId: route.id, routeCode: route.code,
        tripId: id, tripActive: true, source: 'gps', nextStopIndex: 0, stopCount: route.stops.length, nextStopName: stop.name,
        completed: false, etaToNextStopS: null, etaUncertaintyS: null, version: 10, serverTime: timestamp,
        position: { lat: stop.lat, lng: stop.lng, accuracyM: 5, headingDeg: null, speedMps: 0,
          recordedAt: timestamp, receivedAt: timestamp }
      }))
    } }));
    await page.goto(`/student?route=${route.id}`);

    const map = page.getByRole('region', { name: `Live map for ${route.name}` });
    const markers = map.locator('.bus-marker-wrap');
    await expect(markers).toHaveCount(2);
    // The second marker is painted above the first at the shared stop. A locator click waits
    // for browser hit testing after scrolling and still sends a real pointer click to the map.
    await markers.last().click({ timeout: 10_000 });
    await map.getByRole('button', { name: 'OVERLAP-2', exact: true }).click();
    const selected = map.locator('.bus-marker.bus-selected');
    await expect(selected).toHaveCount(1);
    await expect(markers.filter({ has: page.locator('.bus-marker.bus-selected') })).toHaveAttribute('data-bus-id', '2');
    await expect(selected.locator('.fleet-code')).toHaveText('OVERLAP-2');
    await expect(selected.locator('.fleet-state')).toHaveText('OFFLINE');

    await markers.last().press('Enter');
    await expect(map.getByRole('button', { name: 'OVERLAP-1', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(selected).toHaveCount(1);
    await expect(markers.filter({ has: page.locator('.bus-marker.bus-selected') })).toHaveAttribute('data-bus-id', '1');
    await expect(selected.locator('.fleet-code')).toHaveText('OVERLAP-1');
    await expect(selected.locator('.fleet-state')).toHaveText('OFFLINE');
  });

});
