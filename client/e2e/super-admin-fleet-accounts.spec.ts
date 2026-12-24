import { accessibilityScan } from './support/accessibility';
import { expect, test, type Page } from './support/test';

const college = { id: 7, name: 'North College', slug: 'north', status: 'suspended' };
const account = {
  id: 22, email: 'driver@campusbus.test', fullName: 'North Driver', role: 'driver', status: 'active',
  college, platformAccess: false, mustChangePassword: false, openSessions: 1,
  createdAt: '2026-12-01T00:00:00Z'
};
const bus = {
  busId: 3, busCode: 'N-3', capacity: 32, busStatus: 'active', position: null, driverName: null,
  routeId: null, routeCode: null, tripActive: false, registrationNumber: null, nextStopName: null,
  completed: false, version: 0
};

async function mockDashboard(page: Page) {
  const requests: URL[] = [];
  let mutations = 0;
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const method = route.request().method();
    const send = (json: unknown, status = 200) => route.fulfill({ json, status });
    if (url.pathname === '/api/auth/me') return send({
      user: { id: 1, email: 'owner@campusbus.test', fullName: 'Platform Owner', role: 'admin' },
      scope: 'platform', csrfToken: 'csrf-fixture', platformAccess: true
    });
    if (url.pathname === '/api/super-admin/overview') return send({
      counts: { students: 0, drivers: 0, college_admins: 0, buses_active: 0, buses_total: 0,
        trips_live: 0, trips_completed: 0, trips_ended_administratively: 0, incidents_open: 0 },
      recentColleges: [], recentActivity: []
    });
    if (url.pathname === '/api/super-admin/trips') return send({ items: [], total: 0, limit: 20, offset: 0 });
    if (url.pathname === '/api/super-admin/colleges') return send({ items: [college], total: 1 });
    if (url.pathname === '/api/super-admin/users') return send({ items: [account], total: 1 });
    if (url.pathname === '/api/super-admin/users/22') return send({
      account, sessions: { collegeSessions: mutations > 1 ? 0 : 1, platformSessions: 0 },
      platform: { granted: false, mfaEnrolled: false }, activity: [],
      counts: { activeTrips: 0 }
    });
    if (url.pathname === '/api/super-admin/users/22/sessions/revoke') {
      mutations += 1;
      return mutations === 1
        ? send({ error: { code: 'REAUTH_REQUIRED', message: 'Confirm your password to continue.' } }, 403)
        : send({ revokedSessions: 1 });
    }
    if (url.pathname === '/api/super-admin/reauth') return route.fulfill({ status: 204 });
    if (url.pathname === '/api/super-admin/fleet/catalog') return send({
      colleges: [college], buses: [{ id: 3, collegeId: 7 }], routes: []
    });
    if (url.pathname === '/api/super-admin/fleet') return send({ buses: [bus], serverTime: new Date().toISOString() });
    if (url.pathname === '/api/super-admin/socket-ticket') return send({ error: { code: 'LIVE_UNAVAILABLE', message: 'Socket unavailable.' } }, 503);
    if (url.pathname === '/api/config') return send({ thresholds: { liveMaxAgeS: 8, staleAfterS: 20, poorAccuracyM: 50 } });
    if (method === 'POST' && url.pathname === '/api/super-admin/activity') return send({
      idleExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      absoluteExpiresAt: new Date(Date.now() + 28_800_000).toISOString()
    });
    return send({ error: { code: 'NOT_MOCKED', message: url.pathname } }, 404);
  });
  return { requests, mutationCount: () => mutations };
}

test('Overview defers Fleet and Operations code until their sections are opened', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockDashboard(page);
  const heavySection = /\/(?:src\/(?:pages\/platform\/Platform(?:Fleet|Operations)\.tsx|lib\/(?:live|mapGeometry)\.ts)|assets\/(?:Platform(?:Fleet|Operations)|live|mapGeometry)-[^/]+\.js)(?:\?.*)?$/;
  const requested: string[] = [];
  let releaseFleet = () => {};
  const fleetGate = new Promise<void>((resolve) => { releaseFleet = resolve; });
  await page.route(heavySection, async (route) => {
    const url = route.request().url();
    requested.push(url);
    if (url.includes('PlatformFleet')) await fleetGate;
    await route.continue();
  });

  try {
    await page.goto('/super-admin/dashboard');
    await expect(page.getByRole('heading', { name: 'Platform totals' })).toBeVisible();
    expect(requested).toEqual([]);

    const nav = page.getByRole('navigation', { name: 'Super Admin sections' });
    await nav.getByRole('button', { name: 'Fleet', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Loading section…');
    await expect(nav).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Platform totals' })).toHaveCount(0);
    releaseFleet();
    await expect(page.getByRole('heading', { name: 'Global live map' })).toBeVisible();
    expect(requested.some((url) => url.includes('PlatformFleet'))).toBe(true);
    expect(requested.some((url) => url.includes('PlatformOperations'))).toBe(false);

    await nav.getByRole('button', { name: 'Trips', exact: true }).click();
    await expect(page).toHaveURL(/view=trips$/);
    await expect(page.getByRole('heading', { name: 'Trips', exact: true })).toBeVisible();
    expect(requested.some((url) => url.includes('PlatformOperations'))).toBe(true);
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Global live map' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Platform totals' })).toBeVisible();
  } finally {
    releaseFleet();
  }
});

test('Accounts applies filters and retries session revocation after step-up', async ({ page }) => {
  test.setTimeout(25_000);
  const mock = await mockDashboard(page);
  await page.goto('/super-admin/dashboard?view=accounts');
  await page.getByLabel('Role', { exact: true }).selectOption('driver');
  await page.getByLabel('College', { exact: true }).selectOption('7');
  await page.getByLabel('Search by name or email').fill('North Driver');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect.poll(() => mock.requests.some(({ pathname, searchParams }) =>
    pathname === '/api/super-admin/users' && searchParams.get('role') === 'driver' &&
    searchParams.get('collegeId') === '7' && searchParams.get('q') === 'North Driver')).toBe(true);

  await page.getByRole('button', { name: 'Manage North Driver' }).click();
  const details = page.getByRole('dialog', { name: 'Account: North Driver' });
  await details.getByRole('button', { name: 'Sign out all sessions' }).click();
  await details.getByRole('form', { name: 'Sign out all sessions' }).getByRole('button').click();
  const stepUp = page.getByRole('dialog', { name: 'Confirm it is you' });
  await stepUp.getByLabel('Password').fill('example-test-password');
  await stepUp.getByLabel('Authenticator code').fill('123456');
  await stepUp.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(details.getByText('Signed out 1 session(s).')).toBeVisible();
  expect(mock.mutationCount()).toBe(2);
});

test('Fleet keeps an untracked bus in the directory and off the map', async ({ page }) => {
  test.setTimeout(40_000);
  await page.setViewportSize({ width: 320, height: 780 });
  await mockDashboard(page);
  await page.goto('/super-admin/dashboard?view=fleet');
  const mark = page.locator('.sa-brand > .cb-logo');
  await expect(mark).toBeVisible();
  await expect(mark).toHaveAttribute('src', '/brand/campusbus-logo.svg');
  await expect.poll(async () => (await mark.boundingBox())?.width ?? 0).toBeLessThanOrEqual(48);
  await expect(page.getByText('0 on map · 1 without a valid GPS position')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Platform fleet map' })).toBeVisible();
  await expect(page.locator('.fleet-marker-wrap')).toHaveCount(0);
  await expect(page.getByText('College suspended', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'N-3 details' }).click();
  const details = page.getByRole('dialog', { name: 'Bus N-3' });
  await expect(details.getByText('32', { exact: true })).toBeVisible();
  await expect(details.getByText('No accepted GPS fix')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByLabel('Search fleet').fill('unmatched');
  await expect(page.locator(".sa-tile").filter({hasText: "Registered"}).locator(".sa-tile-value")).toHaveText("0");
  await expect(page.getByText('No registered buses match these filters.')).toBeVisible();
  for (const width of [320, 375, 390, 768, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 780 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 320, height: 780 });

  const result = await accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(result.violations.map(({ id }) => id)).toEqual([]);
});


test('a second account email link opens its own form in the same tab', async ({ page }) => {
  const first = 'a'.repeat(43);
  const second = 'b'.repeat(43);
  const calls: { token: string; purpose: string }[] = [];
  await page.route('**/api/auth/account-link', async (route) => {
    calls.push(route.request().postDataJSON());
    await route.fulfill({ status: 204 });
  });
  await page.goto(`/account/email-link#purpose=verify&token=${first}`);
  await page.getByRole('button', { name: 'Verify email' }).click();
  await expect(page.getByText('Your recovery email is verified.')).toBeVisible();
  await page.goto(`/account/email-link#purpose=reset&token=${second}`);
  await page.locator('#link-password').fill('isolated-test-password');
  await page.locator('#link-confirm').fill('isolated-test-password');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByText('Your password was saved.')).toBeVisible();
  expect(calls).toMatchObject([{ token: first, purpose: 'verify' }, { token: second, purpose: 'reset' }]);
  expect(new URL(page.url()).hash).toBe('');
});

test('transfer requires a verified address and an explicit choice to end trips', async ({ page }) => {
  await mockDashboard(page);
  await page.route('**/api/super-admin/colleges?*', (route) => route.fulfill({
    json: { items: [college, { ...college, id: 8, name: 'South College', slug: 'south', status: 'active' }], total: 2 }
  }));
  await page.route('**/api/super-admin/users/22/transfer', async (route) => {
    expect(route.request().postDataJSON()).toEqual({
      collegeId: 8, email: account.email, reason: 'Campus relocation', endActiveTrips: false
    });
    await route.fulfill({ status: 201, json: { userId: 23, revokedSessions: 1, endedTrips: 0, releasedAssignments: 1 } });
  });
  await page.goto('/super-admin/dashboard?view=accounts');
  await page.getByRole('button', { name: 'Manage North Driver' }).click();
  await page.getByRole('button', { name: 'Transfer college' }).click();
  await page.getByLabel('Destination college').selectOption('8');
  await page.getByLabel('Confirm verified email').fill(account.email);
  await page.getByLabel('Reason for transfer').fill('Campus relocation');
  await expect(page.getByLabel('End any active trips')).not.toBeChecked();
  await page.getByRole('button', { name: 'Confirm transfer' }).click();
  await expect(page.getByText(/North Driver transferred to South College/)).toBeVisible();
});
