import type { Role } from '@campusbus/shared';
import { accessibilityScan } from './support/accessibility';
import { expect, test, type Browser, type BrowserContext, type Page } from './support/test';
import { clientContextOptions } from './support/client';
import { apiCall } from './support/trip';
import { enterVerifiedStop } from './support/routeBuilder';

// Administrator acceptance scenarios from the brief, run against the isolated e2e database.
// The administrator signs in once; later tests reuse that session through stored state so the
// sign-in rate limiter is not exhausted. Each test that creates records uses a unique suffix.
const PASSWORD = 'demo-password-change-me';
let adminState: Awaited<ReturnType<BrowserContext['storageState']>>;
const stamp = String(Date.now()).slice(-6);

async function signIn(page: Page, role: Role, email: string, password: string) {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

async function adminPage(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ ...clientContextOptions(),  storageState: adminState, viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  return { context, page };
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext(clientContextOptions());
  const page = await context.newPage();
  await signIn(page, 'admin', 'admin@campusbus.test', PASSWORD);
  adminState = await context.storageState();
  await context.close();
});

test.describe('administrator scenarios', () => {
  test('scenario 8: an empty fleet, no trips and no activity render their empty states', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    await page.route('**/api/admin/fleet', (route) =>
      route.fulfill({ json: { buses: [], openIncidents: 0, activeTrips: 0, serverTime: new Date().toISOString() } }));
    await page.route('**/api/admin/trips*', (route) => route.fulfill({ json: { items: [], total: 0, limit: 10, offset: 0 } }));
    await page.route('**/api/admin/audit*', (route) => route.fulfill({ json: { items: [], total: 0, limit: 10, offset: 0 } }));
    await page.goto('/admin');
    await expect(page.getByText('No bus has an accepted GPS fix yet')).toBeVisible();
    await expect(page.getByText('No trips are running right now.')).toBeVisible();
    await expect(page.getByText('No administrative activity has been recorded yet.')).toBeVisible();
    await context.close();
  });

  test('scenarios 22, 23 and 32: add a bus, edit it, and see both in the activity feed', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    const code = `B-${stamp}`;
    await page.goto('/admin/buses');
    await page.locator('summary').filter({ hasText: 'Add a bus' }).click();
    await page.locator('#bus-code').fill(code);
    await page.locator('#bus-capacity').fill('40');
    await page.getByRole('button', { name: 'Add bus' }).click();
    const row = page.getByRole('row', { name: new RegExp(`^${code} `) });
    await expect(row).toBeVisible();
    await expect(row).toContainText('40');

    await page.getByRole('button', { name: `Edit bus ${code}` }).click();
    const editForm = page.getByRole('form', { name: `Edit bus ${code}` });
    await editForm.getByLabel('Capacity (1 to 200 seats)').fill('45');
    await editForm.getByRole('button', { name: 'Save changes' }).click();
    await expect(row).toContainText('45');

    await page.goto('/admin/activity');
    await expect(page.getByText('Bus added').first()).toBeVisible();
    await expect(page.getByText('Bus updated').first()).toBeVisible();
    await context.close();
  });

  test('scenarios 21, 24 and 25: create a route, order its stops, and see the order persist', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    const name = `Route ${stamp}`;
    await page.goto('/admin/routes');
    await expect(page.getByRole('link', { name: 'CampusBus administrator home' }).locator('img.cb-logo')).toHaveAttribute('src', '/brand/campusbus-logo.svg');
    await page.getByText('Create a route', { exact: true }).click();
    await page.locator('#route-name').fill(name);
    await enterVerifiedStop(page, 'Starting point', 'Alpha Gate', '28.6700', '77.4500');
    await enterVerifiedStop(page, 'Ending point', 'Beta Hall', '28.6710', '77.4510');
    await page.getByRole('button', { name: 'Create route' }).click();
    const routeRow = page.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) });
    await expect(routeRow).toBeVisible();
    await expect(routeRow.getByRole('rowheader')).toHaveText(/\S/);
    await routeRow.getByRole('button', { name: 'Edit' }).click();

    const stops = [['Alpha Gate', '28.6700', '77.4500'], ['Beta Hall', '28.6710', '77.4510'], ['Gamma Lab', '28.6720', '77.4520']] as const;
    const existing = await page.locator('input[id^="stop-name-"]').count();
    for (let i = existing; i < stops.length; i++) await page.getByRole('button', { name: 'Add stop' }).click();
    for (const [i, [name, lat, lng]] of stops.entries()) {
      await page.locator(`#stop-name-${i}`).fill(name);
      await page.locator(`#stop-lat-${i}`).fill(lat);
      await page.locator(`#stop-lng-${i}`).fill(lng);
    }
    await page.getByRole('button', { name: 'Save stops' }).click();
    await expect(page.getByText('Stops saved in order.')).toBeVisible();

    // Move the last stop up one place, so the order is Alpha, Gamma, Beta.
    await page.getByRole('button', { name: 'Move stop 3 up' }).click();
    await page.getByRole('button', { name: 'Save stops' }).click();
    // Wait for the server's confirmation before reloading, so the reload cannot abort the save.
    await expect(page.getByText('Stops saved in order.')).toBeVisible();

    await page.reload();
    await routeRow.getByRole('button', { name: 'Edit' }).click();
    await expect(page.locator('#stop-name-0')).toHaveValue('Alpha Gate');
    await expect(page.locator('#stop-name-1')).toHaveValue('Gamma Lab');
    await expect(page.locator('#stop-name-2')).toHaveValue('Beta Hall');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#stop-lat-0').fill('91');
    await page.getByRole('button', { name: 'Save stops' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /stop 1 needs a latitude/i })).toBeVisible();
    await expect(page.locator('#stop-name-0')).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'R-1 (UNVERIFIED)', exact: true }) }).getByRole('button', { name: 'Edit' }).click();
    const discard = page.getByRole('alertdialog', { name: 'Discard unsaved route changes?' });
    await discard.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('#stop-lat-0')).toHaveValue('91');
    await page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'R-1 (UNVERIFIED)', exact: true }) }).getByRole('button', { name: 'Edit' }).click();
    await discard.getByRole('button', { name: 'Discard and open route' }).click();
    await expect(page.locator('#stop-name-0')).toHaveValue('Main Gate (placeholder)');

    await context.close();
  });

  test('scenario 21: the seeded route shows its stops in stored order', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    await page.goto('/admin/routes');
    await page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'R-1 (UNVERIFIED)', exact: true }) }).getByRole('button', { name: 'Edit' }).click();
    const names = await page.locator('input[id^="stop-name-"]').evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
    expect(names).toEqual(['Main Gate (placeholder)', 'Hostel Block (placeholder)', 'Library (placeholder)', 'Academic Block (placeholder)']);
    await context.close();
  });

  test('scenario 24: an administrator renames a route and the name persists after reload', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    const original = `Original ${stamp}`;
    const renamed = `Renamed ${stamp}`;
    await page.goto('/admin/routes');
    await page.getByText('Create a route', { exact: true }).click();
    await page.locator('#route-name').fill(original);
    await enterVerifiedStop(page, 'Starting point', 'North Gate', '28.6991', '77.4500');
    await enterVerifiedStop(page, 'Ending point', 'South Gate', '28.6915', '77.4510');
    await page.getByRole('button', { name: 'Create route' }).click();
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: original, exact: true }) });
    await expect(row).toBeVisible();
    const routeCode = await row.getByRole('rowheader').innerText();
    expect(routeCode.trim()).not.toBe('');
    await row.getByRole('button', { name: 'Edit' }).click();
    const rename = page.getByRole('form', { name: 'Rename route' });
    await rename.getByLabel('Route name').fill(renamed);
    await rename.getByRole('button', { name: 'Save name' }).click();
    await expect(page.getByText('Route name saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('row', { name: new RegExp(renamed) })).toBeVisible();
    await expect(page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: routeCode, exact: true }) })).toContainText(renamed);
    await context.close();
  });

  test('scenario 26: an administrator creates a driver account', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    const email = `driver-${stamp}@campusbus.test`;
    await page.goto('/admin/drivers');
    await page.locator('summary').filter({ hasText: 'Create a driver account' }).click();
    await page.locator('#driver-name').fill(`Driver ${stamp}`);
    await page.locator('#driver-email').fill(email);
    await page.locator('#driver-password').fill('a-long-initial-password-1');
    await page.getByRole('button', { name: /Create driver|Create account|Add driver/ }).click();
    await expect(page.getByRole('row', { name: new RegExp(email) })).toBeVisible();
    await context.close();
  });

  test('scenarios 27 and 28: create, replace and revoke an assignment while preventing duplicates', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    const driverName = `Assignment Driver ${stamp}`;
    const bus = `ASG-${stamp}`;
    const spare = `SPARE-${stamp}`;
    try {
      await page.goto('/admin');
      await expect(page.getByRole('heading', { name: 'Live Fleet Tracking' })).toBeVisible();
      expect((await apiCall(page, 'POST', '/api/admin/drivers', {
        fullName: driverName, email: `assignment-${stamp}@campusbus.test`, password: 'assignment-test-password'
      })).status).toBe(201);
      for (const code of [bus, spare]) {
        expect((await apiCall(page, 'POST', '/api/admin/buses', { code, capacity: 30 })).status).toBe(201);
      }

      await page.goto('/admin/trips');
      await page.getByRole('button', { name: 'Assign a driver', exact: true }).click();
      const driver = page.getByLabel('Driver', { exact: true });
      const vehicle = page.getByLabel('Bus', { exact: true });
      const route = page.getByLabel('Route', { exact: true });
      await driver.selectOption({ label: driverName });
      await vehicle.selectOption({ label: bus });
      await route.selectOption({ label: 'R-1 (UNVERIFIED)' });
      const create = page.getByRole('form', { name: 'Create assignment' });
      await create.getByRole('button', { name: 'Assign' }).click();
      await expect(page.getByText('Assignment created.', { exact: true })).toBeVisible();

      await driver.selectOption({ label: driverName });
      await vehicle.selectOption({ label: spare });
      await route.selectOption({ label: 'R-2 (UNVERIFIED)' });
      await create.getByRole('button', { name: 'Assign' }).click();
      await expect(page.getByRole('alert')).toContainText('This driver already has an active assignment.');

      await page.getByRole('button', { name: `Replace assignment of ${driverName}` }).click();
      await vehicle.selectOption({ label: spare });
      await route.selectOption({ label: 'R-2 (UNVERIFIED)' });
      const replace = page.getByRole('form', { name: 'Replace assignment' });
      await replace.getByRole('button', { name: 'Replace assignment', exact: true }).click();
      await expect(page.getByText('Assignment replaced. The driver has been notified.')).toBeVisible();
      const replacedRow = page.getByRole('row').filter({ hasText: driverName }).filter({ hasText: spare });
      await expect(replacedRow).toContainText('Active');

      await replacedRow.getByRole('button', { name: `End assignment of ${driverName}` }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'End assignment' }).click();
      await expect(replacedRow).toContainText('Ended');
    } finally {
      await context.close();
    }
  });

  test('scenario 30: an announcement is posted, published, and stays published after reload', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    const title = `Notice ${stamp}`;
    await page.goto('/admin/announcements');
    await page.locator('summary').filter({ hasText: 'New announcement' }).click();
    await page.locator('#ann-title').fill(title);
    await page.locator('#ann-body').fill('Scheduled maintenance on the Hostel route.');
    await page.getByRole('button', { name: 'Post announcement' }).click();
    const row = page.getByRole('row', { name: new RegExp(title) });
    await expect(row).toBeVisible();
    if (await row.getByText('Hidden', { exact: true }).count()) {
      await row.getByRole('button', { name: /Publish/ }).click();
    }
    await expect(row.getByText('Published', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('row', { name: new RegExp(title) }).getByText('Published', { exact: true })).toBeVisible();
    await context.close();
  });

  test('scenario 4: a driver is denied the administrator area', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await signIn(page, 'driver', 'driver1@campusbus.test', PASSWORD);
    await page.goto('/admin');
    await expect(page).not.toHaveURL(/\/admin/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Live Fleet Tracking' })).toHaveCount(0);
    await context.close();
  });

  test('scenario 35: keyboard navigation reaches every destination and no browser errors occur', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await adminPage(browser);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const errors: string[] = [];
    let rateLimited = 0;
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.status() === 429) rateLimited += 1;
    });
    page.on('console', (m) => {
      // Map tiles come from an external host that the sandbox cannot reach; only local failures count.
      const origin = m.location().url;
      if (m.type() === 'error' && (origin === '' || /127\.0\.0\.1|localhost/.test(origin))) errors.push(m.text());
    });
    for (const name of ['Fleet (Buses)', 'Routes & Stops', 'Drivers', 'Trip Management', 'Announcements', 'Users', 'Reports & Analytics', 'Settings', 'Dashboard']) {
      await page.getByRole('link', { name, exact: true }).first().focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    }
    expect(rateLimited).toBe(0);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('scenarios 34 and accessibility: the overview has no serious axe violations', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const results = await accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${v.id}: ${v.nodes.length} node(s)`)).toEqual([]);
    await context.close();
  });

  test('light and dark themes: the console switches, remembers the choice, and passes contrast checks in dark', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    await page.goto('/admin/settings');
    const toggle = page.getByRole('button', { name: 'Dark theme' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.reload();
    await expect(page.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'true');
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const results = await accessibilityScan(page).withTags(['wcag2aa']).include('.admin-app').analyze();
    const contrast = results.violations.filter((v) => v.id === 'color-contrast');
    expect(contrast.map((v) => `${v.nodes.length} node(s)`)).toEqual([]);

    await page.goto('/admin/settings');
    await page.getByRole('button', { name: 'Dark theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await context.close();
  });

  // Last in the file: logging out revokes the session that the stored state shares with other tests.
  test('scenario 33: logout ends the session and the administrator area is no longer reachable', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page).not.toHaveURL(/\/admin/, { timeout: 20_000 });
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/signin|\/choose-role|\/$/, { timeout: 20_000 });
    await context.close();
  });
});
