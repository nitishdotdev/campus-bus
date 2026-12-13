import { expect, test, type Page } from './support/test';

function mockSignedIn(page: Page, role: 'student' | 'driver' | 'admin', scope: 'college' | 'platform' = 'college') {
  return page.route('**/api/auth/me', (route) => route.fulfill({ json: {
    user: { id: 1, email: 'student@campusbus.test', fullName: 'QA account', role },
    scope, platformAccess: scope === 'platform', csrfToken: 'test-fixture'
  } }));
}

test('signed-in students can send feedback without losing the draft on request failure', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: {} }));
  await mockSignedIn(page, 'student');
  let sends = 0;
  let withdrawals = 0;
  const bodies: unknown[] = [];
  await page.route('**/api/feedback', async (route) => {
    expect(route.request().headers()['x-csrf-token']).toBe('test-fixture');
    if (route.request().method() === 'DELETE') {
      withdrawals++;
      return route.fulfill({ json: { deleted: 1 } });
    }
    expect(route.request().method()).toBe('POST');
    bodies.push(route.request().postDataJSON());
    if (++sends === 1) return route.abort('internetdisconnected');
    return route.fulfill({ status: 201, json: { id: 31 } });
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/student/settings');
  const card = page.getByRole('region', { name: 'Product feedback' });
  await card.getByLabel('Feedback type').selectOption('feature');
  await card.getByLabel('Satisfaction rating (optional)').selectOption('4');
  await card.getByLabel('Message').fill('Add a high-contrast schedule view.');
  await card.getByRole('button', { name: 'Send feedback' }).click();
  await expect(card.getByRole('alert')).toContainText('CampusBus');
  await expect(card.getByLabel('Message')).toHaveValue('Add a high-contrast schedule view.');
  await card.getByRole('button', { name: 'Send feedback' }).click();
  await expect(card.getByRole('status')).toHaveText('Feedback sent. Thank you!');
  await expect(card.getByLabel('Message')).toBeEmpty();
  expect(bodies).toEqual([
    { category: 'feature', message: 'Add a high-contrast schedule view.', rating: 4 },
    { category: 'feature', message: 'Add a high-contrast schedule view.', rating: 4 }
  ]);
  await card.getByRole('button', { name: 'Manage submitted feedback' }).click();
  await card.getByRole('button', { name: 'Cancel removal' }).click();
  expect(withdrawals).toBe(0);
  await card.getByRole('button', { name: 'Manage submitted feedback' }).click();
  await card.getByRole('button', { name: 'Remove my submitted feedback' }).click();
  await expect(card.getByRole('status')).toHaveText('Your submitted feedback was removed.');
  expect(withdrawals).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('student demo settings do not expose the feedback form or send feedback', async ({ page }) => {
  const feedbackRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/feedback') feedbackRequests.push(request.method());
  });
  await page.route('**/api/auth/me', (route) => route.fulfill({ status: 401, json: {} }));
  await page.goto('/demo/student/settings');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Product feedback' })).toHaveCount(0);
  expect(feedbackRequests).toEqual([]);
});

test('platform inbox filters and changes status, and message markup remains inert text', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: {} }));
  await mockSignedIn(page, 'admin', 'platform');
  await page.route('**/api/super-admin/activity', (route) => route.fulfill({ json: {
    idleExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    absoluteExpiresAt: new Date(Date.now() + 8 * 3_600_000).toISOString()
  } }));
  let actualStatus = 'open';
  await page.route('**/api/super-admin/feedback?**', (route) => {
    const filter = new URL(route.request().url()).searchParams.get('status');
    const items = filter === actualStatus || filter === 'all' ? [{
      id: 31, category: 'bug', status: actualStatus, createdAt: '2026-12-14T01:00:00Z',
      message: 'Example literal characters: <strong>not markup</strong>', rating: null
    }] : [];
    return route.fulfill({ json: { items, total: items.length, offset: 0, limit: 20 } });
  });
  await page.route('**/api/super-admin/feedback/31', async (route) => {
    expect(route.request().method()).toBe('PATCH');
    expect(route.request().headers()['x-csrf-token']).toBe('test-fixture');
    actualStatus = route.request().postDataJSON().status;
    return route.fulfill({ json: { id: 31, status: actualStatus } });
  });
  await page.goto('/super-admin/dashboard?view=feedback');
  const inbox = page.getByRole('region', { name: 'Feedback inbox' });
  await expect(inbox.getByText('Example literal characters: <strong>not markup</strong>')).toBeVisible();
  await inbox.getByRole('button', { name: 'Resolve feedback #31' }).click();
  await expect(inbox.getByText('Feedback resolved.')).toBeVisible();
  await expect(inbox.getByText('No feedback in this view.')).toBeVisible();
  await inbox.getByLabel('Feedback status').selectOption('resolved');
  await inbox.getByRole('button', { name: 'Reopen feedback #31' }).click();
  await expect(inbox.getByText('Feedback reopened.')).toBeVisible();
});

test('college-scoped sessions never request the founder feedback inbox', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: {} }));
  await mockSignedIn(page, 'admin');
  const reads: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/super-admin/feedback') reads.push(request.method());
  });
  await page.goto('/super-admin/dashboard?view=feedback');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: 'Feedback inbox' })).toHaveCount(0);
  expect(reads).toEqual([]);
});
