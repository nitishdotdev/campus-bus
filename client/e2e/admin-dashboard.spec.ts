import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

// One sign-in, then the viewport is resized across the release set. Signing in once per size
// would trip the sign-in rate limiter. Screenshots are written when CAMPUSBUS_ADMIN_SCREENSHOTS
// names a directory; the overflow assertions run either way.
const PASSWORD = 'demo-password-change-me';
const screenshots = process.env.CAMPUSBUS_ADMIN_SCREENSHOTS;
const viewports: ReadonlyArray<readonly [number, number]> = [
  [320, 640], [390, 844], [430, 932], [768, 1024], [1024, 768],
  [1280, 720], [1366, 768], [1440, 900], [1536, 1024], [1920, 1080]
];

async function signIn(page: Page) {
  await page.goto('/signin?role=admin');
  await page.getByLabel('Email').fill('admin@campusbus.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

test.describe('administrator dashboard viewports', () => {
  test('overview fits every release viewport and captures a screenshot for each', async ({ page }) => {
    await signIn(page);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1, name: /Welcome/ })).toBeVisible();
    await expect(page.locator('dl[aria-label="Campus totals"]')).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });

    if (screenshots) await mkdir(screenshots, { recursive: true });
    const failures: string[] = [];
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => window.scrollTo(0, 0));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (overflow > 0) failures.push(`${width}x${height}: document is ${overflow}px wider than the viewport`);
      if (screenshots) {
        await page.screenshot({
          path: path.join(screenshots, `admin-overview-${width}x${height}.jpg`),
          fullPage: true,
          type: 'jpeg',
          quality: 85
        });
      }
    }
    expect(failures).toEqual([]);
  });
});
