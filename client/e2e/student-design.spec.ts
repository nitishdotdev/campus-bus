import { test, expect } from './support/test';
import { signIn } from './support/trip';

test('student pages reflow across phone, tablet and desktop in both themes', async ({ page, browserName }) => {
  test.setTimeout(240_000);
  const folder = process.env.CAMPUSBUS_SCREENSHOTS_DIR;
  await page.context().route('https://tile.openstreetmap.org/**', route => route.abort());
  await signIn(page, 'student', 'student@campusbus.test');
  for (const mode of ['light', 'dark']) {
    await page.evaluate(theme => localStorage.setItem('campusbus-theme', theme), mode);
    for (const route of ['', 'buses', 'routes', 'chat', 'schedules', 'announcements', 'settings']) {
      await page.goto('/student' + (route && '/' + route));
      expect(await page.evaluate(() => document.documentElement.dataset.theme || 'light')).toBe(mode);
      await expect(page.locator('main h1')).toBeVisible();
      await expect(page.locator('main .nb-loading-line')).toHaveCount(0);
      for (const width of [320,360,375,390,414,430,768,820,1024,1280,1366,1440,1536,1920]) {
        await page.setViewportSize({ width, height: width === 820 ? 390 : width === 768 ? 1024 : width < 768 ? 844 : 900 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        expect.soft(overflow, mode + '/' + route + ' at ' + width).toBeLessThanOrEqual(0);
        if (folder && [390,768,1440].includes(width)) {
          await page.screenshot({path: `${folder}/${browserName}/${mode}-${route || 'dashboard'}-${width}.png`, fullPage: true, animations: 'disabled'});
        }
      }
    }
  }
});
