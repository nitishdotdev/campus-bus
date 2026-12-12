import { expect, test, type Browser, type Locator, type Page } from './support/test';
import { apiCall, newSession, signIn, type Session } from './support/trip';
import { clientContextOptions } from './support/client';

// Regression: Leaflet's setIcon rebuilds a marker's children, so every selection or status change used to replace
// the .bus-marker element under the pointer. The fix restyles the existing element in place. This spec stamps that
// element and proves the same node survives selection changes, while its class and accessible title update.
//
// Prerequisites are established by this spec rather than inherited from other specs. The seed assigns CB-01 and
// CB-02 to drivers and sets route_id, but a bus only appears on the administrator map once it has an accepted fix.
// So each test starts a simulated trip for both buses and waits for both markers.
//
// A simulated bus keeps moving while its trip runs, so the test ends both trips once the markers exist. Ending a trip
// keeps the last accepted position on the map, so the markers stay present and hold still. The two seeded routes are
// adjacent and a selection opens a popup that can cover the other marker, so the spec closes the popup, and selects the
// second bus from the fleet table (its keyboard route) instead of clicking a marker a popup may cover.
// Cleanup ends any trip the test started through the API, so a failure cannot leave a running trip for later specs.
const PASSWORD = 'demo-password-change-me';
const PROBE = 'data-identity-probe';
const DRIVER_EMAIL = { 'CB-01': 'driver1@campusbus.test', 'CB-02': 'driver2@campusbus.test' } as const;
const MARKER_WAIT_MS = 30_000;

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

/** Signs in as the bus's assigned driver and starts a simulated trip, which gives the bus an accepted fix. */
async function startSimulatedTrip(browser: Browser, code: keyof typeof DRIVER_EMAIL): Promise<Session> {
  const session = await newSession(browser);
  try {
    await signIn(session.page, 'driver', DRIVER_EMAIL[code]);
    // Clear any trip left by an earlier run, so this spec starts from no running trip.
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

/** Closes the bus popup a selection opens, so it cannot cover the next marker. */
async function closeBusPopup(page: Page): Promise<void> {
  const close = page.locator('.fleet-popup').getByRole('button', { name: 'Close popup' });
  if (await close.isVisible().catch(() => false)) await close.click({ timeout: 10_000 });
  await expect(page.locator('.leaflet-popup')).toHaveCount(0, { timeout: 10_000 });
}

test('the inner bus marker element keeps its identity across selection updates', async ({ browser }) => {
  test.setTimeout(240_000);
  const drivers: Session[] = [];
  const context = await browser.newContext(clientContextOptions());
  const page = await context.newPage();
  try {
    drivers.push(await startSimulatedTrip(browser, 'CB-01'));
    drivers.push(await startSimulatedTrip(browser, 'CB-02'));

    await signInAsAdmin(page);
    await page.goto('/admin');

    const busA = markerFor(page, 'CB-01');
    const busB = markerFor(page, 'CB-02');
    await expect(busA).toHaveCount(1, { timeout: MARKER_WAIT_MS });
    await expect(busB).toHaveCount(1, { timeout: MARKER_WAIT_MS });

    // Stop the simulated motion, so the markers hold still while the test clicks them. Both markers remain on the map.
    for (const driver of drivers) await endActiveTripByApi(driver);
    await expect(busA).toHaveCount(1);
    await expect(busB).toHaveCount(1);

    const innerA = busA.locator('.bus-marker');
    const innerB = busB.locator('.bus-marker');
    await expect(innerA).toHaveCount(1);
    await expect(innerB).toHaveCount(1);

    // Stamp both elements. Any rebuild of the icon creates a new node without this attribute.
    await innerA.evaluate((el, attr) => el.setAttribute(attr, 'A'), PROBE);
    await innerB.evaluate((el, attr) => el.setAttribute(attr, 'B'), PROBE);

    // Click A's position and choose A from the map picker if the marker area also contains B.
    await innerA.scrollIntoViewIfNeeded();
    const bounds = await innerA.boundingBox();
    if (!bounds) throw new Error('Bus CB-01 has no rendered marker bounds.');
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    const choiceA = page.locator('.map-bus-picker').getByRole('button', { name: 'CB-01', exact: true });
    await expect(choiceA.or(innerA.and(page.locator('.is-selected'))).first()).toBeVisible();
    if (await choiceA.isVisible()) await choiceA.click();
    await expect(innerA).toHaveClass(/is-selected/);
    await expect(innerA).toHaveAttribute(PROBE, 'A');
    await expect(busA.locator('.bus-marker')).toHaveCount(1);
    await expect(innerB).not.toHaveClass(/is-selected/);

    // Close A's popup, which can cover B. Selection clears but the element itself is kept.
    await closeBusPopup(page);
    await expect(innerA).not.toHaveClass(/is-selected/);
    await expect(innerA).toHaveAttribute(PROBE, 'A');
    await expect(busA.locator('.bus-marker')).toHaveCount(1);

    // Select B from the fleet table, which is the keyboard route. A map click here would depend on where the popup
    // and the map controls happen to sit, which differs between browsers.
    await page.getByRole('button', { name: 'Select bus CB-02' }).click({ timeout: 15_000 });
    await expect(innerB).toHaveClass(/is-selected/);
    await expect(innerB).toHaveAttribute(PROBE, 'B');
    await expect(innerA).not.toHaveClass(/is-selected/);
    await expect(innerA).toHaveAttribute(PROBE, 'A');

    // Select A again from the table. The element that has been on the map since the start is still the same one.
    await page.getByRole('button', { name: 'Select bus CB-01' }).click({ timeout: 15_000 });
    await expect(innerA).toHaveClass(/is-selected/);
    await expect(innerA).toHaveAttribute(PROBE, 'A');
    await expect(innerB).not.toHaveClass(/is-selected/);
    await expect(innerB).toHaveAttribute(PROBE, 'B');

    // The accessible title on the outer icon is updated in place with the status text.
    await expect(busA).toHaveAttribute('title', /^Bus CB-01, /);
  } finally {
    // Cleanup runs even when an assertion fails, so later specs start from no running trips.
    for (const driver of drivers) {
      await endActiveTripByApi(driver).catch(() => undefined);
      await driver.context.close();
    }
    await context.close();
  }
});
