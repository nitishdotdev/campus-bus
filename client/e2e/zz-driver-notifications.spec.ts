import { expect, test, type Browser, type BrowserContext, type Page, type WebSocketRoute } from './support/test';
import { clientContextOptions } from './support/client';

// Runs after the other specs (zz- prefix, one worker). It changes driver1's assignment and always restores it.

const password = 'demo-password-change-me';

async function signIn(page: Page, role: 'driver' | 'admin', email: string) {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

/** Calls the API from inside a signed-in page, so the session cookie, Origin and CSRF token are the page's own. */
async function apiCall(page: Page, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const me = await (await fetch('/api/auth/me', { credentials: 'same-origin' })).json();
      const res = await fetch(path, {
        method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrfToken },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    },
    { method, path, body }
  );
}

async function driverAssignment(page: Page) {
  const r = await apiCall(page, 'GET', '/api/driver/assignment');
  return r.json as { assignment: { id: number; busId: number; routeId: number; busCode: string; routeName: string } | null };
}

async function newContext(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(clientContextOptions());
  return { context, page: await context.newPage() };
}

test('driver notifications appear live, survive being offline, and can be marked read', async ({ browser }) => {
  const driver = await newContext(browser);
  const admin = await newContext(browser);
  let allowSocket = true;
  let driverSocket: WebSocketRoute | undefined;
  await driver.page.routeWebSocket(url => url.pathname === '/socket.io/', (ws) => {
    if (!allowSocket) { ws.close(); return; }
    driverSocket = ws;
    ws.connectToServer();
  });
  try {
    await signIn(driver.page, 'driver', 'driver1@campusbus.test');
    await expect(driver.page.getByRole('heading', { name: 'Assignment Notifications' })).toBeVisible();

    const me = await apiCall(driver.page, 'GET', '/api/auth/me');
    const driverId = (me.json as { user: { id: number } }).user.id;
    const before = await driverAssignment(driver.page);
    if (!before.assignment) throw new Error('Demo driver1 has no assignment to test with.');
    const { id: assignmentId, busId, routeId } = before.assignment;

    await signIn(admin.page, 'admin', 'admin@campusbus.test');
    const revoke = await apiCall(admin.page, 'PATCH', `/api/admin/assignments/${assignmentId}`, { active: false });
    expect(revoke.status, `revoke response: ${JSON.stringify(revoke.json)}`).toBe(200);
    try {
      // Live: the driver's own assignment and notification list update without a page reload.
      await expect(driver.page.getByRole('heading', { name: 'No bus assigned yet' })).toBeVisible({ timeout: 15_000 });
      const ended = driver.page.locator('.nb-notif-item', { hasText: 'Assignment ended' });
      await expect(ended).toBeVisible();
      await expect(ended).toHaveClass(/is-unread/);
      await expect(driver.page.getByRole('link', { name: /Assignment notifications, 1 unread/ })).toBeVisible();
      await expect(ended.getByRole('link', { name: 'View current assignment' })).toHaveCount(0);

      // Read state: one item, then all items.
      await ended.getByRole('button', { name: /Mark as read: Assignment ended/ }).click();
      await expect(ended).not.toHaveClass(/is-unread/);
      await expect(driver.page.getByRole('link', { name: /Assignment notifications, 0 unread/ })).toBeVisible();

      // Offline: the driver's browser misses the next change. The notification is stored on the server.
      allowSocket = false;
      await driver.context.setOffline(true);
      if (!driverSocket) throw new Error('Driver did not open the assignment socket.');
      driverSocket.close();
      const reassign = await apiCall(admin.page, 'POST', '/api/admin/assignments', { driverId, busId, routeId });
      expect(reassign.status).toBe(201);
      allowSocket = true;
      await driver.context.setOffline(false);

      // The open dashboard reconciles both the assignment and its notification without navigation/reload.
      await expect(driver.page.getByRole('link', { name: new RegExp(`My Bus.*${before.assignment.busCode}`) })).toBeVisible();
      const received = driver.page.locator('.nb-notif-item', { hasText: 'Assignment received' });
      await expect(received).toBeVisible({ timeout: 15_000 });
      await expect(received).toContainText(before.assignment.busCode);
      await expect(received.getByRole('link', { name: 'View current assignment' })).toHaveAttribute('href', '/driver/bus');

      // Mark all read: the unread count returns to zero and the button is disabled.
      const markAll = driver.page.getByRole('button', { name: 'Mark all as read' });
      await markAll.click();
      await expect(markAll).toBeDisabled();
      await expect(driver.page.getByRole('link', { name: /Assignment notifications, 0 unread/ })).toBeVisible();

      // Duplicate prevention: a repeated read is harmless and the list still has one received item.
      await expect(driver.page.locator('.nb-notif-item', { hasText: 'Assignment received' })).toHaveCount(1);

      // Reading is not acceptance. Only the driver's explicit receipt changes the open operator view.
      await admin.page.goto('/admin/trips');
      const activeRow = admin.page.getByRole('table', { name: 'Assignments', exact: true }).getByRole('row')
        .filter({ hasText: before.assignment.busCode }).filter({ has: admin.page.getByRole('cell', { name: 'Active', exact: true }) });
      await expect(activeRow).toContainText('Awaiting driver confirmation');
      await received.getByRole('link', { name: 'View current assignment' }).click();
      await driver.page.getByRole('button', { name: 'Accept assignment' }).click();
      await expect(driver.page.getByText('Assignment accepted', { exact: false })).toBeVisible();
      await expect(activeRow).toContainText('Accepted by driver');
      await driver.page.reload();
      await expect(driver.page.getByText('Assignment accepted', { exact: false })).toBeVisible();
    } finally {
      await driver.context.setOffline(false);
      // Restore driver1's assignment whatever happened above, so later specs see the seeded state.
      const current = await driverAssignment(driver.page);
      if (!current.assignment) {
        const restored = await apiCall(admin.page, 'POST', '/api/admin/assignments', { driverId, busId, routeId });
        expect(restored.status).toBe(201);
      }
    }
  } finally {
    await driver.context.close();
    await admin.context.close();
  }
});
