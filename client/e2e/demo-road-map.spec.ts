import { expect, test } from '@playwright/test';

test('Student and College Admin render the same named fleet on the local Ghaziabad map', async ({ page }) => {
  const tiles: string[] = [];
  page.on('request', request => {
    const { hostname, pathname } = new URL(request.url());
    if (/(?:openstreetmap\.org|project-osrm\.org|bbbike\.org)$/.test(hostname)) tiles.push(pathname);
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
  expect(tiles).toEqual([]);
});
