import { expect, test, type Page } from './support/test';

async function mockAnalytics(page: Page, mode: 'metrics' | 'retry' | 'signedOut' = 'metrics') {
  const now = new Date('2026-12-13T17:30:00Z');
  await page.clock.setFixedTime(now);
  const windows: Array<[string, string]> = [];
  await page.route('**/api/**', async (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/api/auth/me', async (route) => route.fulfill({ json: {
    user: { id: 17, email: 'owner@campusbus.test', fullName: 'Platform Owner', role: 'admin' },
    scope: mode === 'signedOut' ? 'college' : 'platform',
    platformAccess: mode !== 'signedOut', csrfToken: 'fixture'
  } }));
  await page.route('**/api/super-admin/activity', async (route) => route.fulfill({ json: {
    idleExpiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
    absoluteExpiresAt: new Date(now.getTime() + 8 * 3_600_000).toISOString()
  } }));
  await page.route('**/api/super-admin/analytics?**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const start = params.get('start') ?? '';
    const end = params.get('end') ?? '';
    windows.push([start, end]);
    if (mode === 'retry' && windows.length === 1) return route.abort('internetdisconnected');
    const empty = mode === 'retry';
    return route.fulfill({ json: {
      range: { start, end, timezone: 'Asia/Kolkata' },
      asOf: '2026-12-13T18:30:00Z',
      coverage: { accountExclusionsConfigured: false, engagement: 'not_collected' },
      users: { total: 14, activeAccounts: 11, registrations: empty ? 0 : 3, byRole: { student: 10, driver: 3, admin: 1 } },
      colleges: { total: 4, activeStatus: 3, operationallyActive: 2 },
      buses: { total: 10, inService: 8, running: 1 },
      trips: { active: 1, started: empty ? 0 : 2, completed: empty ? 0 : 1 },
      daily: [{ date: start, registrations: empty ? 0 : 3, tripsStarted: empty ? 0 : 2, tripsCompleted: empty ? 0 : 1 }]
    } });
  });
  return windows;
}

test('founder analytics displays source, scope, activity trend and a validated custom range at 320px', async ({ page }) => {
  const windows = await mockAnalytics(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/super-admin/dashboard?view=analytics');
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toBeVisible();
  await expect(page.getByText('Source: CampusBus database.')).toBeVisible();
  await expect(page.getByText('Test-account exclusions are not configured.', { exact: false })).toBeVisible();
  await expect(page.getByText('Accounts created by day · daily high 3')).toBeVisible();
  await page.getByText('Daily figures', { exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Accounts' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  const dateRange = page.getByLabel('Date range');
  await dateRange.selectOption('custom');
  await page.getByLabel('Start date').fill('2026-12-11');
  await page.getByLabel('End date').fill('2026-12-10');
  await page.getByRole('button', { name: 'Apply dates' }).click();
  await expect(page.getByRole('alert')).toContainText('The start date must come before or match');
  expect(windows).toHaveLength(1);
  await page.getByLabel('End date').fill('2026-12-12');
  await page.getByRole('button', { name: 'Apply dates' }).click();
  await expect(page.getByRole('heading', { name: 'Selected period · 2026-12-11 to 2026-12-12' })).toBeVisible();
  expect(windows.at(-1)).toEqual(['2026-12-11', '2026-12-12']);
});

test('founder analytics recovers from a network error without showing fake events', async ({ page }) => {
  await mockAnalytics(page, 'retry');
  await page.goto('/super-admin/dashboard?view=analytics');
  await expect(page.getByRole('alert')).toContainText('Could not reach CampusBus');
  await page.getByRole('button', { name: 'Retry analytics' }).click();
  await expect(page.getByText('No registrations or qualifying trip activity recorded for this period.')).toBeVisible();
  await expect(page.getByText('Meaningful activity and retention are not collected here.', { exact: false })).toBeVisible();
});

test('a college session cannot render the founder UI or request the analytics endpoint', async ({ page }) => {
  const windows = await mockAnalytics(page, 'signedOut');
  await page.goto('/super-admin/dashboard?view=analytics');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toHaveCount(0);
  expect(windows).toHaveLength(0);
});
