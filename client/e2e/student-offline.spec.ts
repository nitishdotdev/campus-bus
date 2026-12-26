import type { WebSocketRoute } from '@playwright/test';
import { expect, test } from './support/test';
import { apiCall, busMarker, newSession, ROUTE_A, signIn } from './support/trip';

test('recent successful searches can be reused and cleared within the student session', async ({ page }) => {
  await signIn(page, 'student', 'student@campusbus.test');
  const buses = page.getByRole('link', { name: 'Available Buses', exact: true });
  await buses.click();
  const search = page.getByRole('search', { name: 'Filter buses' }).getByRole('searchbox');
  await search.fill('CB-01');
  await expect(page.getByRole('heading', { name: 'CB-01' })).toBeVisible();
  await search.press('Enter');
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await buses.click();
  const history = page.getByRole('group', { name: 'Recent searches' });
  await history.getByRole('button', { name: 'CB-01' }).click();
  await expect(search).toHaveValue('CB-01');
  await search.fill('');
  await history.getByRole('button', { name: 'Clear searches' }).click();
  await expect(history).toHaveCount(0);
});

test('a student can revisit cached stops and last known GPS offline, then reconcile a trip that ended', async ({ page, browser }) => {
  const driver = await newSession(browser);
  const connections: WebSocketRoute[] = [];
  await page.routeWebSocket(url => url.pathname === '/socket.io/', socket => { connections.push(socket); socket.connectToServer(); });
  let tripId: number | undefined;
  try {
    await signIn(driver.page, 'driver', 'driver1@campusbus.test');
    // Leave the driver dashboard so its development simulator cannot send a second fix.
    await driver.page.goto('/offline.html');
    const started = await apiCall(driver.page, 'POST', '/api/driver/trips', { source: 'simulated' });
    expect(started.status).toBe(201);
    tripId = (started.json as { trip: { id: number } }).trip.id;
    // Two synthetic fixes at the same stop span the E2E server's two-second dwell.
    const now = Date.now();
    for (const seq of [1, 2]) {
      const fix = await apiCall(driver.page, 'POST', `/api/driver/trips/${tripId}/telemetry`, {
        ...ROUTE_A[0], source: 'simulated', seq, accuracyM: 6, recordedAt: new Date(now - (2 - seq) * 3000).toISOString()
      });
      expect(fix).toMatchObject({ status: 200, json: { accepted: true } });
    }
    await signIn(page, 'student', 'student@campusbus.test');
    const marker = busMarker(page, 'CB-01');
    await expect(marker).toHaveAttribute('data-trip-id', String(tripId));
    await expect(page.locator('#live-panel .nb-conn')).toHaveText('Connected');
    const version = await marker.getAttribute('data-location-version');
    expect(version).toMatch(/^\d+$/);
    await page.getByRole('link', { name: 'Schedules', exact: true }).click();
    await expect(page.locator('.nb-schedule-card').first()).toBeVisible();
    await page.context().setOffline(true);
    for (const socket of connections) await socket.close();
    await expect(page.getByText(/^Cached timetable/)).toBeVisible();
    await expect(page.getByText(/^Next published departure/)).toHaveCount(0);
    await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
    await expect(marker).toHaveAttribute('data-location-version', version!);
    await expect(page.locator('#live-panel .nb-conn')).toContainText('Offline');
    await expect(page.locator('.nb-trip-route li').first()).toContainText('Last reached');
    await expect(page.locator('.nb-pickup-line')).toContainText('No reliable ETA');
    expect((await apiCall(driver.page, 'POST', `/api/driver/trips/${tripId}/end`, {})).status).toBe(200);
    tripId = undefined;
    await page.context().setOffline(false);
    await expect(page.locator('#live-panel .nb-conn')).toHaveText('Connected');
    await expect(marker).toHaveCount(0);
    await expect(page.getByText(/^Cached timetable/)).toHaveCount(0);
  } finally {
    if (tripId) await apiCall(driver.page, 'POST', `/api/driver/trips/${tripId}/end`, {}).catch(() => {});
    await driver.context.close();
  }
});
