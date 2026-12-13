import { expect, test } from './support/test';

test('next departure follows the selected service day and never advertises a past date', async ({ page }) => {
  // Monday at 06:30 IST, before the first departure.
  await page.clock.setFixedTime(new Date('2026-12-14T06:30:00+05:30'));
  await page.goto('/demo/student/schedules');
  const next = page.getByText(/^Next published departure/);
  const date = page.getByLabel('Service date', { exact: true });
  await expect(next).toContainText('Today');
  await date.fill('2026-12-15');
  await expect(next).toContainText('Tue at');
  await date.fill('2026-12-11');
  await expect(page.locator('.nb-schedule-card').first()).toBeVisible();
  await expect(next).toHaveCount(0);
  await date.fill('');
  await page.getByLabel('Day', { exact: true }).selectOption('3');
  await expect(next).toContainText('Wed at');
  await date.fill('2026-12-15');
  await expect(page.getByText('No scheduled departures match these filters.')).toBeVisible();
});

test('student route catalog outage is distinct from a missing route', async ({ page }) => {
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password').fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(url => url.pathname === '/student');
  await page.route('**/api/routes', route => route.fulfill({ status: 503, json: { message: 'Service unavailable' } }));
  await page.goto('/student/routes/1');
  await expect(page.getByRole('heading', { name: 'Route unavailable' })).toBeVisible();
  await expect(page.getByText(/Routes could not load:/)).toBeVisible();
  await expect(page.getByText('Route not found')).toHaveCount(0);
});
