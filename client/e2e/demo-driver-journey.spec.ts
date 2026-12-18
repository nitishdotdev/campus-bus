import { expect, test } from './support/test';

test('driver demo prioritizes the trip, handles incidents locally and never requests device GPS', async ({ page }) => {
  const services: string[] = [];
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (/^\/(api|socket\.io)(\/|$)/.test(pathname)) services.push(pathname);
  });
  page.on('websocket', socket => {
    const { pathname } = new URL(socket.url());
    if (/^\/socket\.io(\/|$)/.test(pathname)) services.push(pathname);
  });
  await page.addInitScript(() => {
    const readLocation = () => {
      document.documentElement.dataset.locationRequested = 'true';
      throw new Error('Device location is not part of the public demo.');
    };
    Object.defineProperty(navigator, 'geolocation', {
      value: { watchPosition: readLocation, getCurrentPosition: readLocation }
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/demo/driver');
  const controls = page.getByRole('region', { name: 'Trip Controls' });
  const start = controls.getByRole('button', { name: 'Start simulated trip' });
  await expect(start).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 375, 390, 425, 768, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(start).toBeInViewport({ ratio: 1 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await start.click();
  await expect(controls.getByRole('button', { name: 'End Trip' })).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.nb-ops-facts')).toContainText('Next stop');
  await expect(page.locator('.nb-ops-facts')).toContainText('ETA');
  await expect(page.locator('.nb-timeline [aria-current="step"]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => {
    const current = document.querySelector('.nb-timeline [aria-current="step"] .nb-timeline-name')?.textContent;
    return Boolean(current && document.querySelector('.nb-ops-facts dd')?.textContent === current);
  })).toBe(true);
  await expect(page.getByText('Server delivery')).toHaveCount(0);
  await controls.getByRole('button', { name: 'Report issue' }).click();
  const dialog = page.getByRole('dialog', { name: 'Report Issue' });
  await dialog.getByRole('button', { name: 'Save demo report' }).click();
  await expect(dialog.getByRole('status')).toContainText('Saved in the Admin demo');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('link', { name: 'View location', exact: true }).click();
  await expect(page).toHaveURL(/\/demo\/driver\/live-location$/);
  await expect(page.getByRole('heading', { name: 'Simulated location' })).toBeVisible();
  await expect(page.getByText('Your device GPS stays off.', { exact: false })).toBeVisible();
  await expect(page.getByText('Allow location for this site', { exact: false })).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-location-requested', 'true');
  expect(services).toEqual([]);
});

test('Escape returns keyboard focus to the Driver profile trigger', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/demo/driver');
  const profile = page.locator('.nb-profile-btn');
  await profile.focus();
  await page.keyboard.press('Enter');
  const settings = page.getByRole('link', { name: 'Account settings', exact: true });
  await expect(settings).toBeVisible();
  await settings.focus();
  await page.keyboard.press('Escape');
  await expect(profile).toHaveAttribute('aria-expanded', 'false');
  await expect(settings).toHaveCount(0);
  await expect(profile).toBeFocused();
});
