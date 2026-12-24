import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { expect, test, type Browser, type BrowserContext, type Page, type WebSocketRoute } from './support/test';
import { clientContextOptions } from './support/client';

// Lifecycle of the single live connection that the administrator area shares. The administrator signs
// in once for this file and every test reuses that session. Logout revokes it, so it runs last.
// Use a dedicated admin so earlier specs cannot spend this suite's per-user ticket budget.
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
  const context = await browser.newContext({ ...clientContextOptions(),  storageState: STATE, viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  return { context, page };
}

// Records what the sign-in exchange did, so a CI failure says why instead of only that it timed out.
// Only status, sanitized error codes, rate-limit headers and whether a cookie was set are recorded:
// never the password, cookie values, CSRF tokens or response bodies on success.
interface AuthExchange {
  method: string;
  path: string;
  status: number;
  errorCode?: string;
  retryAfter?: string;
  ratelimit?: string;
  setCookie: boolean;
}

interface AuthTrace {
  exchanges: AuthExchange[];
  consoleErrors: string[];
  failedRequests: string[];
  pending(): string[];
}

function traceAuth(page: Page): AuthTrace {
  const startedAt = new Map<import('@playwright/test').Request, number>();
  const trace: AuthTrace = {
    exchanges: [],
    consoleErrors: [],
    failedRequests: [],
    pending: () => [...startedAt].map(([request, began]) => `${request.method()} ${new URL(request.url()).pathname} pending ${Date.now() - began}ms`)
  };
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/auth/')) startedAt.set(request, Date.now());
  });
  const settle = (request: import('@playwright/test').Request) => startedAt.delete(request);
  page.on('requestfinished', settle);
  page.on('requestfailed', settle);
  page.on('response', async (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/auth/')) return;
    const headers = await response.allHeaders().catch(() => ({} as Record<string, string>));
    const entry: AuthExchange = {
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
      retryAfter: headers['retry-after'],
      ratelimit: headers['ratelimit-policy'] ? `${headers['ratelimit']} ${headers['ratelimit-policy']}` : headers['ratelimit'],
      setCookie: Boolean(headers['set-cookie'])
    };
    if (response.status() >= 400) {
      const body = await response.json().catch(() => null);
      entry.errorCode = typeof body?.error?.code === 'string' ? body.error.code : undefined;
    }
    trace.exchanges.push(entry);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') trace.consoleErrors.push(message.text().slice(0, 300));
  });
  page.on('requestfailed', (request) => {
    trace.failedRequests.push(`${request.method()} ${new URL(request.url()).pathname} ${request.failure()?.errorText ?? ''}`.trim());
  });
  return trace;
}

async function createLiveConnectionAdmin(workerIndex: number): Promise<string> {
  const connectionString = process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e';
  const url = new URL(connectionString);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('Live connection fixtures require an isolated local E2E database.');
  }
  const email = `live-connection-admin-${workerIndex}@campusbus.test`;
  const db = new pg.Client({ connectionString });
  await db.connect();
  try {
    const result = await db.query(
      `INSERT INTO public.users (email, full_name, role, password_hash, college_id)
       SELECT $1, 'Live Connection Test Administrator', role, password_hash, college_id
       FROM public.users WHERE email = $2 AND role = 'admin'`,
      [email, 'admin@campusbus.test']
    );
    if (result.rowCount !== 1) throw new Error('The E2E seed administrator was not found.');
    return email;
  } finally {
    await db.end();
  }
}

test.beforeAll(async ({ browser }, testInfo) => {
  await mkdir(path.dirname(STATE), { recursive: true });
  const email = await createLiveConnectionAdmin(testInfo.workerIndex);
  const context = await browser.newContext(clientContextOptions());
  const page = await context.newPage();
  const trace = traceAuth(page);
  await page.goto('/signin?role=admin');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  try {
    await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 20_000 });
  } catch (error) {
    const alerts = await page.locator('[role="alert"]').allTextContents().catch(() => []);
    const report = {
      url: page.url(),
      alerts,
      authExchanges: trace.exchanges,
      // Auth requests that never completed: a stalled login shows here even though it produces no response.
      pendingAuthRequests: trace.pending(),
      consoleErrors: trace.consoleErrors,
      failedRequests: trace.failedRequests
    };
    throw new Error(`Administrator sign-in did not leave /signin. Diagnostics: ${JSON.stringify(report, null, 2)}\n${(error as Error).message}`);
  }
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

  test('a transport connection waits for its fleet snapshot and polls after a lost acknowledgement', async ({ browser }) => {
    const { context, page } = await openAdmin(browser);
    const counters = watch(page);
    const subscribeIds = new Set<string>();
    let heldRetry: (() => void) | undefined;
    let dropped = false;
    const fallbackReads = new WeakSet<import('@playwright/test').Request>();
    let fallbackCompleted = false;
    page.on('request', (request) => {
      if (dropped && new URL(request.url()).pathname === '/api/admin/fleet') fallbackReads.add(request);
    });
    page.on('response', (response) => {
      if (fallbackReads.has(response.request()) && response.ok()) fallbackCompleted = true;
    });
    await page.routeWebSocket(url => url.pathname === '/socket.io/', (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const subscribeId = typeof message === 'string' ? /^42(\d+)\["fleet:subscribe"/.exec(message)?.[1] : undefined;
        if (subscribeId) subscribeIds.add(subscribeId);
        server.send(message);
      });
      server.onMessage((message) => {
        const ackId = typeof message === 'string' ? /^43(\d+)\[/.exec(message)?.[1] : undefined;
        if (ackId && subscribeIds.has(ackId)) {
          if (!dropped) dropped = true;
          else heldRetry = () => ws.send(message);
          return;
        }
        ws.send(message);
      });
    });
    try {
      await page.goto('/admin');
      // A real server joined this authorized socket and sent a snapshot; only delivery of its ACK was lost.
      await expect.poll(() => dropped).toBe(true);
      await expect(page.locator('.admin-live-pill.is-paused')).toHaveText('Live link: Waiting for snapshot');
      await expect.poll(() => fallbackCompleted, { timeout: 20_000 }).toBe(true);
      await expect.poll(() => heldRetry !== undefined).toBe(true);
      await expect(page.locator('.admin-live-pill.is-paused')).toHaveText('Live link: Waiting for snapshot');
      heldRetry?.();
      await expect(page.locator('.admin-live-pill.is-live')).toHaveText('Live link: Connected');
      expect(counters.tickets).toBe(1);
    } finally {
      await context.close();
    }
  });

  test('a dropped connection retries with backoff and recovers when the network returns', async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await openAdmin(browser);
    // Keep a handle on each live socket so the test can drop it the way a server restart would.
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(url => url.pathname === '/socket.io/', (ws) => {
      sockets.push(ws);
      ws.connectToServer();
    });
    await page.goto('/admin');
    await expect(page.locator('.admin-live-pill.is-live')).toBeVisible({ timeout: 20_000 });
    const counters = watch(page);
    await context.setOffline(true);
    const [socket] = sockets;
    if (!socket) throw new Error('no WebSocket was opened');
    socket.close();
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
