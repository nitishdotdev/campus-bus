import { test, expect } from './support/test';
import { accessibilityScan } from './support/accessibility';
import { signIn } from './support/trip';

test('student pages reflow across phone, tablet and desktop in both themes', async ({ page, browserName }) => {
  test.setTimeout(240_000);
  const folder = process.env.CAMPUSBUS_SCREENSHOTS_DIR;
  await signIn(page, 'student', 'student@campusbus.test');
  for (const mode of ['light', 'dark']) {
    await page.evaluate(theme => localStorage.setItem('campusbus-theme', theme), mode);
    for (const route of ['', 'buses', 'routes', 'chat', 'schedules', 'announcements', 'settings']) {
      await page.goto('/student' + (route && '/' + route));
      expect(await page.evaluate(() => document.documentElement.dataset.theme || 'light')).toBe(mode);
      await expect(page.locator('main h1')).toBeVisible();
      await expect(page.locator('main .nb-loading-line')).toHaveCount(0);
      if (browserName === 'chromium') {
        const scan = await accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
        expect.soft(scan.violations.map(v => [v.id, v.nodes.map(n => n.target)]), mode + '/' + route).toEqual([]);
      }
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

test('student settings synchronize with the header and persist across a reload', async ({ page }) => {
  await signIn(page, 'student', 'student@campusbus.test');
  await page.goto('/student/settings');
  const toggle = page.getByRole('button', { name: 'Dark theme' });
  const dark = page.getByRole('radio', { name: 'Dark' });
  await dark.check();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(dark).toBeChecked();
  await toggle.click();
  await expect(page.getByRole('radio', { name: 'Light' })).toBeChecked();

  const preference = page.getByRole('checkbox', { name: 'Unread trip chat' });
  const original = await preference.isChecked();
  const save = async (checked: boolean) => {
    await preference.setChecked(checked);
    await page.getByRole('button', { name: 'Save notification settings' }).click();
    await expect(page.getByText('Notification settings saved.')).toBeVisible();
  };
  try {
    await save(!original);
    await page.reload();
    await expect(preference).toBeChecked({ checked: !original });
  } finally {
    await save(original);
  }
});
