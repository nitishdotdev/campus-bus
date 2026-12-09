import { expect, test, type Browser, type Locator, type Page } from './support/test';
import { newSession, signIn, type Session } from './support/trip';
import { clientContextOptions } from './support/client';

// Regression: Leaflet's setIcon rebuilds a marker's children, so every selection or status change used to replace
// the .bus-marker element under the pointer. The fix restyles the existing element in place. This spec stamps that
// element and proves the same node survives selection changes, while its class and accessible title update.
//
// Prerequisites are established by this spec rather than inherited from other specs. The seed assigns CB-01 and
// CB-02 to drivers and sets route_id, but a bus only appears on the administrator map once it has an accepted fix.
// So each test starts a simulated trip for both buses, waits for both markers, and ends the trips in cleanup.
const PASSWORD = 'demo-password-change-me';
const PROBE = 'data-identity-probe';
const DRIVER_EMAIL = { 'CB-01': 'driver1@campusbus.test', 'CB-02': 'driver2@campusbus.test' } as const;
const MARKER_WAIT_MS = 40_000;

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

async function endTripIfRunning(page: Page): Promise<void> {
  const end = page.getByRole('button', { name: 'End Trip' }).first();
  if (await end.isVisible().catch(() => false)) {
    await end.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm end trip' }).click();
    await expect(page.getByRole('button', { name: /Start/ }).first()).toBeVisible({ timeout: 20_000 });
  }
}

/** Signs in as the bus's assigned driver and starts a simulated trip, which gives the bus an accepted fix. */
async function startSimulatedTrip(browser: Browser, code: keyof typeof DRIVER_EMAIL): Promise<Session> {
  const session = await newSession(browser);
  await signIn(session.page, 'driver', DRIVER_EMAIL[code]);
  await endTripIfRunning(session.page);
  await session.page.getByRole('button', { name: /Start simulated trip/ }).click();
  await expect(session.page.getByRole('button', { name: 'End Trip' }).first()).toBeVisible({ timeout: MARKER_WAIT_MS });
  return session;
}

test('the inner bus marker element keeps its identity across selection updates', async ({ browser }) => {
  test.setTimeout(180_000);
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

    const innerA = busA.locator('.bus-marker');
    const innerB = busB.locator('.bus-marker');
    await expect(innerA).toHaveCount(1);
    await expect(innerB).toHaveCount(1);

    // Stamp both elements. Any rebuild of the icon creates a new node without this attribute.
    await innerA.evaluate((el, attr) => el.setAttribute(attr, 'A'), PROBE);
    await innerB.evaluate((el, attr) => el.setAttribute(attr, 'B'), PROBE);

    // Select A. Its existing element gains is-selected and keeps the stamp.
    await innerA.click();
    await expect(innerA).toHaveClass(/is-selected/);
    await expect(innerA).toHaveAttribute(PROBE, 'A');
    await expect(busA.locator('.bus-marker')).toHaveCount(1);
    await expect(innerB).not.toHaveClass(/is-selected/);

    // Select B. A loses is-selected but is the same element; B gains is-selected and keeps its stamp.
    await innerB.click();
    await expect(innerB).toHaveClass(/is-selected/);
    await expect(innerB).toHaveAttribute(PROBE, 'B');
    await expect(innerA).not.toHaveClass(/is-selected/);
    await expect(innerA).toHaveAttribute(PROBE, 'A');

    // The accessible title on the outer icon is updated in place with the status text.
    await expect(busA).toHaveAttribute('title', /^Bus CB-01, /);
  } finally {
    // Cleanup runs even when an assertion fails, so later specs start from no running trips.
    for (const driver of drivers) {
      await endTripIfRunning(driver.page).catch(() => undefined);
      await driver.context.close();
    }
    await context.close();
  }
});
