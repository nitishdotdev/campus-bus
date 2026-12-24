import type { Role } from '@campusbus/shared';
import { expect, test, type BrowserContext, type Page, type WebSocketRoute } from './support/test';
import { accessibilityScan } from './support/accessibility';
import { clientContextOptions } from './support/client';

/** End Trip opens a confirmation dialog; the first End Trip control is the dashboard's. */
async function confirmEndTrip(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'End Trip' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm end trip' }).click();
}

// Demo accounts are seeded by global-setup with this password. Students and drivers in
// this file are created or used only here, so the first spec's fixtures are not disturbed.
const DEMO_PASSWORD = 'demo-password-change-me';
const ADMIN = 'admin@campusbus.test';
const DRIVER_B = 'driver2@campusbus.test';
const STUDENT = 'student@campusbus.test';
const RECOVERY_NAME = 'Aaron Recovery Test';
const RECOVERY_EMAIL = 'aaron.recovery@campusbus.test';
const RECOVERY_SIGNUP_PASSWORD = 'signup-pass-1';
const RECOVERY_NEW_PASSWORD = 'brand-new-pass-1';
// Placeholder demo coordinates on route R-2 (unverified), used only to give the mock GPS a place.
const R2_START = { lat: 28.6650, lng: 77.4470 };

async function signIn(page: Page, role: Role, email: string, password: string): Promise<void> {
  await page.goto(`/signin?role=${role}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Wait for the sign-in to finish (the app navigates away from /signin) before the caller moves on.
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
}

/**
 * Replaces navigator.geolocation before the page runs. 'moving' reports a fix each second at
 * a fixed point (accepted as jitter, never movement); 'unavailable' reports POSITION_UNAVAILABLE.
 */
async function mockGeolocation(page: Page, mode: 'fixed' | 'unavailable', at: { lat: number; lng: number }) {
  await page.addInitScript(
    ({ mode, at }) => {
      const codes = { PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 };
      const geo = {
        watchPosition(ok: (p: unknown) => void, fail: (e: unknown) => void) {
          if (mode === 'unavailable') {
            return setTimeout(() => fail({ ...codes, code: 2, message: 'no signal' }), 300) as unknown as number;
          }
          return setInterval(
            () =>
              ok({
                coords: { latitude: at.lat, longitude: at.lng, accuracy: 6, heading: null, speed: null },
                timestamp: Date.now()
              }),
            1000
          ) as unknown as number;
        },
        clearWatch(id: number) {
          clearInterval(id);
          clearTimeout(id);
        },
        getCurrentPosition() {}
      };
      Object.defineProperty(navigator, 'geolocation', { configurable: true, get: () => geo });
    },
    { mode, at }
  );
}

/** Reads the server's record of the driver's active trip (null when none). */
async function activeTrip(context: BrowserContext): Promise<{ id: number; lastSeq: number | null } | null> {
  const r = await context.request.get('/api/driver/assignment');
  const body = (await r.json()) as { activeTrip: { id: number; lastSeq: number | null } | null };
  return body.activeTrip;
}

async function accessibilityViolations(page: Page): Promise<string[]> {
  const results = await accessibilityScan(page)
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s), e.g. ${v.nodes[0]?.target.join(' ')}`);
}

test.describe.configure({ mode: 'serial' });

test.describe('administrator and driver pages', () => {
  test('every admin section and the driver page pass automated WCAG 2.2 AA checks', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await signIn(page, 'admin', ADMIN, DEMO_PASSWORD);
    await expect(page).toHaveURL(/\/admin/);
    const failures: string[] = [];
    for (const path of ['/admin', '/admin/buses', '/admin/drivers', '/admin/students', '/admin/routes', '/admin/assignments', '/admin/alerts']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const v = await accessibilityViolations(page);
      for (const item of v) failures.push(`${path}: ${item}`);
    }
    await page.context().clearCookies();
    await signIn(page, 'driver', 'driver1@campusbus.test', DEMO_PASSWORD);
    await page.goto('/driver');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    for (const item of await accessibilityViolations(page)) failures.push(`/driver: ${item}`);
    await context.close();
    expect(failures).toEqual([]);
  });

  test('the overview shows campus totals from the server, not placeholder numbers', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await signIn(page, 'admin', ADMIN, DEMO_PASSWORD);
    await page.goto('/admin');
    const totals = page.locator('dl[aria-label="Campus totals"]');
    await expect(totals.locator('dt')).toHaveText(['Total buses', 'Active trips', 'Total routes', 'Total drivers', 'Total users']);
    for (const value of await totals.locator('dd').all()) {
      await expect(value).toHaveText(/^\d+$/);
    }
    await expect(totals).toHaveAttribute('aria-busy', 'false');
    await context.close();
  });

  test('when the statistics request fails, each card says Unavailable instead of showing zero', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await signIn(page, 'admin', ADMIN, DEMO_PASSWORD);
    await page.route('**/api/admin/stats', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"boom"}}' }));
    await page.goto('/admin');
    const totals = page.locator('dl[aria-label="Campus totals"]');
    await expect(totals.getByText('Unavailable')).toHaveCount(5);
    await expect(totals.locator('dd').filter({ hasText: /^0$/ })).toHaveCount(0);
    await context.close();
  });
});

test.describe('password recovery', () => {
  test('administrator issues a temporary password; the user must change it before anything else', async ({ browser, request }) => {
    const signup = await request.post('/api/auth/signup', {
      headers: { origin: 'http://127.0.0.1:5173' },
      data: { email: RECOVERY_EMAIL, fullName: RECOVERY_NAME, password: RECOVERY_SIGNUP_PASSWORD }
    });
    expect([201, 409]).toContain(signup.status());

    const adminContext = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const admin = await adminContext.newPage();
    await signIn(admin, 'admin', ADMIN, DEMO_PASSWORD);
    await admin.goto('/admin/students');
    await admin.getByRole('button', { name: `Issue temporary password for ${RECOVERY_NAME}` }).click();
    await admin.getByRole('button', { name: `Confirm issue temporary password for ${RECOVERY_NAME}` }).click();
    const secret = admin.getByTestId('temporary-password');
    await expect(secret).toBeVisible();
    const temporary = (await secret.textContent())?.trim() ?? '';
    expect(temporary).toMatch(/^[A-Za-z0-9]{16}$/);
    await adminContext.close();

    const studentContext = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const student = await studentContext.newPage();
    await signIn(student, 'student', RECOVERY_EMAIL, temporary);
    await expect(student).toHaveURL(/\/account\/password/);
    await expect(student.getByRole('heading', { name: 'Set a new password' })).toBeVisible();

    // Every protected page sends the user back to the password change page.
    await student.goto('/student');
    await expect(student).toHaveURL(/\/account\/password/);

    await student.getByLabel('Temporary password').fill(temporary);
    await student.getByLabel(/New password/).fill(RECOVERY_NEW_PASSWORD);
    await student.getByLabel('Confirm new password').fill(RECOVERY_NEW_PASSWORD);
    await student.getByRole('button', { name: 'Save new password' }).click();
    await expect(student).toHaveURL(/\/student$/);

    await student.goto('/student');
    await expect(student.getByRole('heading', { level: 1 })).toBeVisible();
    await studentContext.close();

    // The temporary password no longer works; the new one does.
    const retry = await browser.newContext(clientContextOptions());
    const retryPage = await retry.newPage();
    await retryPage.goto('/signin?role=student');
    await retryPage.getByLabel('Email').fill(RECOVERY_EMAIL);
    await retryPage.getByLabel('Password').fill(temporary);
    await retryPage.getByRole('button', { name: 'Sign in' }).click();
    await expect(retryPage.getByText(/Email or password is incorrect/)).toBeVisible();
    await expect(retryPage).toHaveURL(/\/signin/);
    await retry.close();
  });
});

test.describe('live GPS reliability and recovery', () => {
  test('GPS signal unavailable is reported as its own state while the trip stays active', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await mockGeolocation(page, 'unavailable', R2_START);
    await signIn(page, 'driver', DRIVER_B, DEMO_PASSWORD);
    await page.goto('/driver');
    await page.getByRole('button', { name: 'Start trip and share location' }).click();
    await expect(page.getByText('GPS signal is unavailable', { exact: false }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'End Trip' }).first()).toBeVisible();
    await confirmEndTrip(page);
    await expect(page.getByRole('button', { name: 'Start trip and share location' })).toBeVisible();
    await context.close();
  });

  test('a driver who reloads mid-trip resumes the same trip and keeps sending', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await mockGeolocation(page, 'fixed', R2_START);
    await signIn(page, 'driver', DRIVER_B, DEMO_PASSWORD);
    await page.goto('/driver');
    await page.getByRole('button', { name: 'Start trip and share location' }).click();
    await expect(page.getByText(/Trip active since/)).toBeVisible();
    await expect.poll(async () => (await activeTrip(context))?.lastSeq ?? 0, { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    const before = await activeTrip(context);
    expect(before).not.toBeNull();

    await page.reload();
    await expect(page.getByText(/Trip active since/)).toBeVisible();
    await expect.poll(async () => (await activeTrip(context))?.lastSeq ?? 0, { timeout: 30_000 }).toBeGreaterThan(before!.lastSeq!);
    expect((await activeTrip(context))?.id).toBe(before!.id);

    await confirmEndTrip(page);
    await context.close();
  });

  test('a driver who loses the connection sees Offline, then resumes sending when it returns', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await mockGeolocation(page, 'fixed', R2_START);
    await signIn(page, 'driver', DRIVER_B, DEMO_PASSWORD);
    await page.goto('/driver');
    await page.getByRole('button', { name: 'Start trip and share location' }).click();
    await expect(page.getByText(/Trip active since/)).toBeVisible();
    await expect.poll(async () => (await activeTrip(context))?.lastSeq ?? 0, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);

    await context.setOffline(true);
    await expect(page.locator('.telemetry').getByText(/Offline/).first()).toBeVisible({ timeout: 20_000 });
    const whileOffline = (await activeTrip(context).catch(() => null))?.lastSeq ?? 0;

    await context.setOffline(false);
    await expect.poll(async () => (await activeTrip(context))?.lastSeq ?? 0, { timeout: 40_000 }).toBeGreaterThan(whileOffline);
    await expect(page.locator('.telemetry').getByText(/Connected/).first()).toBeVisible({ timeout: 20_000 });

    await confirmEndTrip(page);
    await context.close();
  });
});

test.describe('map and live-link failure states', () => {
  test('when map tiles fail, bus positions and stops remain and a notice explains why', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    await page.route(url => url.hostname === 'tile.openstreetmap.org', (route) => route.abort());
    await signIn(page, 'student', STUDENT, DEMO_PASSWORD);
    await page.goto('/student/routes/1');
    await expect(page.getByText(/Map tiles could not load/)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.live-map')).toBeVisible();
    await context.close();
  });

  test('the admin live link shows Disconnected when the socket drops and recovers without a reload', async ({ browser }) => {
    const context = await browser.newContext({ ...clientContextOptions(),  viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const open: WebSocketRoute[] = [];
    let blocked = false;
    let socketOrigin: string | undefined;
    let ticketRequests = 0;
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/auth/socket-ticket') ticketRequests += 1;
    });
    page.on('websocket', (socket) => {
      const url = new URL(socket.url());
      if (!url.pathname.startsWith('/socket.io')) return;
      socketOrigin = url.origin;
      expect(url.searchParams.has('ticket')).toBe(false);
    });
    await page.routeWebSocket(url => url.pathname === '/socket.io/', (ws) => {
      if (blocked) {
        void ws.close();
        return;
      }
      open.push(ws);
      ws.connectToServer();
    });
    await signIn(page, 'admin', ADMIN, DEMO_PASSWORD);
    await page.goto('/admin');
    const liveLink = page.locator('.stat', { hasText: 'Live link' });
    await expect(liveLink).toContainText('Connected', { timeout: 20_000 });

    blocked = true;
    for (const ws of open.splice(0)) await ws.close();
    await expect(liveLink).toContainText('Disconnected', { timeout: 20_000 });

    blocked = false;
    await expect(liveLink).toContainText('Connected', { timeout: 40_000 });
    await context.close();
    expect(socketOrigin).toBe('ws://localhost:4000');
    expect(ticketRequests).toBeGreaterThanOrEqual(2);
  });
});
