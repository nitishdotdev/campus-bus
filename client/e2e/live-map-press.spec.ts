import { expect, test, type Browser, type Locator, type Page } from './support/test';
import { apiCall, newSession, signIn, type Session } from './support/trip';
import { clientContextOptions } from './support/client';

// Regression for the shared live map. The student and driver maps use the same Leaflet container and the same bus
// markers as the administrator map, so a press on a bus focused the map and the page could scroll under the pointer
// before the release. Each test measures the marker in the page's own layout, sets the viewport height so the marker
// sits near the bottom edge with the map extending below it, asserts those preconditions, then presses and releases.
// The page must not scroll during or after the press. The student test also requires the press to select the bus.
const DRIVER1 = 'driver1@campusbus.test';
const MARKER_WAIT_MS = 30_000;
const MARKER_FROM_BOTTOM_PX = 78;

function busMarker(page: Page, code: string): Locator {
  return page.locator('.bus-marker-wrap').filter({ has: page.locator('span', { hasText: new RegExp(`^${code}$`) }) });
}

async function endActiveTripByApi(session: Session): Promise<void> {
  const r = await session.context.request.get('/api/driver/assignment');
  const body = (await r.json()) as { activeTrip: { id: number } | null };
  if (body.activeTrip) await apiCall(session.page, 'POST', `/api/driver/trips/${body.activeTrip.id}/end`);
}

/**
 * Starts a simulated trip for driver1 so CB-01 has an accepted fix. The trip stays active: students and drivers only
 * see a bus position while its trip is active, so ending the trip would remove the marker under test.
 */
async function startSimulatedTrip(browser: Browser): Promise<Session> {
  const session = await newSession(browser);
  try {
    await signIn(session.page, 'driver', DRIVER1);
    await endActiveTripByApi(session);
    await session.page.goto('/driver');
    await session.page.getByRole('button', { name: /Start simulated trip/ }).click({ timeout: 15_000 });
    await expect(session.page.getByRole('button', { name: 'End Trip' }).first()).toBeVisible({ timeout: MARKER_WAIT_MS });
    return session;
  } catch (error) {
    await session.context.close();
    throw error;
  }
}

/**
 * Place the pointer over the near-edge bus only after Leaflet's viewport resize
 * has settled. The real mouse-down/up remains separate so we can measure scroll
 * while the button is held.
 */
async function moveToMarkerNearBottomEdge(page: Page, marker: Locator): Promise<number> {
  await expect(marker).toHaveCount(1, { timeout: MARKER_WAIT_MS });
  const measured = await marker.boundingBox();
  if (!measured) throw new Error('The bus marker has no layout box.');
  // Leave space for subpixel layout rounding while keeping the same edge and scroll assertions.
  const height = Math.floor(measured.y + measured.height / 2 + MARKER_FROM_BOTTOM_PX - 4);
  await page.setViewportSize({ width: 1280, height });

  const result: { ready?: { scrollY: number; y: number; viewportHeight: number; mapBottom: number } } = {};
  await expect.poll(async () => {
    const point = await marker.evaluate(async (el) => {
      const before = el.getBoundingClientRect();
      // Both the viewport and Leaflet's ResizeObserver can schedule layout work.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const after = el.getBoundingClientRect();
      if (before.x !== after.x || before.y !== after.y || before.width !== after.width || before.height !== after.height) return null;
      return { x: after.x + after.width / 2, y: after.y + after.height / 2 };
    });
    if (!point) return false;
    await page.mouse.move(point.x, point.y);
    result.ready = await marker.evaluate((el, p) => {
      const current = el.getBoundingClientRect();
      if (p.x !== current.x + current.width / 2 || p.y !== current.y + current.height / 2 ||
          !el.hasAttribute('data-bus-id') || document.elementFromPoint(p.x, p.y)?.closest('[data-bus-id]') !== el) return undefined;
      return { scrollY, y: p.y, viewportHeight: innerHeight, mapBottom: el.closest('.live-map')!.getBoundingClientRect().bottom };
    }, point);
    return result.ready !== undefined;
  }, { message: 'the real pointer must target the settled CB-01 marker' }).toBe(true);
  const { ready } = result;
  if (!ready) throw new Error('The bus marker is not the current pointer target.');
  expect(ready.scrollY).toBe(0);
  expect(ready.y).toBeLessThan(ready.viewportHeight);
  expect(ready.y).toBeGreaterThan(ready.viewportHeight - MARKER_FROM_BOTTOM_PX);
  expect(ready.mapBottom).toBeGreaterThan(ready.viewportHeight);
  return ready.scrollY;
}

test('student map: pressing a bus selects it and the page does not scroll under the pointer', async ({ browser }) => {
  test.setTimeout(240_000);
  const driver = await startSimulatedTrip(browser);
  const context = await browser.newContext(clientContextOptions());
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 860 });
    await signIn(page, 'student', 'student@campusbus.test');
    await page.waitForURL(/\/student$/);
    const marker = busMarker(page, 'CB-01');
    const scrollBefore = await moveToMarkerNearBottomEdge(page, marker);
    await page.mouse.down();
    const duringPress = await page.evaluate(() => window.scrollY);
    await page.mouse.up();
    const afterRelease = await page.evaluate(() => window.scrollY);
    const trail = JSON.stringify({ scrollBefore, duringPress, afterRelease });

    expect(duringPress, `scroll during press: ${trail}`).toBe(scrollBefore);
    expect(afterRelease, `scroll after release: ${trail}`).toBe(scrollBefore);
    await expect(marker.locator('.bus-marker'), trail).toHaveClass(/bus-selected/, { timeout: 15_000 });
    await page.getByRole('button', { name: 'Choose another bus', exact: true }).click();
    await expect(marker.locator('.bus-marker')).not.toHaveClass(/bus-selected/);
    await marker.evaluate(el => (el as HTMLElement).focus({ preventScroll: true }));
    await expect(marker).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(marker.locator('.bus-marker')).toHaveClass(/bus-selected/);
    await expect(marker).toBeFocused();
  } finally {
    await context.close();
    await endActiveTripByApi(driver);
    await driver.context.close();
  }
});

test('driver map: pressing a bus does not scroll the page under the pointer', async ({ browser }) => {
  test.setTimeout(240_000);
  const driver = await startSimulatedTrip(browser);
  try {
    await driver.page.setViewportSize({ width: 1280, height: 860 });
    await driver.page.goto('/driver');
    const marker = busMarker(driver.page, 'CB-01');
    const scrollBefore = await moveToMarkerNearBottomEdge(driver.page, marker);
    await driver.page.mouse.down();
    const duringPress = await driver.page.evaluate(() => window.scrollY);
    await driver.page.mouse.up();
    const afterRelease = await driver.page.evaluate(() => window.scrollY);
    const trail = JSON.stringify({ scrollBefore, duringPress, afterRelease });

    expect(duringPress, `scroll during press: ${trail}`).toBe(scrollBefore);
    expect(afterRelease, `scroll after release: ${trail}`).toBe(scrollBefore);
  } finally {
    await endActiveTripByApi(driver);
    await driver.context.close();
  }
});
