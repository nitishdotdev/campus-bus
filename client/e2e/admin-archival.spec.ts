import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { accessibilityScan } from './support/accessibility';
import { expect, test, type Page, type Browser } from './support/test';
import { newSession, signIn } from './support/trip';

// Each worker gets its own institution: no dependency on the seeded fleet's trip state,
// shared-login budgets, pagination or the execution order of other specs.
const suffix = randomUUID().slice(0, 8);
const email = (role: string) => `arc-${role}-${suffix}@campusbus.test`;
const idle = 'ARC-IDLE';
const assigned = 'ARC-ASSIGNED';
const running = 'ARC-RUNNING';
const observed = 'ARC-LIVE';
const platformTitle = 'Platform maintenance window';
const localTitle = 'Evening bus timetable';

test.beforeAll(async () => {
  const url = new URL(process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/campusbus_e2e');
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/campusbus_e2e') {
    throw new Error('Archival fixtures require a local isolated campusbus_e2e database.');
  }
  const db = new pg.Client({ connectionString: url.href });
  await db.connect();
  try {
    await db.query('BEGIN');
    const college = (await db.query<{id: string}>('INSERT INTO colleges (slug, name) VALUES ($1, $2) RETURNING id',
      [`archival-${suffix}`, 'Archival fixture institution'])).rows[0]!.id;
    async function user(label: string, role: 'admin' | 'driver' | 'student') {
      // Reuse only the seed's synthetic password hash inside PostgreSQL, never read it into a trace.
      const result = await db.query<{id: string}>(`INSERT INTO users (college_id, email, full_name, role, password_hash)
        SELECT $1, $2, $3, $4, password_hash FROM users WHERE email = 'admin@campusbus.test' RETURNING id`,
      [college, email(label), `Archival ${label}`, role]);
      return result.rows[0]!.id;
    }
    const adminId = await user('admin', 'admin');
    const driverId = await user('driver', 'driver');
    const tripDriver = await user('trip', 'driver');
    await user('student', 'student');
    await user('observer', 'admin');
    const route = (await db.query<{id: string}>('INSERT INTO routes (college_id, code, name) VALUES ($1, $2, $3) RETURNING id',
      [college, 'ARC-R', 'Archive fixture route'])).rows[0]!.id;
    for (const code of [idle, assigned, running, observed]) {
      const bus = (await db.query<{id: string}>('INSERT INTO buses (college_id, code, capacity) VALUES ($1, $2, 30) RETURNING id',
        [college, code])).rows[0]!.id;
      await db.query('INSERT INTO bus_live (college_id, bus_id) VALUES ($1, $2)', [college, bus]);
      if (code === idle || code === observed) continue;
      const driver = code === running ? tripDriver : driverId;
      const assignment = (await db.query<{id: string}>(`INSERT INTO assignments (college_id, driver_id, bus_id, route_id)
        VALUES ($1, $2, $3, $4) RETURNING id`, [college, driver, bus, route])).rows[0]!.id;
      if (code === running) {
        await db.query(`INSERT INTO trips (college_id, assignment_id, driver_id, bus_id, route_id, source, status)
          VALUES ($1, $2, $3, $4, $5, 'simulated', 'active')`, [college, assignment, driver, bus, route]);
      }
    }
    await db.query(`INSERT INTO announcements (college_id, title, body, platform_created_by)
      VALUES ($1, $2, 'Published by the platform team.', $3)`, [college, platformTitle, adminId]);
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  } finally {
    await db.end();
  }
});

async function signinAdmin(page: Page, path: string) {
  await signIn(page, 'admin', email('admin'));
  await page.goto(path);
}
async function expectAccessible(page: Page) {
  const result = await accessibilityScan(page).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(result.violations.filter(v => v.impact === 'critical' || v.impact === 'serious')
    .map(v => [v.id, v.nodes.map(n => n.target)])).toEqual([]);
}
async function expectFits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeInViewport({ ratio: 0.99 });
}

test('mobile bus dialog traps focus, cancels without mutating, then archives and restores the same bus', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await signinAdmin(page, '/admin/buses');
  const trigger = page.getByRole('button', { name: `Delete bus ${idle}`, exact: true });
  const dialog = page.getByRole('alertdialog', { name: `Delete bus ${idle}?` });
  const del = dialog.getByRole('button', { name: 'Delete bus', exact: true });
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  const deletes: string[] = [];
  page.on('request', r => { if (r.method() === 'DELETE' && /\/api\/admin\/buses\/\d+$/.test(r.url())) deletes.push(r.url()); });

  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(del).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await expectFits(page);
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(deletes).toEqual([]);

  await trigger.click();
  await cancel.click();
  await expect(dialog).toHaveCount(0);
  expect(deletes).toEqual([]);
  await trigger.click();
  await del.click();
  await expect(page.getByRole('status').filter({ hasText: `Bus ${idle} deleted.` })).toBeVisible();
  expect(deletes).toHaveLength(1);
  await expect(trigger).toHaveCount(0);
  await page.getByRole('button', { name: 'Show deleted buses' }).click();
  const restore = page.getByRole('button', { name: `Restore bus ${idle}`, exact: true });
  await expect(restore).toBeVisible();
  await expectAccessible(page);
  await restore.click();
  await expect(page.getByRole('status').filter({ hasText: `Bus ${idle} restored.` })).toBeVisible();
  await expect(restore).toHaveCount(0);
  await page.getByRole('button', { name: 'Show active buses' }).click();
  await page.reload();
  await expect(trigger).toBeVisible();
});

test('active assignment and active trip each refuse archival without moving the bus', async ({ page }) => {
  await signinAdmin(page, '/admin/buses');
  for (const [code, reason] of [
    [assigned, 'Unassign this bus from its driver and route before deleting it.'],
    [running, 'End the active trip before deleting this bus.']
  ] as const) {
    const trigger = page.getByRole('button', { name: `Delete bus ${code}`, exact: true });
    await trigger.click();
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'DELETE' && /\/api\/admin\/buses\/\d+$/.test(r.url())),
      page.getByRole('alertdialog').getByRole('button', { name: 'Delete bus', exact: true }).click()
    ]);
    expect(response.status()).toBe(409);
    await expect(page.getByRole('alert')).toContainText(reason);
    await expect(trigger).toBeVisible();
  }
  await page.getByRole('button', { name: 'Show deleted buses' }).click();
  await expect(page.getByRole('button', { name: 'Show active buses' })).toHaveAttribute('aria-pressed', 'true');
  for (const code of [assigned, running]) await expect(page.getByRole('button', { name: `Restore bus ${code}` })).toHaveCount(0);
});

// Delay one real, pre-archive snapshot to prove a newer transport invalidation is
// not lost while that fetch is in flight. No API response, DB state or WebSocket message is fabricated.
test('a second administrator receives bus archive and restore, even with an earlier list response in flight', async ({ page, browser }) => {
  await signinAdmin(page, '/admin/buses');
  const observer = await newSession(browser);
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  let captured = false;
  let transportSignals = 0;
  let connected = false;
  let reads = 0;
  try {
    observer.page.on('websocket', ws => {
      if (!ws.url().includes('/socket.io')) return;
      ws.on('framereceived', ({ payload }) => {
        const frame = String(payload);
        if (frame.startsWith('40{')) connected = true;
        if (frame.includes('["operations:changed","transport"]')) transportSignals++;
      });
    });
    await signIn(observer.page, 'admin', email('observer'));
    await expect.poll(() => connected).toBe(true);
    await observer.page.route('**/api/admin/buses?*', async route => {
      if (new URL(route.request().url()).searchParams.get('archived') !== '0') return route.continue();
      reads++;
      if (reads !== 1) return route.continue();
      const response = await route.fetch();
      const rows = (await response.json()).items as { code: string }[];
      captured = rows.some(bus => bus.code === observed);
      await barrier;
      await route.fulfill({ response });
    });
    await observer.page.getByRole('link', { name: 'Fleet (Buses)', exact: true }).first().click();
    await expect.poll(() => captured).toBe(true);
    const remove = (p: Page) => p.getByRole('button', { name: `Delete bus ${observed}`, exact: true });
    await remove(page).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete bus', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: `Bus ${observed} deleted.` })).toBeVisible();
    await expect.poll(() => transportSignals).toBeGreaterThan(0);
    release();
    await expect.poll(() => reads).toBeGreaterThan(1);
    await expect(observer.page.getByRole('button', { name: `Delete bus ${assigned}`, exact: true })).toBeVisible();
    await expect(remove(observer.page)).toHaveCount(0);
    const beforeRestore = transportSignals;
    await page.getByRole('button', { name: 'Show deleted buses' }).click();
    await page.getByRole('button', { name: `Restore bus ${observed}`, exact: true }).click();
    await expect.poll(() => transportSignals).toBeGreaterThan(beforeRestore);
    await expect(remove(observer.page)).toBeVisible();
  } finally {
    release();
    await observer.context.close();
  }
});

// Observe the unmodified real socket. A polling result or an empty/loading page cannot satisfy these checks.
async function reader(browser: Browser, role: 'driver' | 'student') {
  const session = await newSession(browser);
  let notices = 0;
  let connected = false;
  session.page.on('websocket', ws => {
    if (!ws.url().includes('/socket.io')) return;
    ws.on('framereceived', ({ payload }) => {
      const frame = String(payload);
      if (frame.startsWith('40{')) connected = true;
      if (frame.includes('["operations:changed","announcements"]')) notices++;
    });
  });
  await signIn(session.page, role, email(role));
  // Select the route without a document reload so this session keeps its live connection.
  const navLink = session.page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Announcements/ });
  await expect(navLink).toHaveAttribute('href', `/${role}/announcements`);
  await navLink.click();
  await expect(session.page.getByRole('heading', { level: 1, name: 'Announcements' })).toBeVisible();
  const announcements = session.page.getByRole('list', { name: 'Announcements' });
  await expect(announcements.getByRole('heading', { name: new RegExp(platformTitle) })).toBeVisible();
  await expect.poll(() => connected).toBe(true);
  return { ...session, notices: () => notices, local: announcements.getByRole('heading', { name: new RegExp(localTitle) }),
    platform: announcements.getByRole('heading', { name: new RegExp(platformTitle) }) };
}

test('driver navigation stays mounted when a real assignment arrives mid-click', async ({ browser }) => {
  const { context, page } = await newSession(browser);
  let release!: () => void;
  const assignedResponse = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.route('**/api/driver/assignment', async (route) => {
      await assignedResponse;
      await route.continue();
    });
    await signIn(page, 'driver', email('driver'));
    await expect(page.getByText('Loading your assignment', { exact: false })).toBeVisible();
    const announcements = page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /Announcements/ });
    await announcements.scrollIntoViewIfNeeded();
    const link = await announcements.elementHandle();
    if (!link) throw new Error('Driver announcement link did not mount');
    const box = await link.boundingBox();
    if (!box) throw new Error('Driver announcement link is not visible');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    release();
    await expect(page.getByText(assigned).first()).toBeVisible();
    expect(await link.evaluate(node => node.isConnected)).toBe(true);
    await page.mouse.up();
    await expect(page).toHaveURL(/\/driver\/announcements$/);
    await expect(page.getByRole('heading', { name: 'Announcements', level: 1 })).toBeVisible();
  } finally {
    release();
    await context.close();
  }
});

test('archiving and restoring an announcement updates the open student and driver pages; platform notices stay protected', async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signinAdmin(page, '/admin/announcements');
  const platform = page.getByRole('row').filter({ hasText: platformTitle });
  await expect(platform.getByText('Managed by the platform team')).toBeVisible();
  await expect(platform.getByRole('button')).toHaveCount(0);
  const student = await reader(browser, 'student');
  try {
    const driver = await reader(browser, 'driver');
    try {
      const readers = [student, driver];
      const before = () => readers.map(r => r.notices());
      const verify = async (prior: number[], visible: boolean) => {
        await Promise.all(readers.map(async (r, i) => {
          await expect.poll(r.notices, { timeout: 10_000 }).toBeGreaterThan(prior[i]!);
          if (visible) await expect(r.local).toBeVisible({ timeout: 10_000 });
          else await expect(r.local).toHaveCount(0, { timeout: 10_000 });
          await expect(r.platform).toBeVisible();
        }));
      };
      const form = page.getByRole('form', { name: 'New announcement' });
      await page.locator('summary').filter({ hasText: 'New announcement' }).click();
      await form.getByLabel(/^Title/).fill(localTitle);
      await form.getByLabel(/^Message/).fill('The evening service leaves the north gate.');
      let prior = before();
      await form.getByRole('button', { name: 'Post announcement' }).click();
      await verify(prior, true);

      const remove = page.getByRole('button', { name: `Delete ${localTitle}`, exact: true });
      const modal = page.getByRole('alertdialog', { name: 'Delete this announcement?' });
      await remove.focus();
      await page.keyboard.press('Enter');
      await expect(modal.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await expectFits(page);
      await expectAccessible(page);
      await page.keyboard.press('Escape');
      await expect(remove).toBeFocused();
      await remove.click();
      prior = before();
      await modal.getByRole('button', { name: 'Delete announcement' }).click();
      await expect(page.getByRole('status').filter({ hasText: `"${localTitle}" deleted.` })).toBeVisible();
      await verify(prior, false);

      await page.getByRole('button', { name: 'Show deleted announcements' }).click();
      const restore = page.getByRole('button', { name: `Restore ${localTitle}`, exact: true });
      await expect(restore).toBeVisible();
      await expect(platform).toHaveCount(0);
      prior = before();
      await restore.click();
      await expect(page.getByRole('status').filter({ hasText: `"${localTitle}" restored.` })).toBeVisible();
      await verify(prior, true);
      await page.getByRole('button', { name: 'Show live announcements' }).click();
      await expect(remove).toBeVisible();
      await expect(platform.getByText('Managed by the platform team')).toBeVisible();
      await expect(platform.getByRole('button')).toHaveCount(0);
    } finally { await driver.context.close(); }
  } finally { await student.context.close(); }
});
