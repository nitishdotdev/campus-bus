import type { BusLive } from '@campusbus/shared';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './support/test';
import { apiCall, busMarker, newSession, signIn } from './support/trip';

const FIRST = { lat: 28.724, lng: 77.512 };
const SECOND = { lat: 28.72408, lng: 77.51218 };

const inViewport = async (marker: Locator, map: Locator) => {
  const [m, box] = await Promise.all([marker.boundingBox(), map.boundingBox()]);
  return Boolean(m && box && m.x + m.width / 2 >= box.x + 8 && m.x + m.width / 2 <= box.x + box.width - 8
    && m.y + m.height / 2 >= box.y + 8 && m.y + m.height / 2 <= box.y + box.height - 8);
};

async function readBus(page: Page, path: string, id: number): Promise<BusLive> {
  const response = await apiCall(page, 'GET', path);
  expect(response.status, path).toBe(200);
  const bus = (response.json as { buses: BusLive[] }).buses.find(bus => bus.busId === id);
  expect(bus, path).toBeDefined();
  return bus!;
}

test('a delayed off-route fix reaches all authorized roles and brings the same marker into view', async ({ browser }, info) => {
  const [student, driver, admin] = await Promise.all([newSession(browser), newSession(browser), newSession(browser)]);
  let tripId: number | undefined;
  try {
    await student.page.setViewportSize({ width: 390, height: 900 });
    await signIn(driver.page, 'driver', 'driver1@campusbus.test');
    await signIn(admin.page, 'admin', 'admin@campusbus.test');
    await signIn(student.page, 'student', 'student@campusbus.test');
    const a = ((await apiCall(driver.page, 'GET', '/api/driver/assignment')).json as {
      assignment: { id: number; routeId: number; busId: number; busCode: string };
    }).assignment;
    const path = '/api/routes/' + a.routeId + '/live';

    // Synthetic fixes only, through the real app API in isolated PostgreSQL/CI. Open each map
    // and establish its normal subscription before the first location is accepted.
    await student.page.goto('/student?route=' + a.routeId);
    const started = await apiCall(driver.page, 'POST', '/api/driver/trips', { source: 'simulated', assignmentId: a.id });
    expect(started.status).toBe(201);
    tripId = (started.json as { trip: { id: number } }).trip.id;
    await driver.page.goto('/driver/live-location');
    const maps = [student.page.locator('.nb-map-panel .live-map'), driver.page.locator('.nb-map-panel .live-map')];
    for (const map of maps) await expect(map.locator('.map-route-schematic')).toHaveCount(1);
    await student.page.getByRole('button', { name: 'Fit route', exact: true }).click();
    await expect(student.page.getByRole('status').filter({ hasText: /^Connected$/ })).toBeVisible();
    await expect(admin.page.getByRole('status').filter({ hasText: /Live link: Connected/ })).toBeVisible();

    const push = async (seq: number, point: typeof FIRST) => {
      const receipt = await apiCall(driver.page, 'POST', '/api/driver/trips/' + tripId + '/telemetry', {
        source: 'simulated', seq, ...point, accuracyM: 7, recordedAt: new Date().toISOString()
      });
      expect(receipt).toMatchObject({ status: 200, json: { accepted: true } });
    };
    await push(1, FIRST);
    const observed = await Promise.all([
      readBus(student.page, path, a.busId), readBus(driver.page, path, a.busId),
      readBus(admin.page, '/api/admin/fleet', a.busId)
    ]);
    // If the rendering assertion below fails on the old revision, the wire is already proven healthy.
    for (const bus of observed) {
      expect(bus).toMatchObject({ busId: a.busId, tripId, routeId: a.routeId, tripActive: true,
        position: FIRST, version: observed[0]!.version });
    }
    const markers = [busMarker(student.page, a.busCode), busMarker(driver.page, a.busCode)];
    for (const marker of markers) await expect(marker).toHaveCount(1);
    for (const [i, marker] of markers.entries()) {
      await expect.poll(() => inViewport(marker, maps[i]!), { message: ['Student','Driver'][i] + ' must show the first accepted off-route fix' }).toBe(true);
      await expect(marker).toHaveAttribute('data-bus-id', String(a.busId));
      await expect(marker).toHaveAttribute('data-trip-id', String(tripId));
      await expect(marker).toHaveAttribute('data-location-version', String(observed[0]!.version));
      await expect(marker.locator('svg')).toHaveCount(1);
    }
    if (process.env.CAMPUSBUS_CAPTURE === '1') {
      await info.attach('student-first-fix', { body: await maps[0]!.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
      await info.attach('driver-first-fix', { body: await maps[1]!.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    }

    // Fit Route frames stops only; an off-route position stays where GPS reported it.
    // Recenter moves to the same marker, and Follow tracks later accepted fixes.
    for (const [i, page] of [student.page, driver.page].entries()) {
      await page.getByRole('button', { name: 'Fit route', exact: true }).click();
      await expect.poll(() => inViewport(markers[i]!, maps[i]!)).toBe(false);
      await page.getByRole('button', { name: /Recenter on/ }).click();
      await expect.poll(() => inViewport(markers[i]!, maps[i]!)).toBe(true);
      await page.getByRole('button', { name: 'Follow bus', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Follow bus', exact: true })).toHaveAttribute('aria-pressed', 'true');
    }
    await driver.page.waitForTimeout(4500); // Comfortably within live freshness and plausible movement.
    await push(2, SECOND);
    const firstVersion = observed[0]!.version;
    const later = await readBus(student.page, path, a.busId);
    expect(later.version).toBeGreaterThan(firstVersion);
    expect(later.position).toMatchObject(SECOND);
    for (const [i, marker] of markers.entries()) {
      await expect(marker).toHaveCount(1);
      await expect(marker).toHaveAttribute('data-location-version', String(later.version));
      await expect.poll(() => inViewport(marker, maps[i]!)).toBe(true);
    }
    await driver.page.setViewportSize({ width: 390, height: 900 });
    await student.page.setViewportSize({ width: 1280, height: 900 });
    for (const [i, marker] of markers.entries()) await expect.poll(() => inViewport(marker, maps[i]!)).toBe(true);

    expect((await apiCall(driver.page, 'POST', '/api/driver/trips/' + tripId + '/end', {})).status).toBe(200);
    tripId = undefined;
    for (const marker of markers) await expect(marker).toHaveCount(0);
  } finally {
    if (tripId) await apiCall(driver.page, 'POST', '/api/driver/trips/' + tripId + '/end', {}).catch(() => {});
    await Promise.all([student, driver, admin].map(session => session.context.close()));
  }
});

test('an active assignment wins an automatic route choice without overriding an explicit route', async ({ browser }) => {
  const [student, intentional, driver] = await Promise.all([newSession(browser), newSession(browser), newSession(browser)]);
  let tripId: number | undefined;
  try {
    await signIn(student.page, 'student', 'student@campusbus.test');
    // Existing suites do not depend on a boarding preference on this disposable account.
    expect((await apiCall(student.page, 'DELETE', '/api/boarding-preference')).status).toBe(204);
    await signIn(intentional.page, 'student', 'student@campusbus.test');
    await signIn(driver.page, 'driver', 'driver2@campusbus.test');
    const a = ((await apiCall(driver.page, 'GET', '/api/driver/assignment')).json as {
      assignment: { id: number; routeId: number; busCode: string; routeName: string };
    }).assignment;
    const routeInput = student.page.getByRole('combobox', { name: 'Route', exact: true });
    await expect(routeInput).toBeVisible();
    await expect(student.page.getByRole('status').filter({ hasText: /^Connected$/ })).toBeVisible();
    const idle = await routeInput.inputValue();
    expect(idle).not.toBe(String(a.routeId));
    await intentional.page.goto('/student?route=' + idle);
    const deliberate = intentional.page.getByRole('combobox', { name: 'Route', exact: true });
    await expect(deliberate).toHaveValue(idle);

    const started = await apiCall(driver.page, 'POST', '/api/driver/trips', { source: 'simulated', assignmentId: a.id });
    expect(started.status).toBe(201);
    tripId = (started.json as { trip: { id: number } }).trip.id;
    await expect(routeInput).toHaveValue(String(a.routeId));
    // Inferred behavior does not pin a preference in the URL or overrule a deliberate choice.
    expect(new URL(student.page.url()).searchParams.has('route')).toBe(false);
    await expect(deliberate).toHaveValue(idle);
    await intentional.page.getByRole('button', { name: 'Track active route: ' + a.routeName, exact: true }).click();
    await expect(deliberate).toHaveValue(String(a.routeId));
    expect(new URL(intentional.page.url()).searchParams.get('route')).toBe(String(a.routeId));
  } finally {
    if (tripId) await apiCall(driver.page, 'POST', '/api/driver/trips/' + tripId + '/end', {}).catch(() => {});
    await Promise.all([student, intentional, driver].map(session => session.context.close()));
  }
});
