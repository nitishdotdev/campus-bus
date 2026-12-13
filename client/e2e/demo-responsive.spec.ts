import { expect, test } from '@playwright/test';

const widths = [320, 360, 375, 390, 425, 430, 768, 1024, 1280, 1440, 1920];
const evidenceWidths = new Set([390, 768, 1440]);
const roles = ['student', 'driver', 'admin'] as const;

for (const role of roles) {
  test(`public ${role} dashboard remains usable at phone, tablet and desktop widths`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/demo/${role}`);

    const demo = page.getByRole('region', { name: 'Demo controls' });
    const dashboard = page.locator('.demo-body');
    await expect(dashboard.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    for (const width of widths) {
      await test.step(`${width}px`, async () => {
        await page.setViewportSize({ width, height: 844 });
        await expect(demo).toContainText('Demo Mode — Simulated Data');
        for (const name of ['Reset demo', 'Exit demo']) {
          await expect(demo.getByRole('button', { name })).toBeVisible();
        }
        await expect(demo.getByRole('link', { name: 'Switch demo role' })).toBeVisible();
        const controls = demo.getByRole('navigation', { name: 'Demo actions' }).locator('a, button');
        await expect(controls).toHaveCount(4);
        const rectangles = await controls.evaluateAll(items => items.map(item => {
          const { width, height, top } = item.getBoundingClientRect();
          return { width, height, top };
        }));
        for (const rect of rectangles) {
          expect(rect.width).toBeGreaterThanOrEqual(44);
          expect(rect.height).toBeGreaterThanOrEqual(44);
        }
        if (width < 620) {
          // On phones the actions occupy one row so they don't crowd out the map or controls.
          expect(new Set(rectangles.map(rect => Math.round(rect.top))).size).toBe(1);
        }
        await expect.poll(() => page.evaluate(() => (
          document.documentElement.scrollWidth - document.documentElement.clientWidth
        ))).toBeLessThanOrEqual(1);
        if (process.env.CAMPUSBUS_CAPTURE === '1' && evidenceWidths.has(width)) {
          await page.screenshot({
            path: `dashboard-evidence/demo-refinement-${role}-${width}.jpg`,
            quality: 86,
            animations: 'disabled'
          });
        }
      });
    }
  });
}
