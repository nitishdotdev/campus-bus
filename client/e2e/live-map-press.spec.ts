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
 * Sets the viewport height from the measured marker, so the marker's centre sits MARKER_FROM_BOTTOM_PX above the
 * bottom edge, then asserts the geometry that makes the defect possible. Returns the marker's box after resizing.
 */
async function placeMarkerNearBottomEdge(page: Page, marker: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  await expect(marker).toHaveCount(1, { timeout: MARKER_WAIT_MS });
  const measured = await marker.boundingBox();
  if (!measured) throw new Error('The bus marker has no layout box.');
  // Leave space for subpixel layout rounding while keeping the same edge and scroll assertions.
  const height = Math.floor(measured.y + measured.height / 2 + MARKER_FROM_BOTTOM_PX - 4);
  await page.setViewportSize({ width: 1280, height });
  const innerHeight = await page.evaluate(() => window.innerHeight);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const box = await marker.boundingBox();
  if (!box) throw new Error('The bus marker has no layout box after resizing.');
  const centreY = box.y + box.height / 2;
  expect(centreY).toBeLessThan(innerHeight);
  expect(centreY).toBeGreaterThan(innerHeight - MARKER_FROM_BOTTOM_PX);
  const mapBottom = await page.locator('.live-map').evaluate((el) => el.getBoundingClientRect().bottom);
  expect(mapBottom).toBeGreaterThan(innerHeight);
  return box;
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
    const box = await placeMarkerNearBottomEdge(page, marker);

    const scrollBefore = await page.evaluate(() => window.scrollY);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const duringPress = await page.evaluate(() => window.scrollY);
    await page.mouse.up();
    const afterRelease = await page.evaluate(() => window.scrollY);
    const trail = JSON.stringify({ scrollBefore, duringPress, afterRelease });

    expect(duringPress, `scroll during press: ${trail}`).toBe(scrollBefore);
    expect(afterRelease, `scroll after release: ${trail}`).toBe(scrollBefore);
    await expect(marker.locator('.bus-marker'), trail).toHaveClass(/bus-selected/, { timeout: 15_000 });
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
    const box = await placeMarkerNearBottomEdge(driver.page, marker);

    const scrollBefore = await driver.page.evaluate(() => window.scrollY);
    await driver.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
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
