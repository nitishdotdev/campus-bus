import { expect, test } from '@playwright/test';

test('configured demo renders attributed tiles and falls back locally if the provider fails', async ({ page }) => {
  // Replace only Vite's public key module. Keep the app, Leaflet, marker and recovery code real.
  await page.route('**/src/lib/mapTileKey.ts*', route =>
    route.fulfill({ contentType: 'text/javascript', body: "export const mapTileKey = 'test-only';" }));
  let unavailable = false;
  let requests = 0;
  await page.route('https://maps.geoapify.com/**', route => {
    requests++;
    if (unavailable) return route.fulfill({ status: 429, body: 'Quota reached' });
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="tan"/></svg>' });
  });
  await page.goto('/demo/student');
  const map = page.locator('.demo-corridor').first();
  const tile = map.locator('img.leaflet-tile-loaded').first();
  await expect(tile).toBeVisible();
  await expect(tile).toHaveAttribute('src', /^https:\/\/maps\.geoapify\.com\/v1\/tile\/osm-bright\/\d+\/\d+\/\d+\.png\?apiKey=test-only$/);
  await expect(tile).toHaveJSProperty('referrerPolicy', 'origin');
  for (const name of ['Geoapify', 'OpenMapTiles', 'OpenStreetMap contributors']) {
    await expect(map.getByRole('link', { name })).toBeVisible();
  }
  const before = requests;
  unavailable = true;
  await map.locator('.leaflet-control-zoom-in').click();
  await expect(map.locator('.leaflet-tile-pane canvas')).toBeVisible();
  expect(requests).toBeGreaterThan(before);
  await expect(map.locator('img.leaflet-tile')).toHaveCount(0);
  await expect(map.locator('.demo-bus-hit').first()).toBeVisible();
  await expect(map.getByRole('link', { name: 'OpenStreetMap contributors' })).toBeVisible();
});
