import type { Role } from '@campusbus/shared';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from './support/test';
import { accessibilityScan } from './support/accessibility';
import { DENY_GEOLOCATION, REBASE_FIX_TIMESTAMPS, isChromium } from './support/gps';
import { clientContextOptions } from './support/client';

/** End Trip opens a confirmation dialog; the first End Trip control is the dashboard's. */
async function confirmEndTrip(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'End Trip' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm end trip' }).click();
}

const PASSWORD = 'demo-password-change-me';
// Placeholder demo coordinates (unverified) on the seeded route R-1, in order.
const ROUTE_A = [
  { lat: 28.6692, lng: 77.4538 },
  { lat: 28.6712, lng: 77.4571 },
  { lat: 28.6735, lng: 77.4602 },
  { lat: 28.6758, lng: 77.4636 }
];

/** Playwright geolocation uses latitude/longitude; the fixtures use lat/lng. */
const geo = (p: { lat: number; lng: number }) => ({ latitude: p.lat, longitude: p.lng, accuracy: 6 });


/**
 * Inserts intermediate points so consecutive fixes are about stepM metres apart.
 * At one fix per 5.8 s that is roughly 15 m/s, under the server's 40 m/s plausibility ceiling.
 */
function densify(points: { lat: number; lng: number }[], stepM = 90): { lat: number; lng: number }[] {
  const out: { lat: number; lng: number }[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dy = (b.lat - a.lat) * 111_320;
    const dx = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / stepM));
    for (let k = 0; k < n; k++) out.push({ lat: a.lat + ((b.lat - a.lat) * k) / n, lng: a.lng + ((b.lng - a.lng) * k) / n });
  }
  out.push(points[points.length - 1]!);
  return out;
}

async function signIn(page: Page, role: Role, email: string): Promise<void> {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function newSession(browser: Browser, email: string, opts: { geo?: boolean; start?: { lat: number; lng: number } } = {}) {
  const context: BrowserContext = await browser.newContext({ ...clientContextOptions(), 
    ...(opts.geo
      ? { permissions: ['geolocation'], geolocation: geo(opts.start ?? ROUTE_A[0]!) }
      : {}),
    viewport: { width: 1280, height: 860 }
  } as Parameters<Browser['newContext']>[0]);
  const page = await context.newPage();
  if (opts.geo && !isChromium(browser)) await page.addInitScript(REBASE_FIX_TIMESTAMPS);
  return { context, page };
}

/** Reads the Leaflet translate3d offset of a bus marker, which changes as the bus moves. */
async function markerTransform(page: Page, code: string): Promise<string | null> {
  const marker: Locator = page.locator('.leaflet-marker-icon', { has: page.locator('.bus-marker', { hasText: code }) });
  await expect(marker).toHaveCount(1, { timeout: 20_000 });
  return marker.getAttribute('style');
}

async function busBadge(page: Page, code: string): Promise<string> {
  const row = page.locator('.bus-row', { hasText: code });
  return (await row.locator('.badge').textContent())?.trim() ?? '';
}

/**
 * Keeps the simulated bus inside a stop's 50 m radius for holdMs. Each step moves it between the stop
 * and a point about 8 m north (0.00007 degrees of latitude), so every reading is a new fix inside the radius.
 */
async function holdAtStop(driver: { context: BrowserContext; page: Page }, stop: { lat: number; lng: number }, holdMs: number): Promise<void> {
  const nudged = { lat: stop.lat + 0.00007, lng: stop.lng };
  let step = 0;
  for (let elapsed = 0; elapsed < holdMs; elapsed += 3_000) {
    await driver.context.setGeolocation(geo(step % 2 === 0 ? stop : nudged));
    await driver.page.waitForTimeout(3_000);
    step++;
  }
}

test.describe('CampusBus end to end', () => {
  test('driver starts a trip; student and admin see the bus move; stale, recovery and end-of-trip states', async ({ browser }) => {
    test.setTimeout(360_000);
    const driver = await newSession(browser, 'driver1@campusbus.test', { geo: true, start: ROUTE_A[0] });
    const student = await newSession(browser, 'student@campusbus.test');
    const admin = await newSession(browser, 'admin@campusbus.test');

    try {
      // Student opens the route before the trip starts: the bus is scheduled, not live.
      await signIn(student.page, 'student', 'student@campusbus.test');
      await student.page.waitForURL(/\/student$/);
      await student.page.goto('/student/buses');
      await student.page.getByRole('link', { name: /View route for Placeholder route A/ }).click({ timeout: 20_000 });
      await expect(student.page.getByRole('region', { name: /Live map/ })).toBeVisible();
      await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 20_000 }).toBe('Scheduled');

      // Driver signs in and starts a trip; GPS comes from the browser's watchPosition.
      await signIn(driver.page, 'driver', 'driver1@campusbus.test');
      await driver.page.getByRole('button', { name: 'Start trip and share location' }).click();
      await expect(driver.page.getByText(/Trip active since/)).toBeVisible();
      await expect(driver.page.getByText('Allowed')).toBeVisible({ timeout: 15_000 });

      // Admin fleet view.
      await signIn(admin.page, 'admin', 'admin@campusbus.test');
      await expect(admin.page.getByRole('heading', { name: 'Live Fleet Tracking' })).toBeVisible();

      // First accepted fix puts a marker on the student's map.
      const telemetryReplies: string[] = [];
      driver.page.on('response', async (response) => {
        if (!response.url().includes('/telemetry')) return;
        const body = await response.json().catch(() => null);
        telemetryReplies.push(`${response.status()} accepted=${body?.accepted ?? '-'} reason=${body?.reason ?? body?.error?.code ?? '-'}`);
      });
      await driver.context.setGeolocation(geo(ROUTE_A[0]!));
      try {
        await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 30_000 }).toBe('Live');
      } catch (error) {
        // Evidence for a bus that never goes live: what the driver's browser reported and what the server answered.
        // Coordinates and tokens are not recorded.
        const browserFix = await driver.page
          .evaluate(() => new Promise((resolve) => navigator.geolocation.getCurrentPosition(
            (p) => resolve({ timestamp: p.timestamp, now: Date.now(), accuracy: p.coords.accuracy }),
            (e) => resolve({ errorCode: e.code }),
            { enableHighAccuracy: true, timeout: 5_000 })))
          .catch((e: Error) => ({ evaluateError: e.message.slice(0, 120) }));
        const driverText = (await driver.page.locator('body').innerText().catch(() => '')).slice(0, 600);
        const report = { studentBadge: await busBadge(student.page, 'CB-01'), telemetryReplies, browserFix, driverText };
        throw new Error(`Bus did not go live. Diagnostics: ${JSON.stringify(report, null, 2)}\n${(error as Error).message}`);
      }
      const first = await markerTransform(student.page, 'CB-01');
      const initialAdminPosition = await markerTransform(admin.page, 'CB-01');

      // Drive along the route: each step is one telemetry interval (5 s) plus margin.
      const path = densify(ROUTE_A);
      for (const p of path.slice(1, 7)) {
        await driver.context.setGeolocation(geo(p));
        await driver.page.waitForTimeout(5_800);
      }
      await expect.poll(async () => (await markerTransform(student.page, 'CB-01')) !== first, { timeout: 20_000 }).toBeTruthy();
      const moved = await markerTransform(student.page, 'CB-01');
      expect(moved).not.toEqual(first);
      await expect.poll(() => markerTransform(admin.page, 'CB-01')).not.toBe(initialAdminPosition);
      await expect(student.page.locator('.bus-row', { hasText: 'CB-01' })).toContainText('Next stop');

      // Admin sees the same bus as live in the fleet table.
      await expect(admin.page.getByRole('table', { name: 'Buses with a reported position' }).getByRole('row', { name: /CB-01/ }).getByText('Live')).toBeVisible({ timeout: 20_000 });

      // Selecting the marker opens its popup with the trip, stop, ETA, accuracy and speed.
      await admin.page.locator('.leaflet-marker-icon', { has: admin.page.locator('.bus-marker', { hasText: 'CB-01' }) }).click();
      const popup = admin.page.locator('.fleet-popup .leaflet-popup-content');
      await expect(popup).toBeVisible();
      await expect(popup).toContainText('CB-01');
      await expect(popup).toContainText('Trip');
      await expect(popup).toContainText('Next stop');
      await expect(popup).toContainText('ETA');
      await expect(popup).toContainText('GPS accuracy');
      await expect(popup).toContainText('Speed');

      // Driver loses connectivity: first weak signal, then last known position.
      await driver.context.setOffline(true);
      await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 25_000, intervals: [500] }).toBe('Weak signal');
      await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 45_000, intervals: [500] }).toBe('Last known');
      await expect(student.page.locator('.bus-row', { hasText: 'CB-01' })).toContainText('last known position');

      // Reconnect: the driver recovers and updates resume without a page reload.
      await driver.context.setOffline(false);
      await driver.context.setGeolocation(geo(path[7]!));
      await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 45_000, intervals: [500] }).toBe('Live');

      // A student reload resynchronises from the snapshot.
      await student.page.reload();
      await expect(student.page.locator('.bus-row', { hasText: 'CB-01' })).toBeVisible();
      await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 20_000 }).toBe('Live');

      // Ending the trip removes live status everywhere.
      await confirmEndTrip(driver.page);
      await expect(driver.page.getByText(/Trip ended/)).toBeVisible();
      await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 15_000 }).toBe('Scheduled');
      await expect(admin.page.getByRole('table', { name: 'Buses with a reported position' }).getByRole('row', { name: /CB-01/ }).getByText('Scheduled')).toBeVisible({ timeout: 15_000 });
    } finally {
      await driver.context.close();
      await student.context.close();
      await admin.context.close();
    }
  });

  test('driver passes stops in order; student and admin see the next stop advance', async ({ browser }) => {
    test.setTimeout(300_000);
    const driver = await newSession(browser, 'driver1@campusbus.test', { geo: true, start: ROUTE_A[0] });
    const student = await newSession(browser, 'student@campusbus.test');
    const admin = await newSession(browser, 'admin@campusbus.test');

    try {
      await signIn(student.page, 'student', 'student@campusbus.test');
      await student.page.waitForURL(/\/student$/);
      await student.page.goto('/student/buses');
      await student.page.getByRole('link', { name: /View route for Placeholder route A/ }).click({ timeout: 20_000 });
      await expect(student.page.getByRole('region', { name: /Live map/ })).toBeVisible();

      await signIn(driver.page, 'driver', 'driver1@campusbus.test');
      await driver.page.getByRole('button', { name: 'Start trip and share location' }).click();
      await expect(driver.page.getByText(/Trip active since/)).toBeVisible();
      await expect(driver.page.getByText('Allowed')).toBeVisible({ timeout: 15_000 });

      await signIn(admin.page, 'admin', 'admin@campusbus.test');
      await expect(admin.page.getByRole('heading', { name: 'Live Fleet Tracking' })).toBeVisible();

      // The trip starts at Main Gate. Holding inside its radius for longer than the e2e dwell (2 s) confirms the stop.
      await driver.context.setGeolocation(geo(ROUTE_A[0]!));
      await expect.poll(() => busBadge(student.page, 'CB-01'), { timeout: 30_000 }).toBe('Live');
      await holdAtStop(driver, ROUTE_A[0]!, 14_000);
      await expect(student.page.locator('.bus-row', { hasText: 'CB-01' })).toContainText('Hostel Block (placeholder)', { timeout: 30_000 });

      // Drive to Hostel Block in steps the server accepts (no jump faster than the plausibility ceiling), then hold there.
      for (const p of densify(ROUTE_A.slice(0, 2)).slice(1)) {
        await driver.context.setGeolocation(geo(p));
        await driver.page.waitForTimeout(5_800);
      }
      await holdAtStop(driver, ROUTE_A[1]!, 14_000);
      const studentRow = student.page.locator('.bus-row', { hasText: 'CB-01' });
      await expect(studentRow).toContainText('Library (placeholder)', { timeout: 30_000 });
      await expect(studentRow).not.toContainText('Hostel Block (placeholder)');

      // The admin popup reports the same next stop.
      await admin.page.locator('.leaflet-marker-icon', { has: admin.page.locator('.bus-marker', { hasText: 'CB-01' }) }).click();
      const popup = admin.page.locator('.fleet-popup .leaflet-popup-content');
      await expect(popup).toBeVisible();
      await expect(popup).toContainText('Library (placeholder)', { timeout: 20_000 });

      await confirmEndTrip(driver.page);
      await expect(driver.page.getByText(/Trip ended/)).toBeVisible();
    } finally {
      await driver.context.close();
      await student.context.close();
      await admin.context.close();
    }
  });

  test('driver without location permission sees a clear blocked state', async ({ browser }) => {
    const driver = await newSession(browser, 'driver1@campusbus.test');
    try {
      if (!isChromium(browser)) await driver.page.addInitScript(DENY_GEOLOCATION);
      await signIn(driver.page, 'driver', 'driver1@campusbus.test');
      await driver.page.getByRole('button', { name: 'Start trip and share location' }).click();
      await expect(driver.page.getByText(/Location permission is blocked/)).toBeVisible({ timeout: 15_000 });
      await confirmEndTrip(driver.page);
    } finally {
      await driver.context.close();
    }
  });

  test('simulated GPS trip is available in development and labelled as simulated', async ({ browser }) => {
    const driver = await newSession(browser, 'driver2@campusbus.test');
    const admin = await newSession(browser, 'admin@campusbus.test');
    try {
      await signIn(driver.page, 'driver', 'driver2@campusbus.test');
      await driver.page.getByRole('button', { name: /Start simulated trip/ }).click();
      await expect(driver.page.getByText(/SIMULATED GPS/)).toBeVisible();
      await signIn(admin.page, 'admin', 'admin@campusbus.test');
      await expect(admin.page.getByRole('table', { name: 'Buses with a reported position' }).getByRole('row', { name: /CB-02/ }).getByText('Live')).toBeVisible({ timeout: 30_000 });
      await confirmEndTrip(driver.page);
      await expect(driver.page.getByText(/Trip ended/)).toBeVisible();
    } finally {
      await driver.context.close();
      await admin.context.close();
    }
  });
});

test.describe('student dashboard', () => {
  test('dashboard shows real summary values, navigates to the supported student pages', async ({ page }) => {
    await signIn(page, 'student', 'student@campusbus.test');
    await expect(page.getByRole('heading', { name: /Welcome, / })).toBeVisible();
    // Summary tiles render a number or a state word, never the reference's placeholder values.
    for (const label of ['Live Buses', 'Available Buses', 'Unread Updates']) {
      // The link name is the visible text: label, then the value or its state, then the hint.
      await expect(page.getByRole('link', { name: new RegExp(`^${label}\\s+(\\d+|Loading|Unavailable)\\s`) })).toBeVisible({ timeout: 20_000 });
    }
    await expect(page.getByRole('link', { name: /^Next Departure/ })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Primary' });
    for (const item of ['Dashboard', 'Available Buses', 'Saved Routes', 'Bus Chat', 'Schedules', 'Announcements', 'Settings']) {
      await expect(nav.getByRole('link', { name: new RegExp(item) })).toBeVisible();
    }
    await nav.getByRole('link', { name: 'Saved Routes' }).click();
    await expect(page.getByRole('heading', { name: 'Saved Routes' })).toBeVisible();
    await nav.getByRole('link', { name: 'Bus Chat' }).click();
    await expect(page.getByRole('heading', { name: 'Bus Chat' })).toBeVisible();

    await nav.getByRole('link', { name: 'Available Buses' }).click();
    await expect(page.getByRole('heading', { name: 'Available Buses' })).toBeVisible();
    await nav.getByRole('link', { name: 'Schedules' }).click();
    await expect(page.getByRole('heading', { name: 'Schedules' })).toBeVisible();
    await nav.getByRole('link', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  });
});

test.describe('access, accessibility and layout', () => {
  test('students cannot reach admin or driver pages', async ({ page }) => {
    await signIn(page, 'student', 'student@campusbus.test');
    await expect(page.getByRole('heading', { name: /Welcome, / })).toBeVisible();
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/student$/);
    await page.goto('/driver');
    await expect(page).toHaveURL(/\/student$/);
  });

  test('sign-in is fully keyboard operable with a visible focus ring', async ({ page }) => {
    await page.goto('/signin?role=student');
    await page.getByLabel('Email').focus();
    await page.keyboard.type('student@campusbus.test');
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Password')).toBeFocused();
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Show password' })).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByLabel('Password')).toHaveAttribute('type', 'text');
    await page.keyboard.press('Space');
    await expect(page.getByLabel('Password')).toHaveAttribute('type', 'password');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Forgot password?' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeFocused();
    const outline = await page.getByRole('button', { name: 'Sign in' }).evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline === 'none').toBeFalsy();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: /Welcome, / })).toBeVisible();
  });

  test('sign-in and student pages have no serious or critical WCAG 2.2 AA violations', async ({ page }) => {
    await page.goto('/signin?role=student');
    const signin = await accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    const blocking = signin.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blocking.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

    await signIn(page, 'student', 'student@campusbus.test');
    await page.waitForURL(/\/student$/);
    await page.goto('/student/buses');
    await page.getByRole('link', { name: /View route for Placeholder route A/ }).click({ timeout: 20_000 });
    await expect(page.getByRole('region', { name: /Live map/ })).toBeVisible();
    const route =await accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    const blockingRoute = route.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(blockingRoute.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });

  test('route page has no horizontal overflow on a 390 px phone', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    try {
      await signIn(page, 'student', 'student@campusbus.test');
      await page.waitForURL(/\/student$/);
      await page.goto('/student/buses');
      await page.getByRole('link', { name: /View route for Placeholder route A/ }).click({ timeout: 20_000 });
      await expect(page.getByRole('region', { name: /Live map/ })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    } finally {
      await context.close();
    }
  });
});
