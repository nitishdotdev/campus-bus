import { expect, test } from '@playwright/test';

test('Student and College Admin render the same named fleet on the local Ghaziabad map', async ({ page }) => {
  const tiles: string[] = [];
  page.on('request', request => {
    const { hostname, pathname } = new URL(request.url());
    if (/(?:openstreetmap\.org|project-osrm\.org|bbbike\.org|geoapify\.com)$/.test(hostname)) tiles.push(pathname);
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
        await expect(map.locator('.leaflet-tile-pane canvas')).toBeVisible();
        await expect.poll(() => map.evaluate(element => {
          const panel = element.closest('.nb-map-panel, .dispatch-map');
          if (!panel) return false;
          const mapBox = element.getBoundingClientRect();
          const panelBox = panel.getBoundingClientRect();
          const style = getComputedStyle(panel);
          const left = panelBox.left + parseFloat(style.borderLeftWidth);
          const right = panelBox.right - parseFloat(style.borderRightWidth);
          return Math.abs(mapBox.left - left) <= 2 && Math.abs(mapBox.right - right) <= 2
            && mapBox.height >= 260;
        })).toBe(true);
      });
    }
  }
});
