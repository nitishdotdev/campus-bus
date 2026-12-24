import { expect, test } from './support/test';

test('simulated Driver GPS keeps the original sharing and stop view', async ({ page }) => {
  const serviceCalls: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (/^\/(?:api|socket\.io)(?:\/|$)/.test(url.pathname)) serviceCalls.push(url.pathname);
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, 'watchPosition', {
      value: () => { throw new Error('The public demo must not watch real GPS.'); }
    });
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/demo/driver');
  await page.getByRole('button', { name: 'Start simulated trip' }).click();
  await expect(page.getByRole('button', { name: 'End Trip', exact: true })).toBeVisible();
  await expect(page.getByText('Trip Controls', { exact: true })).toBeVisible();
  await expect(page.locator('.nb-duty-signals')).toHaveCount(0);
  await expect(page.getByText('Switch roles to follow this trip in the same tab.')).toBeVisible();
  await page.locator('a[href="/demo/driver/live-location"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/demo\/driver\/live-location\/?$/);
  await expect(page.getByRole('heading', { name: 'Simulated location' })).toBeVisible();
  await expect(page.getByText('This route runs in your browser. Your device GPS stays off.')).toBeVisible();
  await expect(page.getByText('Next stop', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Confirmed route progress' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry GPS', exact: true })).toHaveCount(0);
  expect(serviceCalls).toEqual([]);
});
