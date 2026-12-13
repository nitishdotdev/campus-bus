import { test, expect } from './support/test';
import { signIn } from './support/trip';

test('My Bus offers a touch-sized route selection link when no route is preferred', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'student', 'student@campusbus.test');
  const myBus = page.getByRole('region', { name: 'My Bus' });
  const browse = myBus.getByRole('link', { name: /available buses/i });
  await expect(browse).toHaveAttribute('href', '/student/buses');

  for (const width of [320, 360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    const box = await browse.boundingBox();
    expect(box?.height, `touch target height at ${width}px`).toBeGreaterThanOrEqual(44);
    expect(box?.width, `touch target width at ${width}px`).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await browse.focus();
  await expect(browse).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/student\/buses$/);
  await expect(page.getByRole('heading', { name: 'Available Buses', exact: true })).toBeVisible();
  const search = page.getByRole('search', { name: 'Filter buses' });
  const filters = search.getByRole('button', { name: /^Filters & sorting/ });
  const trip = search.getByRole('combobox', { name: 'Trip', exact: true });
  const map = page.getByRole('link', { name: /View Live Map & Details/ }).first();
  await expect(map).toBeInViewport();
  await expect(trip).toBeHidden();
  await filters.press('Enter');
  await trip.selectOption('live');
  await filters.press('Enter');
  await expect(filters).toContainText('1 active');
  await filters.press('Enter');
  await search.getByRole('button', { name: 'Reset filters' }).click();
  await expect(trip).toHaveValue('all');
  await expect(map).toBeVisible();
});
test('capture student dashboard and fleet across responsive sizes', async ({ page }) => {
  await page.context().route('https://tile.openstreetmap.org/**', (route) => route.abort());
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
