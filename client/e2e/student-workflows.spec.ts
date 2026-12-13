import { expect, test } from './support/test';
import { apiCall, newSession, ROUTE_A, signIn } from './support/trip';

test('a saved route stays in sync across student pages and reload', async ({ page }) => {
  await signIn(page, 'student', 'student@campusbus.test');
  await page.getByRole('link', { name: 'Available Buses', exact: true }).click();
  const bus = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'CB-01', exact: true }) });
  const toggle = bus.getByRole('button', { name: /save.*route/i });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('link', { name: 'Saved Routes', exact: true }).click();
  const route = page.getByRole('list', { name: 'Routes', exact: true }).getByRole('listitem');
  await expect(route).toHaveCount(1);
  // CB-01 is assigned to route A by the seed. Don't learn the expected result from the saved list.
  const name = 'Placeholder route A';
  await expect(route.getByRole('heading')).toHaveText(name);
  await page.getByRole('link', { name: 'Schedules', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Saved routes only' }).check();
  await expect(page.locator('.nb-schedule-card h2').first()).toHaveText(name);
  expect(new Set(await page.locator('.nb-schedule-card h2').allTextContents())).toEqual(new Set([name]));
  await page.getByRole('link', { name: 'Saved Routes', exact: true }).click();
  await page.reload();
  await expect(route.getByRole('heading')).toHaveText(name);
  await route.getByRole('link', { name: /view live map/i }).click();
  await page.getByRole('button', { name: 'Remove saved route' }).click();
  await expect(page.getByRole('button', { name: 'Save route', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('link', { name: 'Saved Routes', exact: true }).click();
  await expect(page.getByText(/no active saved routes/i)).toBeVisible();
  // A successful DELETE response alone updates local state, even if the database row survived.
  expect(await apiCall(page, 'GET', '/api/saved-routes')).toMatchObject({ status: 200, json: { routeIds: [] } });
  await page.reload();
  await expect(page.getByText(/no active saved routes/i)).toBeVisible();
});

test('two signed-in students exchange a message and see the trip close', async ({ browser }) => {
  const student = await newSession(browser);
  const peer = await newSession(browser);
  const driver = await newSession(browser);
  let tripId: number | undefined;
  try {
    await signIn(student.page, 'student', 'student@campusbus.test');
    await signIn(driver.page, 'driver', 'driver1@campusbus.test');
    const signup = await peer.page.request.post('http://127.0.0.1:5173/api/auth/signup', {
      headers: { origin: 'http://127.0.0.1:5173' },
      data: { fullName: 'Chat Test Student', email: 'chat-browser@campusbus.test', password: 'chat-browser-test-password' }
    });
    expect(signup.status()).toBe(201);
    await Promise.all([student.page.goto('/student/chat'), peer.page.goto('/student/chat')]);
    const started = await apiCall(driver.page, 'POST', '/api/driver/trips', {});
    expect(started.status).toBe(201);
    tripId = (started.json as { trip: { id: number } }).trip.id;
    let seq = 0;
    const sendFix = () => apiCall(driver.page, 'POST', `/api/driver/trips/${tripId}/telemetry`, {
      ...ROUTE_A[0], accuracyM: 5, seq: ++seq, recordedAt: new Date().toISOString()
    });
    const fix = await sendFix();
    expect(fix.status).toBe(200);
    const refreshFix = setInterval(() => { void sendFix().catch(() => undefined); }, 3000);
    try {
      await Promise.all([student, peer].map(async ({ page }) => {
        await page.getByRole('button', { name: 'Open chat for CB-01' }).click({ timeout: 25_000 });
        await expect(page.getByText('Live message updates')).toBeVisible();
      }));
      await student.page.getByRole('textbox', { name: 'Message' }).fill('Waiting by the main gate.');
      await student.page.getByRole('button', { name: 'Send message' }).click();
      await expect(peer.page.getByRole('list', { name: 'Messages' })).toContainText('Waiting by the main gate.');
    } finally {
      clearInterval(refreshFix);
    }
    expect((await apiCall(driver.page, 'POST', `/api/driver/trips/${tripId}/end`, {})).status).toBe(200);
    tripId = undefined;
    await expect(student.page.getByText(/history is read-only/i)).toBeVisible({ timeout: 25_000 });
    await expect(student.page.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
  } finally {
    if (tripId !== undefined) await apiCall(driver.page, 'POST', `/api/driver/trips/${tripId}/end`, {}).catch(() => undefined);
    await Promise.all([student, peer, driver].map(({ context }) => context.close()));
  }
});
