import { expect, test, type Page } from './support/test';
import { clientContextOptions } from './support/client';

// Map behaviour that the deterministic tile fixture cannot prove on its own: the Referer sent with each tile
// request under production's document policy, usable map dimensions, route geometry and per-route colours.
const PASSWORD = 'demo-password-change-me';
const APP_ORIGIN = 'http://127.0.0.1:5173';
const TILE_URL = '**/*.tile.openstreetmap.org/**';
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

});
