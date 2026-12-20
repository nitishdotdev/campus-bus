import type { Role } from '@campusbus/shared';
import { expect, test, type Browser, type BrowserContext, type Page } from './support/test';
import { REBASE_FIX_TIMESTAMPS, isChromium } from './support/gps';
import { clientContextOptions } from './support/client';

// Live fleet scenarios that need more than one driver: several buses on the map at once (13), a
// trip's status changing on the administrator's Trips page (29), and a driver whose connection to the
// server drops, so the administrator sees the bus go stale and then recover (18).
const PASSWORD = 'demo-password-change-me';
// Placeholder demo coordinates (unverified) on the seeded route R-1, in order.
const START = { latitude: 28.6692, longitude: 77.4538, accuracy: 6 };

interface Session {
  context: BrowserContext;
  page: Page;
}

async function session(browser: Browser, geolocation = false): Promise<Session> {
  const context = await browser.newContext({ ...clientContextOptions(), 
    ...(geolocation ? { permissions: ['geolocation'], geolocation: START } : {}),
    viewport: { width: 1280, height: 860 }
  });
  // Firefox and WebKit need the fix-timestamp shim for emulated GPS (see support/gps.ts).
  if (geolocation && !isChromium(browser)) await context.addInitScript(REBASE_FIX_TIMESTAMPS);
  return { context, page: await context.newPage() };
}

async function signIn(page: Page, role: Role, email: string): Promise<void> {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

async function endTripIfRunning(page: Page): Promise<void> {
  const end = page.getByRole('button', { name: 'End Trip' }).first();
  if (await end.isVisible().catch(() => false)) {
    await end.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm end trip' }).click();
    await expect(page.getByRole('button', { name: /Start/ }).first()).toBeVisible({ timeout: 20_000 });
  }
}

/** The administrator's map marker for one bus, including its tracking state text. */
function busMarker(page: Page, code: string) {
  return page.locator('.leaflet-marker-icon', { has: page.locator('.bus-marker', { hasText: code }) });
}

async function markerStyle(page: Page, code: string): Promise<string | null> {
  const marker = busMarker(page, code);
  await expect(marker).toHaveCount(1, { timeout: 30_000 });
  return marker.getAttribute('style');
}

test.describe.configure({ mode: 'serial' });

test.describe('live fleet tracking', () => {
  test('scenario 13: two buses are tracked at once and each marker moves on its own', async ({ browser }) => {
    test.setTimeout(180_000);
    const d1 = await session(browser);
    const d2 = await session(browser);
    const admin = await session(browser);
    try {
      await signIn(d1.page, 'driver', 'driver1@campusbus.test');
      await endTripIfRunning(d1.page);
      await d1.page.getByRole('button', { name: /Start simulated trip/ }).click();
      await signIn(d2.page, 'driver', 'driver2@campusbus.test');
      await endTripIfRunning(d2.page);
      await d2.page.getByRole('button', { name: /Start simulated trip/ }).click();

      await signIn(admin.page, 'admin', 'admin@campusbus.test');
      await expect(busMarker(admin.page, 'CB-01')).toHaveCount(1, { timeout: 40_000 });
      await expect(busMarker(admin.page, 'CB-02')).toHaveCount(1, { timeout: 40_000 });
      const first01 = await markerStyle(admin.page, 'CB-01');
      const first02 = await markerStyle(admin.page, 'CB-02');
      expect(first01).not.toBe(first02);
      // Both buses keep moving, and each marker changes position on its own schedule.
      await expect.poll(() => markerStyle(admin.page, 'CB-01'), { timeout: 40_000 }).not.toBe(first01);
      await expect.poll(() => markerStyle(admin.page, 'CB-02'), { timeout: 40_000 }).not.toBe(first02);
      await expect(busMarker(admin.page, 'CB-01').locator('.fleet-state')).toHaveText(/LIVE/);
      await expect(busMarker(admin.page, 'CB-02').locator('.fleet-state')).toHaveText(/LIVE/);
    } finally {
      await endTripIfRunning(d1.page).catch(() => undefined);
      await endTripIfRunning(d2.page).catch(() => undefined);
      await d1.context.close();
      await d2.context.close();
      await admin.context.close();
    }
  });

  test('scenario 29: a trip shows as running on the Trips page and moves to recent trips when it ends', async ({ browser }) => {
    test.setTimeout(180_000);
    const driver = await session(browser);
    const admin = await session(browser);
    let ended = false;
    try {
      await signIn(driver.page, 'driver', 'driver2@campusbus.test');
      await endTripIfRunning(driver.page);
      await driver.page.getByRole('button', { name: /Start simulated trip/ }).click();
      await expect(driver.page.getByText(/SIMULATED GPS/)).toBeVisible();

      await signIn(admin.page, 'admin', 'admin@campusbus.test');
      await admin.page.goto('/admin/trips');
      const ongoing = admin.page.locator('table', { has: admin.page.locator('caption', { hasText: 'Ongoing trips' }) });
      const recent = admin.page.locator('table', { has: admin.page.locator('caption', { hasText: 'Recent trips' }) });
      await expect(ongoing.getByRole('row', { name: /CB-02/ })).toBeVisible({ timeout: 30_000 });
      await ongoing.getByRole('row', { name: /CB-02/ }).getByRole('button', { name: /Details/ }).click();
      await expect(admin.page.locator('#trip-detail-heading').locator('xpath=following::dl[1]')).toContainText('Still running');

      // Earlier runs leave CB-02 rows in Recent trips, so compare counts rather than one row.
      const recentBefore = await recent.getByRole('row', { name: /CB-02/ }).count();
      await endTripIfRunning(driver.page);
      ended = true;
      await expect(driver.page.getByText(/Trip ended/)).toBeVisible({ timeout: 20_000 });

      await admin.page.reload();
      await expect(ongoing.getByRole('row', { name: /CB-02/ })).toHaveCount(0, { timeout: 30_000 });
      await expect(async () => {
        expect(await recent.getByRole('row', { name: /CB-02/ }).count()).toBeGreaterThan(recentBefore);
      }).toPass({ timeout: 30_000 });
    } finally {
      // Only clean up when the body did not end the trip itself.
      if (!ended) await endTripIfRunning(driver.page).catch(() => undefined);
      await driver.context.close();
      await admin.context.close();
    }
  });

  test('scenario 18: a driver whose connection drops shows as stale on the administrator map, then recovers', async ({ browser }) => {
    test.setTimeout(240_000);
    const driver = await session(browser, true);
    const admin = await session(browser);
    try {
      await signIn(driver.page, 'driver', 'driver1@campusbus.test');
      await endTripIfRunning(driver.page);
      await signIn(admin.page, 'admin', 'admin@campusbus.test');
      // The browser fixes the emulated position timestamp at context creation.
      // Supply the same stationary fix at departure, after both login flows.
      await driver.context.setGeolocation(START);
      await driver.page.getByRole('button', { name: 'Start trip and share location' }).click();
      await expect(busMarker(admin.page, 'CB-01').locator('.fleet-state')).toHaveText(/LIVE/, { timeout: 40_000 });

      // The device keeps its GPS fix but cannot reach the server: every telemetry send fails.
      await driver.page.route(/\/api\/driver\/trips\/\d+\/telemetry/, (route) => route.abort());
      await expect(busMarker(admin.page, 'CB-01').locator('.fleet-state')).toHaveText(/STALE/, { timeout: 90_000 });

      // The connection returns and the next accepted fix brings the bus back to live.
      await driver.page.unroute(/\/api\/driver\/trips\/\d+\/telemetry/);
      // The driver gives up after its retry limit and sends again only for a new fix, as a moving device would produce.
      await driver.context.setGeolocation({ latitude: 28.6712, longitude: 77.4571, accuracy: 6 });
      await expect(busMarker(admin.page, 'CB-01').locator('.fleet-state')).toHaveText(/LIVE/, { timeout: 90_000 });
    } finally {
      await driver.page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined);
      await endTripIfRunning(driver.page).catch(() => undefined);
      await driver.context.close();
      await admin.context.close();
    }
  });
});
