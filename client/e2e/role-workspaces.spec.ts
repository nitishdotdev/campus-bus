import { expect, test } from './support/test';
import { signIn } from './support/trip';

const routes = {
  driver: ['', 'bus', 'live-location', 'announcements', 'history', 'settings'],
  admin: ['', 'buses', 'routes', 'trips', 'drivers', 'users', 'announcements', 'settings']
};
const widths = [320, 360, 375, 390, 414, 430, 768, 820, 1024, 1280, 1366, 1440, 1536, 1920];
const output = process.env.CAMPUSBUS_ROLE_SCREENSHOTS;

for (const role of ['driver', 'admin'] as const) {
  test(`${role} workspaces fit portrait and landscape in both themes`, async ({ page }, testInfo) => {
    test.setTimeout(360_000);
    await signIn(page, role, role === 'driver' ? 'driver1@campusbus.test' : 'admin@campusbus.test');
    for (const slug of routes[role]) {
      const path = slug ? `/${role}/${slug}` : `/${role}`;
      await page.goto(path);
      await expect(page.locator('main h1')).toBeVisible();
      await expect(page.locator('main [aria-busy=true], main .nb-loading-line')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      for (const theme of ['light', 'dark']) {
        await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
        for (const width of widths) {
          const height = width < 768 ? 844 : width === 820 ? 390 : width === 768 ? 1024 : 900;
          await page.setViewportSize({ width, height });
          const overflow = await page.evaluate(async () => {
            await new Promise(requestAnimationFrame);
            const root = document.documentElement;
            return Math.max(root.scrollWidth - root.clientWidth, ...Array.from(
              document.querySelectorAll('main, main .directory, main .nb-page, main .admin-page'),
              element => element.scrollWidth - element.clientWidth
            ));
          });
          expect.soft(overflow, `${path} ${theme} ${width}`).toBeLessThanOrEqual(1);
          if (width === 390) {
            const rows = page.locator('main .directory tbody th[scope=row]');
            if (await rows.count()) {
              expect(await rows.first().evaluate(cell => cell.clientWidth / cell.parentElement!.clientWidth)).toBeGreaterThan(0.8);
            }
            if (path === '/driver' || path === '/driver/live-location' || path === '/admin') {
              const lines = page.locator('main .leaflet-container :is(.map-route-schematic, .fleet-route)');
              await expect(lines.first()).toBeVisible();
              await expect.poll(() => lines.evaluateAll(paths => paths.every(line => {
                const map = line.closest('.leaflet-container')!.getBoundingClientRect();
                const bounds = line.getBoundingClientRect();
                return bounds.left >= map.left && bounds.right <= map.right &&
                  bounds.top >= map.top && bounds.bottom <= map.bottom;
              }))).toBe(true);
            }
          }
          if (output && [390, 768, 1440].includes(width)) {
            await page.screenshot({ fullPage: true, path: `${output}/${testInfo.project.name}/${role}-${slug || 'index'}-${theme}-${width}.png` });
          }
        }
      }
    }
  });
}
