import { test, expect } from '@playwright/test';
test('capture student dashboard and fleet across responsive sizes', async ({ page }) => {
  await page.context().route('https://**.tile.openstreetmap.org/**', (route) => route.abort());
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.locator('input[type=password]').fill('demo-password-change-me');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('heading', { name: /Welcome,/ })).toBeVisible();
  for (const width of [320,360,390,480,768,1024,1025,1280,1366,1440,1536,1920]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    expect(overflow, `dashboard overflow at ${width}`).toBe(false);
  }
  const folder = process.env.CAMPUSBUS_SCREENSHOTS_DIR;
  await page.setViewportSize({ width: 1440, height: 900 });
  if (folder) await page.screenshot({ path: `${folder}/campusbus-student-desktop.png`, fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  await menu.click();
  const navigation = page.getByRole('navigation', { name: 'Primary' });
  await expect(navigation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await menu.click();
  await page.route('**/api/buses', (route) => route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Temporarily unavailable' } } }));
  await navigation.getByRole('link', { name: 'Available Buses' }).click();
  await expect(page.getByRole('heading', { name: 'Available Buses' })).toBeVisible();
  await expect(page.getByText('Could not load buses. Retrying automatically.')).toBeVisible();
  await expect(page.getByText('Your college has no buses to display.')).toHaveCount(0);
  await page.unroute('**/api/buses');
  await expect(page.getByText('CB-01', { exact: true })).toBeVisible();
  if (folder) await page.screenshot({ path: `${folder}/campusbus-fleet-mobile.png`, fullPage: true, animations: 'disabled' });
});
