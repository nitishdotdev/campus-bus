import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from './support/test';
import { accessibilityScan } from './support/accessibility';

const password = 'demo-password-change-me';
const screenshots = process.env.CAMPUSBUS_DRIVER_SCREENSHOTS;
const viewports: ReadonlyArray<readonly [number, number]> = [[320, 640], [360, 800], [390, 844], [430, 932], [768, 1024], [1024, 768],
  [1280, 720], [1366, 768], [1440, 900], [1536, 1024], [1920, 1080]];
const routes = [
  ['Dashboard', '/driver'], ['My Bus', '/driver/bus'],
  ['Live Location', '/driver/live-location'], ['Announcements', '/driver/announcements'],
  ['Trip History', '/driver/history'], ['Settings', '/driver/settings']
] as const;
const auditTags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function signIn(page: Page) {
  await page.goto('/signin?role=driver');
  await page.getByLabel('Email').fill('driver1@campusbus.test');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/driver$/);
  await expect(page.getByRole('link', { name: 'CampusBus driver home' }).locator('img.cb-logo')).toHaveAttribute('src', '/brand/campusbus-logo.svg');
}

async function audit(page: Page) {
  const violations = (await accessibilityScan(page).withTags(auditTags).analyze()).violations;
  expect(violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => [v.id, v.nodes.map((node) => node.target)])).toEqual([]);
}

const tileCache = new Map<string, Promise<Buffer>>();
async function useRealTiles(page: Page) {
  if (!screenshots) return;
  await page.route('https://tile.openstreetmap.org/**', async (route) => {
    const url = route.request().url();
    try {
      const tile = tileCache.get(url) ?? promisify(execFile)('curl', [
        '-fsSL', '--max-time', '8', '-A', 'CampusBus driver visual verification (github.com/nitishdotdev/campus-bus)', url
      ], { encoding: 'buffer' }).then(({ stdout }) => stdout);
      tileCache.set(url, tile);
      await route.fulfill({ contentType: 'image/png', body: await tile });
    } catch {
      await route.abort();
    }
  });
}

async function capture(page: Page, name: string, fullPage = false) {
  if (!screenshots) return;
  await mkdir(screenshots, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('.leaflet-tile-loaded').first().waitFor({ timeout: 4000 }).catch(() => undefined);
  await page.screenshot({ path: path.join(screenshots, name + '.jpg'), fullPage, type: 'jpeg', quality: 82 });
}

test('driver pages show working actions for assigned records and support keyboard and both themes', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signIn(page);
  await expect(page.getByText(/Welcome back, Demo/)).toBeVisible();
  await expect(page.getByRole('link', { name: /My Bus.*CB-01/ })).toBeVisible();
  await expect(page.getByText('NO ACTIVE TRIP', { exact: true })).toBeVisible();
  // The route is shown as text, not as a disabled select, and no placeholder pause or resume control is rendered.
  await expect(page.getByRole('region', { name: 'Live Trip & Location', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Pause Trip|Resume Trip/ })).toHaveCount(0);
  const timetable = await (await page.request.get('/api/driver/assignment')).json();
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short' }).format(new Date());
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(weekday) + 1;
  const count = timetable.route.schedules.filter((entry: { days: number[] }) => entry.days.includes(day)).length;
  await expect(page.locator('.nb-ops-facts > div', { hasText: "Today's Trips" }).locator('dd')).toHaveText(String(count));

  const actions = page.getByRole('region', { name: 'Trip Controls' });
  await expect(actions.getByRole('button', { name: /Send update/i })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'View location', exact: true })).toHaveAttribute('href', '/driver/live-location');
  const report = actions.getByRole('button', { name: 'Report issue', exact: true });
  await report.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Report Issue' });
  await expect(dialog).toContainText('Linked to CB-01');
  await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Send report', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(report).toBeFocused();

  const navigation = page.getByRole('navigation', { name: 'Primary' });
  for (const [label, url] of routes.slice(1)) {
    await navigation.getByRole('link', { name: new RegExp('^' + label) }).click();
    await expect(page).toHaveURL(new RegExp(url + '$'));
    await expect(page.getByRole('heading', { name: label, exact: true, level: 1 })).toBeVisible();
    await audit(page);
    if (label === 'My Bus') {
      await expect(page.getByText('CB-01', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('Registration', { exact: true }).locator('..')).toContainText('Not available');
      await expect(page.getByText('Vehicle type', { exact: true })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Route preview' })).toBeVisible();
      await page.getByRole('link', { name: 'View Assigned Trips' }).click();
      await expect(page).toHaveURL(/\/driver\/trips$/);
      await expect(page.getByRole('heading', { name: 'My Trips', exact: true, level: 1 })).toBeVisible();
      await expect(page.getByText('08:00 · 17:00').first()).toBeVisible();
      await audit(page);
    } else if (label === 'Live Location') {
      await expect(page.getByRole('heading', { name: 'Private live-location link' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Start trip and share location' })).toBeEnabled();
    } else if (label === 'Announcements') {
      await expect(page.getByRole('heading', { name: 'Demo announcement' })).toBeVisible();
      const mark = page.getByRole('button', { name: 'Mark as read', exact: true }).first();
      if (await mark.count()) await mark.click();
      await expect(page.getByRole('link', { name: /Announcements, \d+ unread/ })).toBeVisible();
    }
  }
  await expect(page.getByRole('heading', { name: 'Notification preferences' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open Live Location' })).toBeVisible();
  await page.getByRole('radio', { name: 'Dark', exact: true }).check();
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Dark', exact: true })).toBeChecked();
  await audit(page);
  await navigation.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await audit(page);
  await page.getByRole('link', { name: 'View location', exact: true }).click();
  await expect(page).toHaveURL(/\/driver\/live-location$/);
  await navigation.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out on this device' }).click();
  await expect.poll(async () => (await page.request.get('/api/auth/me')).status()).toBe(401);
  await page.goto('/driver/history');
  await expect(page).toHaveURL(/\/signin\?role=driver$/);
  expect(errors).toEqual([]);
});

test('driver dashboard distinguishes loading, error and no-assignment states', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/driver/assignment', async (route) => {
    await gate;
    await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE', message: 'Assignment temporarily unavailable' } } });
  });
  await signIn(page);
  await expect(page.getByText('Loading your assignment…')).toBeVisible();
  release();
  await expect(page.getByRole('alert').filter({ hasText: 'Assignment temporarily unavailable' })).toBeVisible();
  await page.unroute('**/api/driver/assignment');
  await page.route('**/api/driver/assignment', (route) => route.fulfill({ json: {
    assignment: null, route: null, bus: null, activeTrip: null, telemetryIntervalMs: 5000
  } }));
  await page.reload();
  await expect(page.getByText('You have no bus assigned, so there is no trip to run.', { exact: false })).toBeVisible();
  // With no assignment there are no trip controls at all: no disabled placeholder Start button.
  await expect(page.getByRole('button', { name: 'Start trip and share location' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Live Trip & Location', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Report issue' })).toHaveCount(0);
});

test('eleven driver viewports keep the mobile controls above the map', async ({ page }) => {
  await useRealTiles(page);
  await signIn(page);
  await expect(page.getByRole('region', { name: 'Trip Controls' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Live Trip & Location', exact: true })).toBeVisible();
  for (const [width, height] of viewports) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (width < 768) {
      const controls = await page.getByRole('region', { name: 'Trip Controls' }).boundingBox();
      const map = await page.getByRole('region', { name: 'Live Trip & Location', exact: true }).boundingBox();
      expect(controls!.y + controls!.height).toBeLessThanOrEqual(map!.y);
    }
    await capture(page, `driver-light-${width}x${height}`);
  }
  if (screenshots) {
    await page.setViewportSize({ width: 1536, height: 1024 });
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Settings', exact: true }).click();
    await page.getByRole('radio', { name: 'Dark', exact: true }).check();
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Dashboard', exact: true }).click();
    await capture(page, 'driver-dark-1536x1024');
    await page.setViewportSize({ width: 390, height: 844 });
    await capture(page, 'driver-dark-390x844-full', true);
  }
});

type GpsHarness = { watches: number; clears: number; emit: (age: number, lat: number, accuracy: number) => void };
async function position(page: Page, age: number, lat = 28.6692, accuracy = 5) {
  await page.evaluate(({ age, lat, accuracy }) => {
    (window as unknown as { driverGps: GpsHarness }).driverGps.emit(age, lat, accuracy);
  }, { age, lat, accuracy });
}
async function counts(page: Page) {
  return page.evaluate(() => {
    const { watches, clears } = (window as unknown as { driverGps: GpsHarness }).driverGps;
    return { watches, clears };
  });
}

test('active navigation keeps one watcher, rejects stale fixes and serializes GPS sends', async ({ page }) => {
  await useRealTiles(page);
  await page.addInitScript(() => {
    const watchers = new Map<number, PositionCallback>();
    const harness: GpsHarness = {
      watches: 0, clears: 0,
      emit(age, lat, accuracy) {
        for (const callback of watchers.values()) callback({
          timestamp: Date.now() - age,
          coords: { latitude: lat, longitude: 77.4538, accuracy, altitude: null, altitudeAccuracy: null, heading: null, speed: 6 }
        } as GeolocationPosition);
      }
    };
    Object.defineProperty(window, 'driverGps', { value: harness });
    Object.defineProperty(navigator, 'geolocation', { value: {
      watchPosition(callback: PositionCallback) {
        const id = ++harness.watches;
        watchers.set(id, callback);
        return id;
      },
      clearWatch(id: number) {
        if (watchers.delete(id)) harness.clears++;
      }
    } });
  });
  let posts = 0;
  let unblock!: () => void;
  const gate = new Promise<void>((resolve) => { unblock = resolve; });
  await page.route('**/api/driver/trips/*/telemetry', async (route) => {
    if (++posts === 1) await gate;
    await route.continue();
  });
  try {
    await signIn(page);
    await page.getByRole('button', { name: 'Start trip and share location' }).click();
    await expect.poll(() => counts(page)).toEqual({ watches: 1, clears: 0 });
    await position(page, 45_000, 28.6692, 95);
    await page.getByText('GPS details', { exact: true }).click();
    await expect(page.getByText(/weak|stale/i).filter({ hasText: /95/ }).first()).toBeVisible();
    await page.waitForTimeout(5200);
    expect(posts).toBe(0);
    const eta = page.locator('.nb-ops-facts > div').filter({ has: page.locator('dt', { hasText: 'ETA' }) });
    await expect(eta.locator('dd')).toHaveText('Unavailable');
    const nav = page.getByRole('navigation', { name: 'Primary' });
    await nav.getByRole('link', { name: 'My Bus' }).click();
    await page.getByRole('link', { name: 'View Assigned Trips' }).click();
    await expect(page.getByRole('region', { name: 'Active trip' })).toContainText('CB-01');
    await nav.getByRole('link', { name: 'Live Location' }).click();
    await position(page, 0);
    await expect.poll(() => posts).toBe(1);
    await page.waitForTimeout(5200);
    expect(posts).toBe(1);
    unblock();
    const marker = page.locator('.leaflet-marker-icon').filter({ hasText: 'CB-01' });
    await expect(marker).toBeVisible();
    const previous = await marker.getAttribute('style');
    await position(page, 0, 28.6697);
    await expect.poll(() => marker.getAttribute('style')).not.toBe(previous);
    await expect.poll(() => counts(page)).toEqual({ watches: 1, clears: 0 });
    await nav.getByRole('link', { name: 'Dashboard', exact: true }).click();
    if (screenshots) {
      await page.setViewportSize({ width: 1536, height: 1024 });
      await capture(page, 'driver-light-active-1536x1024');
    }

    await page.getByRole('button', { name: 'Report Issue' }).click();
    const status = page.getByRole('dialog', { name: 'Report Issue' });
    for (const name of ['Arrived at stop', 'Continuing route', 'Temporary interruption']) {
      await expect(status.getByRole('button', { name })).toHaveCount(0);
    }
    const delay = page.waitForResponse((response) => response.url().endsWith('/api/driver/incidents'));
    await status.getByRole('radio', { name: 'Significant delay' }).check();
    await status.getByRole('button', { name: 'Send report' }).click();
    const delayResponse = await delay;
    expect(delayResponse.status()).toBe(201);
    expect(delayResponse.request().postDataJSON().type).toBe('DELAY');
    await status.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Report Issue' }).click();
    const issue = page.getByRole('dialog', { name: 'Report Issue' });
    await issue.getByRole('radio', { name: 'Breakdown' }).check();
    await issue.getByLabel('Short description', { exact: false }).fill('Isolated driver release test');
    await issue.getByRole('button', { name: 'Send report' }).click();
    await expect(issue.getByRole('status')).toContainText('Report sent to the transport office');
    await issue.getByRole('button', { name: 'Close', exact: true }).click();

    const controls = page.getByRole('region', { name: 'Trip Controls' });
    await controls.getByRole('button', { name: 'End Trip' }).click();
    const end = page.getByRole('dialog', { name: 'End this trip?' });
    await end.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => counts(page)).toEqual({ watches: 1, clears: 0 });
    await controls.getByRole('button', { name: 'End Trip' }).click();
    await page.route('**/api/driver/trips/*/end', async (route) => {
      await route.fulfill({ status: 503, json: { error: { code: 'TEMPORARY', message: 'Try again' } } });
    }, { times: 1 });
    await end.getByRole('button', { name: 'Confirm end trip' }).click();
    await expect(end.getByRole('alert')).toContainText('Location sharing stays active');
    await expect.poll(() => counts(page)).toEqual({ watches: 1, clears: 0 });
    await end.getByRole('button', { name: 'Confirm end trip' }).click();
    await expect(page.getByText(/Trip ended/)).toBeVisible();
    await expect.poll(() => counts(page)).toEqual({ watches: 1, clears: 1 });
    await nav.getByRole('link', { name: 'Trip History' }).click();
    await page.getByRole('radio', { name: 'Completed' }).check();
    await expect(page.getByRole('list', { name: 'Trips' }).getByText('CB-01').first()).toBeVisible();
  } finally {
    unblock();
  }
});

test('Driver phone header keeps parking-safe trip controls within reach', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const controls = page.getByRole('region', { name: 'Trip Controls', exact: true });
  const start = controls.getByRole('button', { name: 'Start trip and share location' });
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(start).toBeVisible();
  await expect(controls).toContainText('Start while parked and wait for a server receipt.');
  await page.evaluate(() => document.fonts.ready);
  await capture(page, 'driver-compact-before-start');
  const idle = await start.boundingBox();
  await start.click();
  const end = controls.getByRole('button', { name: 'End Trip', exact: true });
  await expect(end).toBeVisible();
  await expect(page.locator('.nb-ops-facts dt')).toHaveText(['Next stop', 'ETA']);
  await expect(controls).toContainText('Device GPS');
  await expect(controls).toContainText('Server');
  await expect(controls).toContainText('Locking your screen or switching tabs may pause GPS.');
  await page.evaluate(() => window.scrollTo(0, 0));
  await capture(page, 'driver-compact-active');
  const delivery = await controls.locator('.nb-duty-signals').boundingBox();
  const active = await end.boundingBox();
  if (screenshots) console.info('driver-390', { start: idle?.y, signals: delivery?.y, end: active?.y });

  await end.click();
  const dialog = page.getByRole('dialog', { name: 'End this trip?' });
  await dialog.getByRole('button', { name: 'Confirm end trip' }).click();
  await expect(page.getByText(/Trip ended/)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));

  expect(idle!.height).toBeGreaterThanOrEqual(44);
  expect(idle!.y + idle!.height).toBeLessThanOrEqual(844);
  expect(delivery!.y + delivery!.height).toBeLessThanOrEqual(844);
  expect(active!.y + active!.height).toBeLessThanOrEqual(844);
  await expect(page.getByRole('banner').getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
  await expect(nav).toBeHidden();
  await menu.focus();
  await page.keyboard.press('Enter');
  await expect(nav).toBeVisible();
  await nav.getByRole('link', { name: 'My Bus', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(nav).toBeHidden();
  await expect(menu).toBeFocused();
  await audit(page);
});
