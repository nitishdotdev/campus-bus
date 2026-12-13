import { expect, isOsmTileRequest, test, TILE_URL } from './support/test';

test('the demo uses attributed OpenStreetMap raster tiles and falls back locally when tiles fail', async ({ page, baseURL }) => {
  // Match the production document policy without changing the app's global headers.
  await page.route('**/demo/student', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'referrer-policy': 'no-referrer' } });
  });
  let unavailable = false;
  let requests = 0;
  const observedReferrers: string[] = [];
  await page.route(TILE_URL, async route => {
    expect(isOsmTileRequest(route.request())).toBe(true);
    observedReferrers.push((await route.request().allHeaders()).referer ?? '');
    requests++;
    if (unavailable) return route.fulfill({ status: 429, body: 'Too many requests' });
    return route.fallback(); // Shared local tile fixture; CI never calls the public tile service.
  });
  await page.goto('/demo/student');
  const map = page.locator('.demo-corridor').first();
  const tile = map.locator('img.leaflet-tile-loaded').first();
  await expect(tile).toBeVisible();
  await expect(tile).toHaveJSProperty('referrerPolicy', 'strict-origin-when-cross-origin');
  expect(observedReferrers.length).toBeGreaterThan(0);
  expect([...new Set(observedReferrers)]).toEqual([new URL(baseURL!).origin + '/']);
  await expect(map.getByRole('link', { name: 'OpenStreetMap contributors' })).toBeVisible();
  await expect(map.getByRole('link', { name: /Geoapify|OpenMapTiles/ })).toHaveCount(0);
  const before = requests;
  unavailable = true;
  await map.locator('.leaflet-control-zoom-in').click();
  await expect(map.locator('.leaflet-tile-pane canvas')).toBeVisible();
  expect(requests).toBeGreaterThan(before);
  await expect(map.locator('img.leaflet-tile')).toHaveCount(0);
  await expect(map.locator('.demo-bus-hit').first()).toBeVisible();
  await expect(map.getByRole('link', { name: 'OpenStreetMap contributors' })).toBeVisible();
});
