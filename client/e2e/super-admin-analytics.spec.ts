import { mkdir } from 'node:fs/promises';
import { expect, test, type Page } from './support/test';

async function mockAnalytics(page: Page, mode: 'metrics' | 'retention' | 'retry' | 'signedOut' = 'metrics') {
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
      asOf: now.toISOString(),
      coverage: { accountExclusionsConfigured: false, engagement: mode === 'retention' && start === '2026-11-14' ? 'limited_actions' : 'not_collected' },
      ...(mode === 'retention' && start === '2026-11-14' ? { engagement: {
        firstRecordedOn: '2026-11-14', retainedSince: '2026-09-14', windowEnd: end,
        dailyActiveUsers: 1, weeklyActiveUsers: 4, monthlyActiveUsers: null,
        weeklyActiveStudents: 3, firstObservedAccounts: 4,
        retention: {
          snapshotThrough: '2026-12-12', firstEligibleCohortDay: '2026-11-14',
          returns: [
            { day: 1, eligibleAccounts: 4, returnedAccounts: 1 },
            { day: 7, eligibleAccounts: 2, returnedAccounts: 0 },
            { day: 30, eligibleAccounts: 0, returnedAccounts: 0 }
          ]
        }
      } } : {}),
      users: { total: 14, activeAccounts: 11, registrations: empty ? 0 : 3, byRole: { student: 10, driver: 3, admin: 1 } },
      colleges: { total: 4, activeStatus: 3, operationallyActive: 2 },
      buses: { total: 10, inService: 8, running: 1 },
      trips: { active: 1, started: empty ? 0 : 2, completed: empty ? 0 : 1 },
      operations: {
        classifiedTripEndings: empty ? 0 : 2,
        administrativelyEndedTrips: empty ? 0 : 1,
        unclassifiedTripEndings: empty ? 0 : 1,
        newlyRegisteredColleges: empty ? 0 : 2,
        newlyRegisteredCollegesWithCompletedTrip: empty ? 0 : 1
      },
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
  await expect(page.getByText('Trip starts and completions by day', { exact: true })).toBeVisible();
  const outcomes = page.getByRole('region', { name: 'Operational outcomes' });
  await expect(outcomes.getByText('50%', { exact: true })).toBeVisible();
  await expect(outcomes.getByText('1 of 2', { exact: true })).toBeVisible();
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
  if (process.env.CAMPUSBUS_CAPTURE === '1' && test.info().project.name === 'chromium') {
    await mkdir('dashboard-evidence', { recursive: true });
    const analytics = page.locator('.sa-analytics');
    await analytics.evaluate((element) => {
      const marker = document.createElement('p');
      marker.textContent = 'Synthetic QA fixture · not live data';
      marker.className = 'alert';
      marker.style.fontWeight = '700';
      element.prepend(marker);
    });
    for (const [name, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await analytics.screenshot({
        path: `dashboard-evidence/growth-analytics-${name}-synthetic.jpg`,
        animations: 'disabled', quality: 86
      });
    }
  }
});

test('founder analytics recovers from a network error without showing fake events', async ({ page }) => {
  await mockAnalytics(page, 'retry');
  await page.goto('/super-admin/dashboard?view=analytics');
  await expect(page.getByRole('alert')).toContainText('Could not reach CampusBus');
  await page.getByRole('button', { name: 'Retry analytics' }).click();
  await expect(page.getByText('No registrations or qualifying trip activity recorded for this period.')).toBeVisible();
  await expect(page.getByText('No classified endings', { exact: true })).toBeVisible();
  await expect(page.getByText('No new colleges', { exact: true })).toBeVisible();
  await expect(page.getByText('Meaningful activity and retention are not collected here.', { exact: false })).toBeVisible();
});

test('a college session cannot render the founder UI or request the analytics endpoint', async ({ page }) => {
  const windows = await mockAnalytics(page, 'signedOut');
  await page.goto('/super-admin/dashboard?view=analytics');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Founder report' })).toHaveCount(0);
  expect(windows).toHaveLength(0);
});

test('founder report uses the selected snapshot and remains copyable if clipboard access fails', async ({ page }) => {
  await mockAnalytics(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Denied in test', 'NotAllowedError')) }
    });
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/super-admin/dashboard?view=analytics');
  const report = page.getByRole('region', { name: 'Founder report' });
  await report.getByText('View report').click();
  await expect(report.getByRole('textbox', { name: 'Report text' })).toHaveValue(/2026-12-07 to 2026-12-13 IST/);
  await report.getByRole('button', { name: 'Copy private report' }).click();
  await expect(report.getByRole('status')).toContainText('Select and copy');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await page.getByLabel('Date range').selectOption('today');
  await report.getByText('View report').click();
  await expect(report.getByRole('textbox', { name: 'Report text' })).toHaveValue(/Selected period: 2026-12-13 IST/);
});

test('observed retention distinguishes matured zero from an immature cohort', async ({ page }) => {
  await mockAnalytics(page, 'retention');
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/super-admin/dashboard?view=analytics');
  await page.getByLabel('Date range').selectOption('30');
  await expect(page.getByRole('heading', { name: 'Observed retention' })).toBeVisible();
  for (const [day, rate] of [[1, '25%1 of 4 eligible accounts'], [7, '0%0 of 2 eligible accounts'], [30, 'Insufficient history']] as const) {
    const tile = page.getByRole('term').filter({ hasText: `Day ${day} return` }).locator('..');
    await expect(tile.getByRole('definition')).toHaveText(rate);
  }
  await expect(page.getByText('This is not signup retention.', { exact: false })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

for (const width of [320, 1440]) {
  test(`search comparison shows reporting lag and preserves unavailable values at ${width}px`, async ({ page }) => {
    await mockAnalytics(page);
    const windows: string[] = [];
    await page.route('**/api/super-admin/analytics/search?**', async (route) => {
      const params = new URL(route.request().url()).searchParams;
      windows.push(params.get('start') ?? '');
      await route.fulfill({ json: {
        property: 'https://mycampusbus.vercel.app/',
        range: { start: params.get('start'), end: '2026-12-10' },
        google: { status: 'ready', stale: true, totals: { clicks: 0, impressions: 12, ctr: 0, position: 4.2 },
          daily: [{ date: '2026-12-10', clicks: 0, impressions: 12, ctr: 0, position: 4.2 }],
          sitemap: { status: 'submitted', processing: 'success' }, indexing: 'indexed', topQueries: [],
          comparisons: {
            weekly: params.get('start') === '2026-11-14' ? {
              status: 'available',
              current: { start: '2026-12-04', end: '2026-12-10', clicks: 0, impressions: 12, ctr: 0 },
              previous: { start: '2026-11-27', end: '2026-12-03', clicks: 0, impressions: 9, ctr: 0 },
              changes: { clicks: 0, impressions: 3, ctrPoints: 0 }
            } : { status: 'insufficient_range' },
            monthly: { status: 'insufficient_range' }
          } },
        bing: { status: 'rate_limited', retryAt: '2026-12-14T10:00:00Z' }
      } });
    });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/super-admin/dashboard?view=analytics');
    const search = page.getByRole('region', { name: 'Search performance' });
    await expect(search).toContainText('Report period 2026-12-07 to 2026-12-10');
    const google = search.getByRole('row', { name: /Google Search Console/ });
    await expect(google.getByRole('cell')).toHaveText(['0', '12', '0%', '4.2']);
    await expect(google).toContainText('Saved data');
    const bing = search.getByRole('row', { name: /Bing Webmaster Tools/ });
    await expect(bing.getByRole('cell')).toHaveText(Array(4).fill('Unavailable'));
    await expect(search.getByText('Provider refresh paused until', { exact: false })).toBeVisible();
    await expect(search.locator('time[datetime="2026-12-14T10:00:00Z"]')).toContainText('IST');
    const backlinks = search.getByRole('region', { name: 'Backlinks & referring domains' });
    await expect(backlinks).toContainText('Neither means zero backlinks.');
    await expect(backlinks).toContainText('DA and DR are not provided.');
    await search.getByText('Google Search Console top queries', { exact: true }).click();
    await expect(search.getByText('No rows were returned for this period.')).toBeVisible();
    await page.getByLabel('Date range').selectOption('30');
    await expect(search).toContainText('Report period 2026-11-14 to 2026-12-10');
    expect(windows).toContain('2026-11-14');
    await search.getByText('Google Search Console period comparisons', { exact: true }).click();
    const weekly = search.getByRole('table', { name: 'Google Search Console · 7-day change' });
    await expect(weekly.getByRole('row', { name: /Impressions/ }).getByRole('cell')).toHaveText(['12', '9', '+3']);
    await expect(weekly.getByRole('row', { name: /Clicks/ }).getByRole('cell')).toHaveText(['0', '0', '0']);
    await expect(search.getByText('Select at least 60 completed reporting days.', { exact: false })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await expect(search.getByText('Homepage indexing: Indexed.')).toBeVisible();
    await search.locator('summary').filter({ hasText: 'Google Search Console daily trend' }).click();
    await expect(search.getByRole('row', { name: '2026-12-10' })).toBeVisible();
    if (process.env.CAMPUSBUS_CAPTURE === '1' && test.info().project.name === 'chromium') {
      await mkdir('dashboard-evidence', { recursive: true });
      await search.evaluate((element) => {
        const badge = document.createElement('p');
        badge.textContent = 'Synthetic QA fixture · not live data';
        badge.className = 'alert';
        element.prepend(badge);
      });
      await search.screenshot({ path: `dashboard-evidence/search-comparison-${width}-synthetic.jpg`,
        animations: 'disabled', quality: 86 });
    }
  });
}

test('analytics exclusion settings keep environment rules immutable and require step-up for changes', async ({ page }) => {
  await mockAnalytics(page);
  let managed = false;
  let confirmed = false;
  const writes: Array<[string, unknown, string | undefined, boolean]> = [];
  await page.route('**/api/super-admin/reauth', async (route) => {
    confirmed = true;
    await route.fulfill({ status: 204 });
  });
  await page.route('**/api/super-admin/analytics/exclusions/22', async (route) => {
    const request = route.request();
    writes.push([request.method(), request.postDataJSON(), request.headers()['x-csrf-token'], confirmed]);
    managed = request.method() === 'PUT';
    confirmed = false;
    await route.fulfill({ status: 204 });
  });
  await page.route('**/api/super-admin/analytics/exclusions', async (route) => route.fulfill({ json: {
    configured: true,
    items: [{ accountId: 11, reason: 'test', source: 'environment', updatedAt: null },
      ...(managed ? [{ accountId: 22, reason: 'synthetic', source: 'policy', updatedAt: null }] : [])]
  } }));
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/super-admin/dashboard?view=analytics');
  const panel = page.getByRole('region', { name: 'Analytics exclusions' });
  await panel.getByRole('button', { name: 'Manage exclusion rules' }).click();
  await expect(panel.getByText('Account 11 · fixed')).toBeVisible();
  await expect(panel.getByRole('button', { name: /account 11/ })).toHaveCount(0);
  await panel.getByLabel('Account ID', { exact: true }).fill('11');
  await panel.getByRole('button', { name: 'Review exclusion' }).click();
  await expect(panel.getByRole('alert')).toContainText('already excluded by deployment');
  await panel.getByLabel('Account ID', { exact: true }).fill('22');
  await panel.getByLabel('Exclusion category').selectOption('synthetic');
  await panel.getByRole('button', { name: 'Review exclusion' }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(dialog).toContainText('Exclude account 22 as Synthetic fixture');
  expect(writes).toHaveLength(0);
  await dialog.getByLabel('Password').fill('fixture-only-password');
  await dialog.getByLabel('Authenticator code').fill('123456');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(panel.getByText('Account 22 · Synthetic fixture')).toBeVisible();
  expect(writes).toEqual([['PUT', { reason: 'synthetic' }, 'fixture', true]]);

  await panel.getByRole('button', { name: 'Remove exclusion for account 22' }).click();
  await expect(dialog).toContainText('does not opt the account in');
  expect(writes).toHaveLength(1);
  await dialog.getByLabel('Password').fill('fixture-only-password');
  await dialog.getByLabel('Authenticator code').fill('123456');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(panel.getByText('No managed exclusions.')).toBeVisible();
  expect(writes[1]).toEqual(['DELETE', null, 'fixture', true]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('unavailable analytics exclusion rules do not offer a write form', async ({ page }) => {
  await mockAnalytics(page);
  await page.route('**/api/super-admin/analytics/exclusions', async (route) =>
    route.fulfill({ status: 503, json: { error: { code: 'TEST_UNAVAILABLE', message: 'Test unavailable' } } }));
  await page.goto('/super-admin/dashboard?view=analytics');
  const panel = page.getByRole('region', { name: 'Analytics exclusions' });
  await panel.getByRole('button', { name: 'Manage exclusion rules' }).click();
  await expect(panel.getByRole('status')).toContainText('Exclusion rules are unavailable');
  await expect(panel.getByRole('form', { name: 'Set analytics exclusion' })).toHaveCount(0);
});
