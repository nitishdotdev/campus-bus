import { expect, test, type Page } from './support/test';

// Regression for the administrator mobile drawer: the map, its markers and the portrait must not paint over the
// drawer, the header must stay visible, the navigation must not sit under the portrait, and keyboard focus must
// move into the drawer on open and return to the menu button on close.
const PASSWORD = 'demo-password-change-me';

async function signInAsAdmin(page: Page) {
  await page.goto('/signin?role=admin');
  await page.getByLabel('Email').fill('admin@campusbus.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname.startsWith('/admin'), { timeout: 20_000 });
}

for (const [width, height] of [
  [360, 640],
  [390, 800]
] as const) {
  test.describe(`admin mobile drawer at ${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    test('the drawer covers the map, keeps the header and restores focus', async ({ page }) => {
      await signInAsAdmin(page);
      const map = page.locator('.leaflet-container').first();
      await expect(map).toBeVisible({ timeout: 20_000 });
      await map.scrollIntoViewIfNeeded();

      const menu = page.getByRole('button', { name: 'Open navigation' });
      await menu.click();
      const drawer = page.locator('.admin-sidebar');
      await expect(drawer).toBeVisible();

      // Every point of the map that lies under the drawer must hit the drawer, not a tile, marker or control.
      const hits = await page.evaluate(() => {
        const side = document.querySelector('.admin-sidebar')!.getBoundingClientRect();
        const mapBox = document.querySelector('.leaflet-container')!.getBoundingClientRect();
        const out: { y: number; insideDrawer: boolean }[] = [];
        for (const fy of [0.1, 0.3, 0.5, 0.7, 0.9]) {
          const y = mapBox.top + mapBox.height * fy;
          if (y <= side.top || y >= side.bottom || mapBox.left > side.right) continue;
          const x = Math.min(side.right - 8, Math.max(side.left + 8, mapBox.left + 24));
          const el = document.elementFromPoint(x, y);
          out.push({ y: Math.round(y), insideDrawer: !!el?.closest('.admin-sidebar') });
        }
        return out;
      });
      expect(hits.length).toBeGreaterThan(0);
      expect(hits.filter((h) => !h.insideDrawer)).toEqual([]);

      // The header and its menu button stay above the drawer and reachable.
      const header = await page.locator('.admin-header').boundingBox();
      const drawerBox = await drawer.boundingBox();
      expect(header && drawerBox && drawerBox.y).toBeGreaterThanOrEqual((header?.y ?? 0) + (header?.height ?? 0) - 1);
      await expect(page.locator('.admin-header').getByRole('button', { name: 'Close navigation' })).toBeVisible();

      // The portrait does not overlap the first navigation link.
      const portrait = await page.locator('.admin-sidebar-portrait').boundingBox();
      const firstLink = await page.locator('.admin-nav-link').first().boundingBox();
      expect(portrait && firstLink && firstLink.y).toBeGreaterThanOrEqual((portrait?.y ?? 0) + (portrait?.height ?? 0) - 1);

      // Focus moves into the drawer on open, and Escape returns it to the menu button.
      await expect(page.locator('.admin-nav-link').first()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(menu).toBeFocused();
    });
  });
}
