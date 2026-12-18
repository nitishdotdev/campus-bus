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

test('phone schedules keep the date and search accessible without opening extra filters', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.clock.setFixedTime(new Date('2026-12-14T06:30:00+05:30'));
  await page.goto('/demo/student/schedules');
  const toolbar = page.getByRole('search', { name: 'Filter schedules' });
  const toggle = toolbar.getByRole('button', { name: /^Filters/ });
  const date = toolbar.getByLabel('Service date', { exact: true });
  const day = toolbar.getByLabel('Day', { exact: true });
  const next = page.getByText(/^Next published departure/);

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(toolbar.getByLabel('View', { exact: true })).toBeVisible();
    await expect(toolbar.getByRole('searchbox', { name: 'Search', exact: true })).toBeVisible();
    await expect(date).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(day).toBeHidden();
    await expect(page.locator('.nb-schedule-card').first()).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  await date.fill('2026-12-15');
  await expect(next).toContainText('Tue at');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(toolbar.getByLabel('Route', { exact: true })).toBeFocused();
  await day.selectOption('3');
  await expect(page.getByText('No scheduled departures match these filters.')).toBeVisible();

  await toggle.press('Enter');
  await expect(toggle).toHaveAccessibleName('Filters (1 active)');
  await expect(day).toBeHidden();
  await expect(page.getByText('No scheduled departures match these filters.')).toBeVisible();
  await toggle.press('Enter');
  await expect(day).toHaveValue('3');
  await toolbar.getByRole('button', { name: 'Reset filters' }).click();
  await expect(day).toHaveValue('');
  await expect(date).toHaveValue('');
  await expect(next).toContainText('Today');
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

test('linked schedule statuses stop polling while hidden and refresh on return', async ({ page }) => {
  await page.goto('/signin?role=student');
  await page.getByLabel('Email').fill('student@campusbus.test');
  await page.getByLabel('Password').fill('demo-password-change-me');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(url => url.pathname === '/student');

  let requests = 0;
  let recovered = false;
  await page.route('**/api/scheduled-trips', route => {
    requests++;
    return recovered
      ? route.fulfill({ json: { trips: [] } })
      : route.fulfill({ status: 400, json: { message: 'Fixture: linked trips unavailable' } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });
  await page.clock.install();
  await page.goto('/student/schedules');

  // Development StrictMode may issue two initial reads. Wait until the
  // screen shows the result and measure only reads caused by the lifecycle.
  const linkedWarning = page.getByText('Linked trip status is unavailable.');
  await expect(linkedWarning).toBeVisible();
  // Let the authenticated route and its initial read settle before freezing timers.
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 1000));
  const initialRequests = requests;
  expect(initialRequests).toBeGreaterThan(0);
  recovered = true;

  const changeVisibility = (state: 'hidden' | 'visible') => page.evaluate(value => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

  await changeVisibility('hidden');
  await page.clock.runFor(30_000);
  expect(requests).toBe(initialRequests);
  await expect(linkedWarning).toBeVisible();

  await changeVisibility('visible');
  await expect(linkedWarning).toHaveCount(0);
  expect(requests).toBe(initialRequests + 1);

  await page.clock.runFor(15_000);
  await expect.poll(() => requests).toBe(initialRequests + 2);
});
