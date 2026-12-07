import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page, type WebSocketRoute } from '@playwright/test';

// Lifecycle of the single live connection that the administrator area shares. The administrator signs
// in once for this file and every test reuses that session. Logout revokes it, so it runs last.
const PASSWORD = 'demo-password-change-me';
const STATE = path.resolve('test-results', 'live-connection-state.json');
const TICKET_PATH = '/api/auth/socket-ticket';
const NAV = ['Dashboard', 'Fleet (Buses)', 'Routes & Stops', 'Drivers', 'Trip Management', 'Announcements', 'Users', 'Reports & Analytics', 'Settings'];

interface Counters {
  tickets: number;
  rateLimited: number;
}

function watch(page: Page): Counters {
  const counters: Counters = { tickets: 0, rateLimited: 0 };
  page.on('request', (request) => {
    if (request.url().endsWith(TICKET_PATH)) counters.tickets += 1;
  });
  page.on('response', (response) => {
    if (response.status() === 429) counters.rateLimited += 1;
  });
  return counters;
}

async function openAdmin(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ storageState: STATE, viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  return { context, page };
}

test.beforeAll(async ({ browser }) => {
  await mkdir(path.dirname(STATE), { recursive: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/signin?role=admin');
  await page.getByLabel('Email').fill('admin@campusbus.test');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
  await context.storageState({ path: STATE });
  await context.close();
});

test.describe('persistent live connection', () => {
  test('one full load opens one connection and one ticket, even though development mounts twice', async ({ browser }) => {
    const { context, page } = await openAdmin(browser);
    const counters = watch(page);
    await page.goto('/admin');
    await expect(page.locator('.admin-live-pill.is-live')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(1500);
    expect(counters.tickets).toBe(1);
    await context.close();
  });

  test('returning to the dashboard connects while its previous ticket is pending', async ({ browser }) => {
    const { context, page } = await openAdmin(browser);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**' + TICKET_PATH, async (route) => {
      await pending;
      await route.continue();
    }, { times: 1 });
    try {
      const firstTicket = page.waitForRequest((request) => request.url().endsWith(TICKET_PATH));
      await page.goto('/admin');
      await firstTicket;
      await page.evaluate(() => {
        history.pushState({}, '', '/account/password');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await expect(page.locator('.admin-live-pill')).toHaveCount(0);
      await page.waitForTimeout(500); // Allow the old socket's release grace period to expire.
      await page.goBack();
      await expect(page.locator('.admin-live-pill.is-live')).toBeVisible();
    } finally {
      release();
      await context.close();
    }
  });

  test('keyboard navigation through every administrator destination requests no new tickets and no 429 responses', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await openAdmin(browser);
    await page.goto('/admin');
    await expect(page.locator('.admin-live-pill.is-live')).toBeVisible({ timeout: 20_000 });
    const counters = watch(page);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    for (const name of NAV) {
      await page.getByRole('link', { name, exact: true }).first().focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    }
    await page.waitForTimeout(500);
    expect(counters.tickets).toBe(0);
    expect(counters.rateLimited).toBe(0);
    expect(errors).toEqual([]);
    await context.close();
  });

  test('a dropped connection retries with backoff and recovers when the network returns', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await openAdmin(browser);
    // Keep a handle on each live socket so the test can drop it the way a server restart would.
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(/socket\.io/, (ws) => {
      sockets.push(ws);
      ws.connectToServer();
    });
    await page.goto('/admin');
    await expect(page.locator('.admin-live-pill.is-live')).toBeVisible({ timeout: 20_000 });
    const counters = watch(page);
    await context.setOffline(true);
    sockets[0].close();
    await expect(page.locator('.admin-live-pill.is-paused')).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(6_000);
    // Backoff starts at 0.8 s and doubles, so six offline seconds allow only a handful of attempts.
    expect(counters.tickets).toBeLessThanOrEqual(5);
    const whileOffline = counters.tickets;
    await context.setOffline(false);
    await expect(page.locator('.admin-live-pill.is-live')).toBeVisible({ timeout: 30_000 });
    expect(counters.tickets).toBeGreaterThan(whileOffline);
    await context.close();
  });

  // Last in the file: logging out revokes the shared session.
  test('logout releases the connection and no further tickets are requested', async ({ browser }) => {
    const { context, page } = await openAdmin(browser);
    await page.goto('/admin');
    await expect(page.locator('.admin-live-pill.is-live')).toBeVisible({ timeout: 20_000 });
    const counters = watch(page);
    await page.getByRole('button', { name: 'Logout' }).click();
    await expect(page).not.toHaveURL(/\/admin/, { timeout: 20_000 });
    await page.waitForTimeout(2_000);
    expect(counters.tickets).toBe(0);
    await context.close();
  });
});
