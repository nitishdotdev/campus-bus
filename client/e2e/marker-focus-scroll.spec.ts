import { expect, test, type Browser, type Locator, type Page } from './support/test';
import { apiCall, newSession, signIn, type Session } from './support/trip';
import { clientContextOptions } from './support/client';

// Regression: a mouse press on a bus marker focuses the Leaflet map container, which is focusable. When the map
// extends below the bottom of the viewport, the browser scrolls the page to reveal the focused map. That scroll
// happens between mouse-down and mouse-up, so the marker moves away from the pointer and the release lands on the
// map. The map's click handler then clears the selection and no popup opens. WebKit showed this on main CI.
//
// The test puts the marker near the bottom of the viewport while the map extends below it, then presses and
// releases the mouse at the marker's position without any intervening scroll. It asserts the bus is selected and
// that the page did not scroll. The map-below-the-fold precondition is asserted, so the test cannot pass without
// exercising the defect.
const PASSWORD = 'demo-password-change-me';
const DRIVER_EMAIL = 'driver1@campusbus.test';
const MARKER_WAIT_MS = 30_000;
/** Where the marker's centre sits in the viewport before the press: near the bottom, with room under it. */
const MARKER_FROM_BOTTOM_PX = 150;

async function signInAsAdmin(page: Page): Promise<void> {
  await page.goto('/signin?role=admin');
  await page.getByLabel('Email').fill('admin@campusbus.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

/** The outer Leaflet icon for one bus, found by its visible code rather than by DOM position. */
function markerFor(page: Page, code: string): Locator {
  return page.locator('.fleet-marker-wrap').filter({ has: page.locator('.fleet-code', { hasText: new RegExp(`^${code}$`) }) });
}

/** Ends the driver's active trip, if any, through the same API call the driver screen makes. */
async function endActiveTripByApi(session: Session): Promise<void> {
  const r = await session.context.request.get('/api/driver/assignment');
  const body = (await r.json()) as { activeTrip: { id: number } | null };
  if (body.activeTrip) await apiCall(session.page, 'POST', `/api/driver/trips/${body.activeTrip.id}/end`);
}

/** Signs in as the bus's driver and starts a simulated trip, which gives the bus an accepted fix. */
async function startSimulatedTrip(browser: Browser): Promise<Session> {
  const session = await newSession(browser);
  try {
    await signIn(session.page, 'driver', DRIVER_EMAIL);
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

test('pressing a bus marker selects it without the page scrolling under the pointer', async ({ browser }) => {
  test.setTimeout(240_000);
  const driver = await startSimulatedTrip(browser);
  const context = await browser.newContext(clientContextOptions());
  const page = await context.newPage();
  try {
    // The failing layout was measured at 1280 x 860, where the map extends below the fold.
    await page.setViewportSize({ width: 1280, height: 860 });
    await signInAsAdmin(page);
    await page.goto('/admin');

    const bus = markerFor(page, 'CB-01');
    await expect(bus).toHaveCount(1, { timeout: MARKER_WAIT_MS });
    // Stop the simulated motion, so the marker holds still between the measurement and the press.
    await endActiveTripByApi(driver);
    const inner = bus.locator('.bus-marker');
    await expect(inner).toHaveCount(1);

    // The page stays at the position the admin page loads at, which is where the failing layout was measured.
    // Preconditions, so the test cannot pass without the defect's geometry: the page is unscrolled, the map extends
    // below the viewport so focusing it would require a scroll, and the marker is visible above the map's bottom edge.
    const innerHeight = await page.evaluate(() => window.innerHeight);
    const scrollBefore = await page.evaluate(() => window.scrollY);
    expect(scrollBefore).toBe(0);
    const mapBottom = await page.locator('.fleet-map').evaluate((el) => el.getBoundingClientRect().bottom);
    expect(mapBottom).toBeGreaterThan(innerHeight);
    const box = await inner.boundingBox();
    if (!box) throw new Error('The bus marker has no layout box.');
    expect(box.y + box.height).toBeLessThanOrEqual(innerHeight);
    expect(box.y + box.height / 2).toBeGreaterThan(innerHeight - MARKER_FROM_BOTTOM_PX * 2);

    // A plain press and release at the marker, with no scrolling action between them.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();

    await expect(inner).toHaveClass(/is-selected/, { timeout: 15_000 });
    await expect(page.locator('.fleet-popup .leaflet-popup-content')).toContainText('CB-01', { timeout: 15_000 });
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
  } finally {
    await context.close();
    await driver.context.close();
  }
});
