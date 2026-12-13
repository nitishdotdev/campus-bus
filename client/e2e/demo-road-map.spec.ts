import { expect, isOsmTileRequest, test, TILE_URL } from './support/test';

test('Student and College Admin render the same named fleet on the local Ghaziabad map', async ({ page }) => {
  // A failed public tile must not fall through to another provider; keep the whole fallback local.
  await page.route(TILE_URL, route => route.fulfill({ status: 503 }));
  const invalidTiles: string[] = [];
  let osmRequests = 0;
  page.on('request', request => {
    const { hostname, pathname } = new URL(request.url());
    if (isOsmTileRequest(request)) osmRequests++;
    else if (/(?:openstreetmap\.org|project-osrm\.org|bbbike\.org|geoapify\.com)$/.test(hostname)) invalidTiles.push(pathname);
  });

  for (const role of ['student', 'admin'] as const) {
    await test.step(role, async () => {
      await page.goto(`/demo/${role}`);
      const map = page.locator('.leaflet-container.demo-corridor').first();
      await expect(map).toBeVisible();
      await expect(map.locator('.leaflet-tile-pane canvas')).toBeVisible();
      await expect(map.getByRole('link', { name: 'OpenStreetMap contributors' })).toBeVisible();
      const bus = map.locator('.demo-bus-hit[aria-label*="Campus Express"]').first();
      await expect(bus).toBeVisible();
      const hit = await bus.boundingBox();
      expect(hit?.width).toBeGreaterThanOrEqual(44);
      expect(hit?.height).toBeGreaterThanOrEqual(44);
      await bus.focus();
      await expect(bus).toBeFocused();
    });
  }
  expect(osmRequests).toBeGreaterThan(0);
  expect(invalidTiles).toEqual([]);
});

test('the initial phone fleet view fits every selectable bus marker inside the map', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/demo/admin');
  const map = page.locator('.leaflet-container.demo-corridor').first();
  await expect(map).toBeVisible();
  await expect(map.locator('.demo-bus-hit')).toHaveCount(4);
  await expect.poll(() => map.evaluate(element => {
    const mapBox = element.getBoundingClientRect();
    const markers = [...element.querySelectorAll('.demo-bus-hit')];
    return markers.every(marker => {
      const { left, top, bottom, right } = marker.getBoundingClientRect();
      return left >= mapBox.left && right <= mapBox.right && top >= mapBox.top && bottom <= mapBox.bottom;
    });
  })).toBe(true);
});

test('all demo dashboard maps fill the available panel width on desktop and phone', async ({ page }) => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    for (const role of ['student', 'driver', 'admin'] as const) {
      await test.step(`${role} at ${viewport.width}px`, async () => {
        await page.goto(`/demo/${role}`);
        const map = page.locator('.leaflet-container.demo-corridor').first();
        await expect(map).toBeVisible();
        await expect(map.locator('img.leaflet-tile-loaded').first()).toBeVisible();
        await expect(map.locator('.leaflet-tile-pane canvas')).toHaveCount(0);
        const credit = map.getByRole('link', { name: 'OpenStreetMap contributors' });
        await expect(credit).toBeVisible();
        const recenter = map.locator('xpath=..').getByRole('button', { name: 'Recenter on selected bus' });
        if (await recenter.isVisible()) {
          const [button, attribution] = await Promise.all([recenter.boundingBox(), credit.boundingBox()]);
          expect(button!.y + button!.height).toBeLessThanOrEqual(attribution!.y);
        }
        await expect.poll(() => map.evaluate(element => {
          const panel = element.closest('.nb-map-panel, .dispatch-map');
          if (!panel) return false;
          const mapBox = element.getBoundingClientRect();
          const panelBox = panel.getBoundingClientRect();
          const style = getComputedStyle(panel);
          const left = panelBox.left + parseFloat(style.borderLeftWidth);
          const right = panelBox.right - parseFloat(style.borderRightWidth);
          const tiles = [...element.querySelectorAll('img.leaflet-tile-loaded')].map(tile => tile.getBoundingClientRect());
          // Sample nine interior points across the viewport, including both sides and the bottom edge.
          const covered = [0.05, 0.5, 0.95].every(px => [0.05, 0.5, 0.95].every(py => {
            const x = mapBox.left + mapBox.width * px;
            const y = mapBox.top + mapBox.height * py;
            return tiles.some(tile => x >= tile.left && x < tile.right && y >= tile.top && y < tile.bottom);
          }));
          return Math.abs(mapBox.left - left) <= 2 && Math.abs(mapBox.right - right) <= 2
            && mapBox.height >= 260 && covered;
        })).toBe(true);
      });
    }
  }
});
