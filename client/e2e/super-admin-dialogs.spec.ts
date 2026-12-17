import { expect, test, type Page, type Route } from './support/test';

// Regression tests for stacked dialogs, focus management, re-authentication outcomes, duplicate submission and the
// platform inactivity warning. The Super Admin API is mocked so these tests exercise the real client behaviour
// without MFA. The server-side deadlines are covered by the server integration suite.

const COLLEGE = {
  id: 7,
  slug: 'demo-college',
  name: 'Demo College',
  status: 'active',
  statusReason: null,
  publicStudentEnrollment: false,
  statusChangedAt: '2026-12-01T00:00:00.000Z',
  suspendedAt: null,
  archivedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  memberCount: 10,
  busCount: 3,
  activeTrips: 0
};

const DETAIL = {
  college: COLLEGE,
  counts: { members: 10, drivers: 2, buses: 3, activeTrips: 0, openIncidents: 0 },
  history: []
};

const SESSION = {
  user: { id: 1, email: 'owner@campusbus.test', fullName: 'Platform Owner', role: 'admin' },
  scope: 'platform',
  csrfToken: 'csrf-test-token',
  platformAccess: true
};

interface MockOptions {
  /** Responses for POST /lifecycle, in order. The last one repeats. */
  lifecycle?: { status: number; body: unknown }[];
  /** Status for POST /reauth. */
  reauthStatus?: number;
  /** Delay before lifecycle responds, in milliseconds. Used to hold a request in flight. */
  lifecycleDelayMs?: number;
}

interface Mock {
  calls: { lifecycle: number; reauth: number; activity: number; session: number };
}

function json(route: Route, status: number, body: unknown) {
  return route.fulfill({ status, contentType: 'application/json', body: body === undefined ? '' : JSON.stringify(body) });
}

async function mockPlatform(page: Page, options: MockOptions = {}): Promise<Mock> {
  const mock: Mock = { calls: { lifecycle: 0, reauth: 0, activity: 0, session: 0 } };
  const lifecycle = options.lifecycle ?? [{ status: 200, body: { ...DETAIL, effects: { endedTrips: 0, releasedAssignments: 0, revokedSessions: 0, openIncidents: 0 } } }];
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (path === '/api/auth/me') {
      mock.calls.session += 1;
      return json(route, 200, SESSION);
    }
    if (path === '/api/super-admin/activity') {
      mock.calls.activity += 1;
      // Playwright's clock is fake inside the page, so the deadlines are computed from the page's own time.
      const now = await page.evaluate(() => Date.now());
      return json(route, 200, {
        idleExpiresAt: new Date(now + 15 * 60_000).toISOString(),
        absoluteExpiresAt: new Date(now + 8 * 3_600_000).toISOString(),
        idleTimeoutMs: 15 * 60_000,
        absoluteLifetimeMs: 8 * 3_600_000
      });
    }
    if (path === '/api/super-admin/colleges' && req.method() === 'GET') {
      return json(route, 200, { items: [COLLEGE], total: 1, limit: 20, offset: 0 });
    }
    if (path === `/api/super-admin/colleges/${COLLEGE.id}` && req.method() === 'GET') {
      return json(route, 200, DETAIL);
    }
    if (path === `/api/super-admin/colleges/${COLLEGE.id}/lifecycle`) {
      mock.calls.lifecycle += 1;
      const index = Math.min(mock.calls.lifecycle - 1, lifecycle.length - 1);
      const step = lifecycle[index]!;
      if (options.lifecycleDelayMs) await new Promise((r) => setTimeout(r, options.lifecycleDelayMs));
      return json(route, step.status, step.body);
    }
    if (path === '/api/super-admin/reauth') {
      mock.calls.reauth += 1;
      if (options.reauthStatus && options.reauthStatus !== 204) {
        return json(route, options.reauthStatus, { error: { code: 'INVALID_CREDENTIALS', message: 'The password or authenticator code is incorrect.' } });
      }
      return json(route, 204, undefined);
    }
    if (path === '/api/super-admin/overview') {
      return json(route, 200, { counts: { students: 0, drivers: 0, college_admins: 0, buses_total: 0, buses_active: 0, trips_live: 0, trips_completed: 0, trips_ended_administratively: 0, incidents_open: 0 }, recentColleges: [], recentActivity: [] });
    }
    return json(route, 404, { error: { code: 'NOT_MOCKED', message: `Unmocked ${path}` } });
  });
  return mock;
}

test('small-screen section picker keeps the same destinations and browser history as desktop navigation', async ({ page }) => {
  await mockPlatform(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/super-admin/dashboard?view=colleges');
  const nav = page.getByRole('navigation', { name: 'Super Admin sections' });
  const picker = nav.getByRole('combobox', { name: 'Section' });
  await expect(picker).toHaveValue('colleges');
  const go = nav.getByRole('button', { name: 'Go', exact: true });
  await expect(nav.getByRole('button')).toHaveCount(1);
  const groups: ReadonlyArray<readonly [string, ReadonlyArray<readonly [string, string]>]> = [
    ['Operations', [
      ['overview', 'Overview'], ['incidents', 'Incidents'], ['system-health', 'System health'], ['fleet', 'Fleet']
    ]],
    ['Campus management', [
      ['colleges', 'Colleges'], ['accounts', 'Accounts'], ['routes', 'Routes and schedules'],
      ['trips', 'Trips'], ['assignments', 'Assignments'], ['announcements', 'Announcements']
    ]],
    ['Growth', [['analytics', 'Analytics'], ['feedback', 'Feedback']]],
    ['Security and settings', [['audit', 'Audit log'], ['settings', 'Settings']]]
  ];
  const destinations = groups.flatMap(([, items]) => items.map(([value, label]) => ({ value, label })));
  const labels = destinations.map(({ label }) => label);
  const options = picker.getByRole('option');
  await expect(options).toHaveText(labels);
  expect(await options.evaluateAll((elements) => elements.map((element) => (element as HTMLOptionElement).value)))
    .toEqual(destinations.map(({ value }) => value));
  const mobileGroups = picker.locator('optgroup');
  await expect(mobileGroups).toHaveCount(groups.length);
  for (const [index, [name, items]] of groups.entries()) {
    const group = mobileGroups.nth(index);
    await expect(group).toHaveAttribute('label', name);
    await expect(group.getByRole('option')).toHaveText(items.map(([, label]) => label));
  }
  await expect(page.getByRole('button', { name: 'Manage Demo College' })).toBeVisible();
  expect((await picker.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect((await go.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await picker.focus();
  await picker.selectOption('overview');
  await expect(picker).toBeFocused();
  await expect(page).toHaveURL(/view=colleges$/);
  await expect(page.getByRole('button', { name: 'Manage Demo College' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(go).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(go).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Platform totals' })).toBeVisible();
  await expect(page).toHaveURL(/\/super-admin\/dashboard$/);
  await page.goBack();
  await expect(picker).toHaveValue('colleges');
  await expect(page.getByRole('button', { name: 'Manage Demo College' })).toBeVisible();

  await page.setViewportSize({ width: 1024, height: 800 });
  await expect(picker).toBeHidden();
  await expect(nav.getByRole('button')).toHaveText(labels);
  for (const [name, items] of groups) {
    await expect(nav.getByRole('group', { name, exact: true }).getByRole('button'))
      .toHaveText(items.map(([, label]) => label));
  }
  await expect(nav.getByRole('button', { name: 'Colleges', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('platform operator must explicitly confirm public enrollment and can close it without altering existing accounts', async ({page}) => {
  await mockPlatform(page);
  const changes:boolean[] = [];
  await page.route('**/api/super-admin/colleges/7/public-enrollment', async route => {
    const enabled = route.request().postDataJSON().enabled as boolean;
    changes.push(enabled);
    return json(route,200,{ ...DETAIL, college:{ ...COLLEGE, publicStudentEnrollment: enabled } });
  });
  await page.goto('/super-admin/dashboard?view=colleges');
  await page.getByRole('button', { name:'Manage Demo College' }).click();
  const modal = page.getByRole('dialog',{name:'Manage Demo College'});
  await modal.getByRole('button',{name:'Open public enrollment'}).click();
  await expect(modal.getByText(/will not verify their affiliation/)).toBeVisible();
  await modal.getByRole('button',{name:'Keep invitation only'}).click();
  expect(changes).toEqual([]);
  await modal.getByRole('button',{name:'Open public enrollment'}).click();
  await modal.getByRole('button',{name:'Confirm public enrollment'}).click();
  await expect(modal.getByText('Public sign-ups are open.')).toBeVisible();
  await modal.getByRole('button',{name:'Close public enrollment'}).click();
  await expect(modal.getByText(/Existing accounts are unchanged/)).toBeVisible();
  expect(changes).toEqual([true,false]);
});

const REAUTH_REQUIRED = { status: 403, body: { error: { code: 'REAUTH_REQUIRED', message: 'Confirm your password to continue.' } } };

/** Opens the college, starts a suspension that needs re-authentication, and leaves the re-authentication dialog open. */
async function openReauthOverCollege(page: Page) {
  await page.goto('/super-admin/dashboard?view=colleges');
  await page.getByRole('button', { name: 'Manage Demo College' }).click();
  const college = page.getByRole('dialog', { name: 'Manage Demo College' });
  await expect(college).toBeVisible();
  await college.getByRole('button', { name: 'Suspend', exact: true }).click();
  await college.getByLabel('Reason (shown to operators in the history)').fill('Maintenance window');
  await college.getByRole('button', { name: 'Confirm suspend' }).click();
  const reauth = page.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(reauth).toBeVisible();
  return { college, reauth };
}

test.describe('Super Admin dialogs', () => {
  test('Escape closes only the topmost dialog, and focus returns to the dialog beneath it', async ({ page }) => {
    await mockPlatform(page, { lifecycle: [REAUTH_REQUIRED] });
    const { college, reauth } = await openReauthOverCollege(page);

    // The dialog beneath is inert: it cannot receive pointer or keyboard interaction while covered.
    await expect(college.locator('xpath=ancestor::div[contains(@class,"sa-modal-backdrop")][1]')).toHaveAttribute('inert', '');

    await page.keyboard.press('Escape');
    await expect(reauth).toHaveCount(0);
    await expect(college).toBeVisible();
    await expect(college.locator('xpath=ancestor::div[contains(@class,"sa-modal-backdrop")][1]')).not.toHaveAttribute('inert', '');
    await expect(college.getByRole('button', { name: 'Confirm suspend' })).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(college).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Manage Demo College' })).toBeFocused();
  });

  test('keyboard focus stays inside the active re-authentication dialog', async ({ page }) => {
    await mockPlatform(page, { lifecycle: [REAUTH_REQUIRED] });
    const { reauth } = await openReauthOverCollege(page);
    for (let i = 0; i < 12; i += 1) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
        const top = dialogs[dialogs.length - 1];
        return !!top && top.contains(document.activeElement);
      });
      expect(inside).toBe(true);
    }
    await expect(reauth.getByLabel('Password')).toBeVisible();
  });

  test('cancelling re-authentication does not run the pending sensitive operation', async ({ page }) => {
    const mock = await mockPlatform(page, { lifecycle: [REAUTH_REQUIRED] });
    const { reauth, college } = await openReauthOverCollege(page);
    expect(mock.calls.lifecycle).toBe(1);

    await reauth.getByRole('button', { name: 'Close Confirm it is you' }).click();
    await expect(reauth).toHaveCount(0);
    await expect(college).toBeVisible();
    await page.waitForTimeout(300);
    expect(mock.calls.lifecycle).toBe(1);
    expect(mock.calls.reauth).toBe(0);
  });

  test('successful re-authentication resumes the intended operation exactly once', async ({ page }) => {
    const mock = await mockPlatform(page, {
      lifecycle: [REAUTH_REQUIRED, { status: 200, body: { ...DETAIL, college: { ...COLLEGE, status: 'suspended' }, effects: { endedTrips: 0, releasedAssignments: 0, revokedSessions: 0, openIncidents: 0 } } }]
    });
    const { reauth } = await openReauthOverCollege(page);

    await reauth.getByLabel('Password').fill('demo-password-change-me');
    await reauth.getByLabel('Authenticator code').fill('123456');
    // A double submit must not confirm twice or replay the operation twice.
    await reauth.getByRole('button', { name: 'Confirm', exact: true }).dblclick();

    await expect(reauth).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Manage Demo College' }).getByText('Suspended').first()).toBeVisible();
    expect(mock.calls.reauth).toBe(1);
    expect(mock.calls.lifecycle).toBe(2);
  });

  test('a failed re-authentication keeps the dialog open and does not run the operation', async ({ page }) => {
    const mock = await mockPlatform(page, { lifecycle: [REAUTH_REQUIRED], reauthStatus: 401 });
    const { reauth } = await openReauthOverCollege(page);
    await reauth.getByLabel('Password').fill('wrong');
    await reauth.getByLabel('Authenticator code').fill('000000');
    await reauth.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(reauth.getByRole('alert')).toContainText('The password or authenticator code is incorrect.');
    await expect(reauth).toBeVisible();
    expect(mock.calls.lifecycle).toBe(1);
  });

  test('a double click on a lifecycle action sends one request', async ({ page }) => {
    const mock = await mockPlatform(page, { lifecycleDelayMs: 600 });
    await page.goto('/super-admin/dashboard?view=colleges');
    await page.getByRole('button', { name: 'Manage Demo College' }).click();
    const college = page.getByRole('dialog', { name: 'Manage Demo College' });
    await college.getByRole('button', { name: 'Suspend', exact: true }).click();
    await college.getByLabel('Reason (shown to operators in the history)').fill('Maintenance window');
    await college.getByRole('button', { name: 'Confirm suspend' }).dblclick();
    await page.waitForTimeout(900);
    expect(mock.calls.lifecycle).toBe(1);
  });

  test('clicking the backdrop of the top dialog does not close the dialog beneath it', async ({ page }) => {
    await mockPlatform(page, { lifecycle: [REAUTH_REQUIRED] });
    const { college, reauth } = await openReauthOverCollege(page);
    await page.mouse.click(5, 5);
    await expect(reauth).toHaveCount(0);
    await expect(college).toBeVisible();
  });
});

test.describe('Super Admin inactivity', () => {
  test('a background session check does not extend the session, and the operator is warned before the idle timeout', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-11T09:00:00.000Z') });
    const mock = await mockPlatform(page);
    await page.goto('/super-admin/dashboard?view=colleges');
    await expect(page.getByRole('button', { name: 'Manage Demo College' })).toBeVisible();
    expect(mock.calls.activity).toBe(1);

    // Background checks run every minute. None of them may report activity.
    await page.clock.runFor('12:00');
    expect(mock.calls.session).toBeGreaterThan(5);
    expect(mock.calls.activity).toBe(1);

    // Two minutes before the idle deadline, the warning appears.
    await page.clock.runFor('01:30');
    await expect(page.getByRole('dialog', { name: 'Still there?' })).toBeVisible();
  });

  test('staying signed in reports activity and closes the warning', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-11T09:00:00.000Z') });
    const mock = await mockPlatform(page);
    await page.goto('/super-admin/dashboard?view=colleges');
    await expect(page.getByRole('button', { name: 'Manage Demo College' })).toBeVisible();
    await page.clock.runFor('13:30');
    const warning = page.getByRole('dialog', { name: 'Still there?' });
    await expect(warning).toBeVisible();
    await warning.getByRole('button', { name: 'Stay signed in' }).click();
    await expect(warning).toHaveCount(0);
    // The press itself is also real interaction, so the report may be sent once or twice. It must be at least one more.
    expect(mock.calls.activity).toBeGreaterThanOrEqual(2);
  });

  test('an idle session ends with an inactivity notice when the idle deadline passes', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-11T09:00:00.000Z') });
    await mockPlatform(page);
    await page.goto('/super-admin/dashboard?view=colleges');
    await expect(page.getByRole('button', { name: 'Manage Demo College' })).toBeVisible();
    await page.clock.runFor('15:30');
    await expect(page.getByText('Your session ended after 15 minutes of inactivity.')).toBeVisible();
  });
});
